const express = require('express');
const router = express.Router();
const chargingController = require('../controllers/chargingController');

router.get('/stations', chargingController.getStations);
router.post('/stop', chargingController.stopAndPay);

module.exports = router;