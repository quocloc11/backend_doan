const { createHash } = require('node:crypto');
const { energyWindow, energyReport } = require('../models/energyReport');
// src/routes/adminRoutes.js
const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { chargingSessionsCollection } = require('../models/chargingSession');
const { amountRange, dateRange, transactionReport } = require('../models/transactionReport');
const { validId, sessionView } = require('./sessionData');
const { verifyAdmin } = require('../middlewares/authMiddleware');
const { getAllStationsAdmin, createStation, updateStation, deleteStation } = require('../controllers/adminController');

router.use(verifyAdmin); // Chặn toàn bộ nếu không phải admin

const { voidReceivable, invoiceConfig } = require('../services/sessionInvoices');
const { requestStop, cancelUnstartedSession } = require('../services/deviceSessions');
const timestamp = require('../models/timestamp');

const { topUpConfig } = require('../services/cloudTopups');

router.get('/operating-settings', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: {
    firestoreMode: process.env.FIRESTORE_EMULATOR_HOST ? 'emulator' : 'cloud',
    paymentMode: process.env.EV_SESSION_PAYMENT_MODE === 'qr' ? 'qr' : 'wallet',
    vietQrConfigured: Boolean(invoiceConfig()?.bin),
    walletTopUpEnabled: process.env.FIRESTORE_MODE !== 'cloud' || Boolean(topUpConfig()),
    scaledBillingStationId: process.env.EV_SCALED_BILLING_STATION_ID || null,
  } });
});

router.get('/alerts', async (req, res) => {
  const { stationId } = req.query;
  if (stationId !== undefined && !validId(stationId)) return res.sendStatus(400);
  const collection = db.collection('DeviceAlerts');
  const query = stationId ? collection.where('stationId', '==', stationId) : collection;
  const snapshot = await query.get();
  const alerts = snapshot.docs.map(doc => {
    const { createdAt, resolvedAt, ...alert } = doc.data();
    return { ...alert, id: doc.id, createdAt: timestamp(createdAt),
      ...(resolvedAt ? { resolvedAt: timestamp(resolvedAt) } : {}),
    };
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
    if (!charger.deviceManaged || charger.monitoringOnly === true) throw Object.assign(new Error('Trụ chưa hỗ trợ chặn phiên bằng chế độ bảo trì.'), { status: 409 });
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

router.post('/sessions/:id/cancel-unstarted', async (req, res) => {
  if (!validId(req.params.id) || req.body?.confirmed !== true) return res.sendStatus(400);
  res.json({ success: true, data: await cancelUnstartedSession(req.params.id, req.user.userId) });
});

router.post('/sessions/:id/overload-test', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  res.status(202).json({ success: true, data: await requestStop(req.params.id, req.user.userId, true) });
});

router.post('/sessions/:id/void-receivable', async (req, res) => {
  const { reason, expectedDueVnd } = req.body || {};
  if (!validId(req.params.id) || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 250 ||
      !Number.isSafeInteger(expectedDueVnd) || expectedDueVnd <= 0) {
    return res.status(400).json({ success: false, message: 'Nhập lý do hủy (tối đa 250 ký tự) và số tiền còn phải trả.' });
  }
  const status = await voidReceivable(req.params.id, reason.trim(), req.user.userId, expectedDueVnd);
  if (status !== 200) return res.status(status).json({ success: false, message:
    status === 404 ? 'Không tìm thấy phiên sạc.' : 'Khoản phải thu đã thay đổi hoặc chưa đủ điều kiện hủy. Hãy tải lại phiên.' });
  return res.json({ success: true });
});

router.get('/energy-report', async (req, res) => {
  const { days = '7', stationId, chargerId } = req.query;
  if (!['7', '30', '90'].includes(days) || (stationId !== undefined && !validId(stationId)) ||
      (chargerId !== undefined && (!stationId || !validId(chargerId)))) {
    return res.status(400).json({ success: false, message: 'Chọn 7, 30 hoặc 90 ngày và chọn trạm trước khi lọc theo trụ.' });
  }
  const window = energyWindow(Number(days));
  const snapshot = await chargingSessionsCollection(db).where('endedAt', '>=', window.from)
    .where('endedAt', '<=', window.until).get();
  return res.json({ success: true, data: energyReport(snapshot.docs, window, stationId, chargerId) });
});

router.post('/stations/:id/chargers', async (req, res) => {
  const stationId = req.params.id;
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!validId(stationId) || code.length < 1 || code.length > 40) {
    return res.status(400).json({ success: false, message: 'Nhập mã trụ từ 1 đến 40 ký tự.' });
  }
  const id = createHash('sha256').update(JSON.stringify([stationId, code.toLowerCase()])).digest('hex').slice(0, 24);
  const chargers = db.collection('Chargers');
  const ref = chargers.doc(id);
  await db.runTransaction(async tx => {
    const station = await tx.get(db.collection('Stations').doc(stationId));
    if (!station.exists) throw Object.assign(new Error('Không tìm thấy trạm.'), { status: 404 });
    const existing = await tx.get(chargers.where('stationId', '==', stationId));
    if (existing.docs.some(doc => String(doc.data().code || '').toLowerCase() === code.toLowerCase())) {
      throw Object.assign(new Error('Mã trụ đã có trong trạm này.'), { status: 409 });
    }
    tx.create(ref, { stationId, code, status: 'unknown', updatedAt: new Date() });
  });
  return res.status(201).json({ success: true, data: { id, stationId, code } });
});

router.get('/transaction-report', async (req, res) => {
  const range = amountRange(req.query);
  if (!range) {
    return res.status(400).json({ success: false, message: 'Khoảng tiền phải là số nguyên VND không âm, từ nhỏ đến lớn.' });
  }
  const dates = dateRange(req.query);
  if (!dates) return res.status(400).json({ success: false, message: 'Khoảng ngày báo cáo không hợp lệ.' });
  const snapshot = await db.collection('Transactions').get();
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, data: transactionReport(snapshot.docs, range, dates) });
});

router.get('/stations', getAllStationsAdmin);
router.post('/stations', createStation);
router.put('/stations/:id', updateStation);
router.delete('/stations/:id', deleteStation);

router.get('/stations/:id/sessions', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  const snapshot = await chargingSessionsCollection(db).where('stationId', '==', req.params.id).get();
  res.json({ success: true, data: snapshot.docs.map(doc => {
    const view = sessionView(doc);
    return view.receipt?.paymentStatus === 'voided'
      ? { ...view, voidReason: doc.data().voidReason, voidedBy: doc.data().voidedBy } : view;
  }) });
});

module.exports = router;