const express = require('express');
const router = express.Router();
const emulatorOnly = require('../middlewares/emulatorOnly');
const chargingController = require('../controllers/chargingController');

router.get('/stations', chargingController.getStations);
router.post('/stop', emulatorOnly, chargingController.stopAndPay);

module.exports = router;