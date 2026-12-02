// src/routes/adminRoutes.js
const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { chargingSessionsCollection } = require('../models/chargingSession');
const { validId, sessionView } = require('./sessionData');
const { verifyAdmin } = require('../middlewares/authMiddleware');
const { getAllStationsAdmin, createStation, updateStation, deleteStation } = require('../controllers/adminController');

router.use(verifyAdmin); // Chặn toàn bộ nếu không phải admin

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