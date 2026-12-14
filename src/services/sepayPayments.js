const { timingSafeEqual } = require('node:crypto');
const { invoiceConfig, settleInvoice } = require('./sessionInvoices');
const { topUpConfig, settleTopup } = require('./cloudTopups');

async function sepayWebhook(req, res) {
  const config = invoiceConfig();
  const key = process.env.EV_SEPAY_WEBHOOK_API_KEY;
  if (config?.bin !== '970422' || !key || key.length < 16) return res.sendStatus(503);
  const expected = Buffer.from('Apikey ' + key);
  const received = Buffer.from(req.get('authorization') || '');
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return res.sendStatus(401);

  const { id, gateway, accountNumber, transferType, transferAmount, content, code } = req.body || {};
  if (transferType !== 'in' || gateway?.toUpperCase?.() !== 'MBBANK' || accountNumber !== config.account) {
    return res.json({ success: true });
  }
  if (!/^\d{1,24}$/.test(String(id)) || !Number.isSafeInteger(transferAmount) || transferAmount <= 0) {
    return res.status(400).json({ success: false });
  }
  const codes = content?.match?.(/\b(?:NAP[A-F0-9]{16}|EV[A-Za-z0-9]{1,24})\b/g) || [];
  const candidates = [...new Set(codes.length ? codes : [code].filter(Boolean))];
  if (candidates.length !== 1) return res.json({ success: true });

  const payment = { code: candidates[0], amount: transferAmount, reference: 'sepay:' + id };
  const status = payment.code.startsWith('NAP')
    ? topUpConfig() ? await settleTopup(payment) : 503
    : await settleInvoice(payment);
  return res.status(status).json({ success: status === 200 });
}

module.exports = { sepayWebhook };
