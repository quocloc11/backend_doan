// src/routes/adminRoutes.js
const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { chargingSessionsCollection } = require('../models/chargingSession');
const { amountRange, transactionReport } = require('../models/transactionReport');
const { validId, sessionView } = require('./sessionData');
const { verifyAdmin } = require('../middlewares/authMiddleware');
const { getAllStationsAdmin, createStation, updateStation, deleteStation } = require('../controllers/adminController');

router.use(verifyAdmin); // Chặn toàn bộ nếu không phải admin

router.get('/transaction-report', async (req, res) => {
  const range = amountRange(req.query);
  if (!range) {
    return res.status(400).json({ success: false, message: 'Khoảng tiền phải là số nguyên VND không âm, từ nhỏ đến lớn.' });
  }
  const snapshot = await db.collection('Transactions').get();
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, data: transactionReport(snapshot.docs, range) });
});

router.get('/stations', getAllStationsAdmin);
router.post('/stations', createStation);
router.put('/stations/:id', updateStation);
router.delete('/stations/:id', deleteStation);

router.get('/stations/:id/sessions', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  const snapshot = await chargingSessionsCollection(db).where('stationId', '==', req.params.id).get();
  res.json({ success: true, data: snapshot.docs.map(sessionView) });
});

module.exports = router;