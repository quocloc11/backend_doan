const { createHash, timingSafeEqual } = require('node:crypto');
const { db } = require('../config/firebase');

function invoiceConfig() {
  const { EV_QR_BANK, EV_QR_ACCOUNT, EV_QR_WEBHOOK_TOKEN } = process.env;
  if (!/^[a-z0-9]+$/i.test(EV_QR_BANK || '') || !/^\d{5,20}$/.test(EV_QR_ACCOUNT || '') ||
      typeof EV_QR_WEBHOOK_TOKEN !== 'string' || EV_QR_WEBHOOK_TOKEN.length < 32) return null;
  return { bank: EV_QR_BANK, account: EV_QR_ACCOUNT, token: EV_QR_WEBHOOK_TOKEN };
}

function paymentView(session) {
  if (!['pending', 'due'].includes(session.paymentStatus)) return null;
  const config = invoiceConfig();
  if (!config || !/^[a-z0-9]{1,30}$/i.test(session.paymentCode || '') ||
      !Number.isSafeInteger(session.amountDue) || session.amountDue <= 0) return null;
  const query = new URLSearchParams({ amount: String(session.amountDue), addInfo: session.paymentCode });
  return { amount: session.amountDue, code: session.paymentCode,
    qrUrl: `https://img.vietqr.io/image/${config.bank}-${config.account}-compact2.png?${query}` };
}

async function confirmInvoice(req, res) {
  const config = invoiceConfig();
  const incoming = Buffer.from(req.get('authorization') || '');
  const expected = Buffer.from(config ? 'Bearer ' + config.token : '');
  if (!config || incoming.length !== expected.length || !timingSafeEqual(incoming, expected)) {
    return res.status(401).json({ success: false });
  }
  const { code, amount, reference } = req.body || {};
  if (typeof code !== 'string' || !/^EV[A-Za-z0-9]{1,24}$/.test(code) ||
      typeof reference !== 'string' || !reference.trim() || reference.length > 150 ||
      !Number.isSafeInteger(amount) || amount <= 0) return res.status(400).json({ success: false });

  const sessionId = code.slice(2);
  const sessionRef = db.collection('ChargingSessions').doc(sessionId);
  const paymentRef = db.collection('Transactions').doc('device-' + sessionId);
  const referenceId = createHash('sha256').update(reference).digest('hex');
  const receiptRef = db.collection('PaymentReceipts').doc(referenceId);
  const status = await db.runTransaction(async tx => {
    const session = (await tx.get(sessionRef)).data();
    const payment = (await tx.get(paymentRef)).data();
    const receipt = (await tx.get(receiptRef)).data();
    if (!session || !payment || session.paymentCode !== code) return 404;
    if (receipt) return receipt.sessionId === sessionId && receipt.amount === amount ? 200 : 409;
    if (!['pending', 'due'].includes(session.paymentStatus) || session.amountDue !== amount) return 409;
    const now = new Date();
    tx.create(receiptRef, { sessionId, amount, reference, createdAt: now });
    tx.update(sessionRef, { paymentStatus: 'paid', amountDue: 0, chargedAmount: payment.settled_amount + amount, paidAt: now, updatedAt: now });
    tx.update(paymentRef, { settled_amount: payment.settled_amount + amount, settlement_status: 'confirmed', payment_reference: reference, payment_confirmed_at: now,
      collections: {
        wallet: payment.collections?.wallet ?? (payment.settled_amount > 0 ? { amount: payment.settled_amount, date: payment.date } : null),
        qr: { amount, date: now },
      },
    });
    return 200;
  });
  return res.status(status).json({ success: status === 200 });
}

module.exports = { invoiceConfig, paymentView, confirmInvoice };
