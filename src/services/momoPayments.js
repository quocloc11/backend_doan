const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { db } = require('../config/firebase');
const { settleInvoice } = require('./sessionInvoices');
const { settleTopup } = require('./cloudTopups');
const { validId } = require('../routes/sessionData');

function momoConfig() {
  const { EV_MOMO_MODE: mode, EV_MOMO_PARTNER_CODE: partnerCode, EV_MOMO_ACCESS_KEY: accessKey,
    EV_MOMO_SECRET_KEY: secretKey, EV_MOMO_IPN_URL: ipnUrl, EV_MOMO_REDIRECT_URL: redirectUrl } = process.env;
  if (!['test', 'live'].includes(mode) || !partnerCode || !accessKey || !secretKey) return null;
  try {
    if ([ipnUrl, redirectUrl].some(value => new URL(value).protocol !== 'https:')) return null;
  } catch {
    return null;
  }
  const host = mode === 'live' ? 'payment.momo.vn' : 'test-payment.momo.vn';
  return { partnerCode, accessKey, secretKey, ipnUrl, redirectUrl, host };
}

function signature(config, fields, payload) {
  const input = fields.map(key => `${key}=${key === 'accessKey' ? config.accessKey : payload[key]}`).join('&');
  return createHmac('sha256', config.secretKey).update(input).digest('hex');
}

const createFields = 'accessKey amount extraData ipnUrl orderId orderInfo partnerCode redirectUrl requestId requestType'.split(' ');
const ipnFields = 'accessKey amount extraData message orderId orderInfo orderType partnerCode payType requestId responseTime resultCode transId'.split(' ');

async function createMomoCheckout(req, res) {
  const config = momoConfig();
  if (!config) return res.status(503).json({ success: false, message: 'MoMo chưa được cấu hình.' });
  const { sessionId } = req.params;
  let code;
  let amount;
  if (sessionId) {
    if (!validId(sessionId)) return res.sendStatus(404);
    const session = (await db.collection('ChargingSessions').doc(sessionId).get()).data();
    if (!session || session.userId !== req.user.userId) return res.sendStatus(404);
    if (!['pending', 'due'].includes(session.paymentStatus) || session.paymentCode !== 'EV' + sessionId) return res.sendStatus(409);
    code = session.paymentCode;
    amount = session.amountDue;
  } else {
    if (process.env.EV_WALLET_TOPUP_ENABLED !== 'true') return res.sendStatus(503);
    code = 'NAP' + randomBytes(8).toString('hex').toUpperCase();
    amount = req.body?.amount;
  }
  if (!Number.isSafeInteger(amount) || amount < (sessionId ? 1000 : 10000) || amount > 50000000) {
    return res.status(400).json({ success: false, message: 'Số tiền nằm ngoài phạm vi thanh toán MoMo.' });
  }

  const orderId = 'EVMC' + randomBytes(12).toString('hex');
  const payload = {
    partnerCode: config.partnerCode, requestId: orderId, orderId, amount,
    orderInfo: sessionId ? 'Thanh toan phien sac' : 'Nap vi EV',
    redirectUrl: config.redirectUrl, ipnUrl: config.ipnUrl, requestType: 'captureWallet',
    extraData: '', autoCapture: true, lang: 'vi',
  };
  const batch = db.batch();
  batch.create(db.collection('MomoOrders').doc(orderId), {
    code, amount, modeHost: config.host, partnerCode: config.partnerCode, createdAt: new Date(),
  });
  if (!sessionId) batch.create(db.collection('Transactions').doc(code), {
    transaction_id: code, transaction_type: 'topup', user_id: req.user.userId, amount,
    transfer_content: code, payment_method: 'momo', status: 'pending', created_at: new Date(),
  });
  await batch.commit();

  try {
    const response = await fetch(`https://${config.host}/v2/gateway/api/create`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, signature: signature(config, createFields, payload) }),
      signal: AbortSignal.timeout(12000),
    });
    const checkout = await response.json();
    const paymentUrl = new URL(checkout.payUrl);
    if (response.ok && checkout.resultCode === 0 && paymentUrl.protocol === 'https:' &&
        /(?:^|\.)momo\.vn$/i.test(paymentUrl.hostname)) {
      return res.json({ success: true, transactionId: code, amount, payUrl: paymentUrl.href });
    }
  } catch {
    // A timed-out create may still receive a valid IPN.
  }
  return res.status(502).json({ success: false, message: 'MoMo chưa trả về trang thanh toán. Vui lòng thử lại.' });
}

async function momoIpn(req, res) {
  const config = momoConfig();
  const ipn = req.body || {};
  if (!config || ipn.partnerCode !== config.partnerCode || typeof ipn.signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(ipn.signature)) return res.sendStatus(401);
  const expected = signature(config, ipnFields, ipn);
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(ipn.signature, 'hex'))) return res.sendStatus(401);
  if (ipn.resultCode !== 0) return res.status(204).end();
  if (typeof ipn.orderId !== 'string' || !/^EVMC[a-f0-9]{24}$/.test(ipn.orderId) ||
      ipn.requestId !== ipn.orderId || !/^\d{1,24}$/.test(String(ipn.transId))) return res.sendStatus(400);

  const order = (await db.collection('MomoOrders').doc(ipn.orderId).get()).data();
  if (!order || order.modeHost !== config.host || order.partnerCode !== config.partnerCode || order.amount !== ipn.amount) return res.sendStatus(409);
  const payment = { code: order.code, amount: order.amount, reference: `momo:${config.host}:${ipn.transId}` };
  const status = order.code.startsWith('NAP') ? await settleTopup(payment) : await settleInvoice(payment);
  return status === 200 ? res.status(204).end() : res.sendStatus(status);
}

module.exports = { momoConfig, createMomoCheckout, momoIpn };
