// src/routes/paymentRoutes.js
const express = require('express');
const router = express.Router();
const emulatorOnly = require('../middlewares/emulatorOnly');
const { confirmInvoice } = require('../services/sessionInvoices');
router.post('/session-webhook', confirmInvoice);
const { createCloudTopup, confirmCloudTopup } = require('../services/cloudTopups');
router.post('/topup-webhook', confirmCloudTopup);
const paymentController = require('../controllers/paymentController');
const rfidController = require('../controllers/rfidController'); // Import controller RFID vừa tạo
const { verifyAccount, verifyToken } = require('../middlewares/authMiddleware');

const { createMomoCheckout, momoIpn } = require('../services/momoPayments');
const { sepayWebhook } = require('../services/sepayPayments');
router.post('/momo/sessions/:sessionId', verifyAccount, createMomoCheckout);
router.post('/momo/ipn', momoIpn);
router.post('/sepay/webhook', sepayWebhook);

// === NHÓM API THANH TOÁN & NẠP VÍ ===
// API tạo link nạp tiền (Cần đăng nhập)
router.post('/create-topup-url', verifyAccount, (req, res) => process.env.FIRESTORE_MODE === 'cloud'
  ? (req.body?.paymentMethod === 'momo' ? createMomoCheckout(req, res) : createCloudTopup(req, res)) : paymentController.createTopUpUrl(req, res));

// API nhận Webhook từ cổng thanh toán (Không cần verify token vì do server ngân hàng gọi tới)
router.post('/webhook', emulatorOnly, paymentController.paymentWebhook);


// === NHÓM API RFID TRẠM SẠC ===
// API xác thực thẻ RFID khi quẹt ở trụ sạc hoặc trên app (Cần đăng nhập hoặc xác thực từ phần cứng ESP32)
router.post('/rfid/verify', emulatorOnly, verifyToken, rfidController.verifyRfidForCharging);

module.exports = router;