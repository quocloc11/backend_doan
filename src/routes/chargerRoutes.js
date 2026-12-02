const express = require('express');
const { db } = require('../config/firebase');
const { CHARGER_STATUSES, listChargers } = require('../models/charger');

const router = express.Router();

router.get('/chargers', async (req, res) => {
  const { stationId, status } = req.query;

  if (stationId !== undefined &&
      (typeof stationId !== 'string' || !stationId.trim() || stationId.includes('/'))) {
    return res.status(400).json({ success: false, message: 'stationId must be a station document ID' });
  }

  if (status !== undefined && !CHARGER_STATUSES.includes(status)) {
    return res.status(400).json({ success: false, message: 'Invalid charger status' });
  }

  try {
    const result = await listChargers(db, { stationId: stationId?.trim(), status });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('Failed to read chargers:', error);
    return res.status(500).json({ success: false, message: 'Unable to read chargers' });
  }
});

module.exports = router;
