const express = require('express');
const router = express.Router();
const rfidController = require('../controllers/rfidController'); // Trỏ đến file controller vừa cập nhật

// 1. Route quẹt thẻ RFID
router.post('/rfid-scan', rfidController.verifyRfidForCharging);

// 2. Route bấm nút START trên phần cứng
router.post('/start', rfidController.handleStationStart);

// 3. Route bấm nút STOP trên phần cứng
router.post('/stop', rfidController.handleStationStop);

router.post('/bind', rfidController.bindRfidCard);
module.exports = router;