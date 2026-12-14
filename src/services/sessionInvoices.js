const { createHash, timingSafeEqual } = require('node:crypto');
const { deviceQr, vietQrUrl } = require('../models/vietQr');
const { db } = require('../config/firebase');

function invoiceConfig() {
  const { EV_QR_BANK, EV_QR_ACCOUNT, EV_QR_WEBHOOK_TOKEN } = process.env;
  if (!/^[a-z0-9]+$/i.test(EV_QR_BANK || '') || !/^\d{5,20}$/.test(EV_QR_ACCOUNT || '') ||
      typeof EV_QR_WEBHOOK_TOKEN !== 'string' || EV_QR_WEBHOOK_TOKEN.length < 32) return null;
  const bin = /^9704\d{2}$/.test(EV_QR_BANK) ? EV_QR_BANK : EV_QR_BANK.toUpperCase() === 'MB' ? '970422' : null;
  return { bank: EV_QR_BANK, bin, account: EV_QR_ACCOUNT, token: EV_QR_WEBHOOK_TOKEN };
}

function paymentView(session, forDevice = false) {
  if (!['pending', 'due'].includes(session.paymentStatus)) return null;
  const config = invoiceConfig();
  if (!config || !/^[a-z0-9]{1,30}$/i.test(session.paymentCode || '') ||
      !Number.isSafeInteger(session.amountDue) || session.amountDue <= 0) return null;
  return { amount: session.amountDue, code: session.paymentCode,
    qrUrl: vietQrUrl(config, session.amountDue, session.paymentCode),
    ...(forDevice ? { qr: deviceQr(config, session.amountDue, session.paymentCode) } : {}),
  };
}

function authorizedCallback(req, config) {
  if (!config) return false;
  const incoming = Buffer.from(req.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + config.token);
  return incoming.length === expected.length && timingSafeEqual(incoming, expected);
}

async function confirmInvoice(req, res) {
  if (!authorizedCallback(req, invoiceConfig())) return res.status(401).json({ success: false });
  const status = await settleInvoice(req.body || {});
  return res.status(status).json({ success: status === 200 });
}

async function settleInvoice({ code, amount, reference }) {
  if (typeof code !== 'string' || !/^EV[A-Za-z0-9]{1,24}$/.test(code) ||
      typeof reference !== 'string' || !reference.trim() || reference.length > 150 ||
      !Number.isSafeInteger(amount) || amount <= 0) return 400;

  const sessionId = code.slice(2);
  const sessionRef = db.collection('ChargingSessions').doc(sessionId);
  const paymentRef = db.collection('Transactions').doc('device-' + sessionId);
  const referenceId = createHash('sha256').update(reference.trim()).digest('hex');
  const receiptRef = db.collection('PaymentReceipts').doc(referenceId);
  return db.runTransaction(async tx => {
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
}

async function voidReceivable(sessionId, reason, adminId, expectedDueVnd) {
  const sessionRef = db.collection('ChargingSessions').doc(sessionId);
  const paymentRef = db.collection('Transactions').doc('device-' + sessionId);
  return db.runTransaction(async tx => {
    const session = (await tx.get(sessionRef)).data();
    if (!session) return 404;
    if (session.paymentStatus === 'voided') return session.voidedAmount === expectedDueVnd ? 200 : 409;
    if (!session.endedAt || !['completed', 'stopped', 'faulted', 'interrupted'].includes(session.status) ||
        !['pending', 'due'].includes(session.paymentStatus) || session.amountDue !== expectedDueVnd) return 409;
    const payment = (await tx.get(paymentRef)).data();
    if (!payment || payment.session_id !== sessionId || payment.transaction_type !== 'charging' ||
        payment.user_id !== session.userId || payment.cost !== session.cost ||
        !Number.isSafeInteger(payment.settled_amount) || payment.settled_amount < 0 ||
        payment.settled_amount !== session.chargedAmount ||
        payment.cost - payment.settled_amount !== expectedDueVnd) return 409;

    const now = new Date();
    tx.update(sessionRef, {
      paymentStatus: 'voided', amountDue: 0, voidedAmount: expectedDueVnd,
      voidedAt: now, voidedBy: adminId, voidReason: reason, updatedAt: now,
    });
    tx.update(paymentRef, {
      receivable_status: 'voided', voided_amount: expectedDueVnd,
      voided_at: now, voided_by: adminId, void_reason: reason,
    });
    return 200;
  });
}

module.exports = { invoiceConfig, paymentView, confirmInvoice, settleInvoice, authorizedCallback, voidReceivable };
