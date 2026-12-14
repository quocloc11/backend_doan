const { randomBytes, createHash } = require('node:crypto');
const { db } = require('../config/firebase');
const { vietQrUrl } = require('../models/vietQr');
const { authorizedCallback, invoiceConfig } = require('./sessionInvoices');

function topUpConfig() {
  return process.env.FIRESTORE_MODE === 'cloud' && process.env.EV_WALLET_TOPUP_ENABLED === 'true'
    ? invoiceConfig() : null;
}

async function createCloudTopup(req, res) {
  const config = topUpConfig();
  if (!config) return res.status(503).json({ success: false, message: 'Nạp ví hiện chưa khả dụng.' });
  const { amount } = req.body || {};
  if (!Number.isSafeInteger(amount) || amount < 10000) {
    return res.status(400).json({ success: false, message: 'Nhập số tiền nguyên từ 10.000 VNĐ.' });
  }
  const code = 'NAP' + randomBytes(8).toString('hex').toUpperCase();
  const ref = db.collection('Transactions').doc(code);
  await ref.create({
    transaction_id: code, transaction_type: 'topup', user_id: req.user.userId,
    amount, transfer_content: code, payment_method: 'bank_qr',
    status: 'pending', created_at: new Date(),
  });
  return res.json({ success: true, transactionId: code, amount, transferContent: code,
    qrCodeUrl: vietQrUrl(config, amount, code) });
}

async function confirmCloudTopup(req, res) {
  if (!authorizedCallback(req, topUpConfig())) return res.status(401).json({ success: false });
  const status = await settleTopup(req.body || {});
  return res.status(status).json({ success: status === 200 });
}

async function settleTopup({ code, amount, reference }) {
  if (typeof code !== 'string' || !/^NAP[A-F0-9]{16}$/.test(code) ||
      !Number.isSafeInteger(amount) || amount < 10000 ||
      typeof reference !== 'string' || !reference.trim() || reference.length > 150) {
    return 400;
  }
  const txRef = db.collection('Transactions').doc(code);
  const referenceId = createHash('sha256').update(reference.trim()).digest('hex');
  const receiptRef = db.collection('PaymentReceipts').doc(referenceId);
  return db.runTransaction(async tx => {
    const topup = (await tx.get(txRef)).data();
    const receipt = (await tx.get(receiptRef)).data();
    if (!topup || topup.transaction_type !== 'topup' || topup.transfer_content !== code) return 404;
    if (receipt) return receipt.topupId === code && receipt.amount === amount ? 200 : 409;
    if (topup.status !== 'pending' || topup.amount !== amount) return 409;
    const userRef = db.collection('Users').doc(topup.user_id);
    const user = (await tx.get(userRef)).data();
    if (!user) return 409;
    const balance = user.wallet_balance ?? 0;
    if (!Number.isSafeInteger(balance) || balance < 0 || !Number.isSafeInteger(balance + amount)) return 409;

    const now = new Date();
    tx.create(receiptRef, { topupId: code, amount, reference: reference.trim(), createdAt: now });
    tx.update(txRef, { status: 'success', payment_reference: reference.trim(), payment_confirmed_at: now });
    tx.update(userRef, { wallet_balance: balance + amount });
    return 200;
  });
}

module.exports = { topUpConfig, createCloudTopup, confirmCloudTopup, settleTopup };
