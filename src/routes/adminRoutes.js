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

const { requestStop } = require('../services/deviceSessions');
const timestamp = require('../models/timestamp');

router.get('/alerts', async (req, res) => {
  const { stationId } = req.query;
  if (stationId !== undefined && !validId(stationId)) return res.sendStatus(400);
  const collection = db.collection('DeviceAlerts');
  const query = stationId ? collection.where('stationId', '==', stationId) : collection;
  const snapshot = await query.get();
  const alerts = snapshot.docs.map(doc => {
    const { createdAt, ...alert } = doc.data();
    return { ...alert, id: doc.id, createdAt: timestamp(createdAt) };
  }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 100);
  return res.json({ success: true, data: alerts });
});

router.get('/rfid', async (req, res) => {
  const snapshot = await db.collection('Rfids').get();
  res.json({ success: true, data: snapshot.docs.map(doc => {
    const { rfid_uid, user_id, locked } = doc.data();
    return { id: doc.id, uid: rfid_uid, userId: user_id, locked: locked === true };
  }) });
});

router.patch('/rfid/:id', async (req, res) => {
  if (!validId(req.params.id) || typeof req.body?.locked !== 'boolean') return res.sendStatus(400);
  const ref = db.collection('Rfids').doc(req.params.id);
  await db.runTransaction(async tx => {
    if (!(await tx.get(ref)).exists) throw Object.assign(new Error('Không tìm thấy thẻ.'), { status: 404 });
    tx.update(ref, { locked: req.body.locked });
  });
  return res.json({ success: true });
});

router.patch('/chargers/:id/maintenance', async (req, res) => {
  if (!validId(req.params.id) || typeof req.body?.maintenance !== 'boolean') return res.sendStatus(400);
  const ref = db.collection('Chargers').doc(req.params.id);
  await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger) throw Object.assign(new Error('Không tìm thấy trụ.'), { status: 404 });
    if (!charger.deviceManaged) throw Object.assign(new Error('Trụ chưa hỗ trợ chặn phiên bằng chế độ bảo trì.'), { status: 409 });
    const status = charger.status === 'maintenance' && req.body.maintenance === false
      ? 'unknown' : charger.status;
    tx.update(ref, { maintenance: req.body.maintenance, updatedAt: new Date(), ...(status ? { status } : {}) });
  });
  return res.json({ success: true });
});

router.post('/sessions/:id/remote-stop', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  res.status(202).json({ success: true, data: await requestStop(req.params.id, req.user.userId) });
});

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