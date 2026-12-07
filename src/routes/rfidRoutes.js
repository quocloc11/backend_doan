const express = require('express');
const router = express.Router();
const emulatorOnly = require('../middlewares/emulatorOnly');
const rfidController = require('../controllers/rfidController'); // Trỏ đến file controller vừa cập nhật

// 1. Route quẹt thẻ RFID
router.post('/rfid-scan', emulatorOnly, rfidController.verifyRfidForCharging);

// 2. Route bấm nút START trên phần cứng
router.post('/start', emulatorOnly, rfidController.handleStationStart);

// 3. Route bấm nút STOP trên phần cứng
router.post('/stop', emulatorOnly, rfidController.handleStationStop);

router.post('/bind', emulatorOnly, rfidController.bindRfidCard);
module.exports = router;