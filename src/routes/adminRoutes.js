const { createEnrollment, requireIdle } = require('../services/deviceEnrollment');
const { createHash, randomBytes } = require('node:crypto');
const { deviceState } = require('../models/deviceState');
const { energyWindow, energyReport } = require('../models/energyReport');
// src/routes/adminRoutes.js
const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { chargingSessionsCollection } = require('../models/chargingSession');
const { amountRange, dateRange, transactionReport } = require('../models/transactionReport');
const { validId, sessionView } = require('./sessionData');
const { readRevenueReport } = require('../models/revenueDaily');
const { verifyAdmin, verifyRfidOperator } = require('../middlewares/authMiddleware');
const { getAllStationsAdmin, createStation, updateStation, deleteStation, suggestStationAddresses } = require('../controllers/adminController');

const { listRequests, decideRequest, deviceApiUrl } = require('../services/chargerRequests');

const { invoiceConfig } = require('../services/sessionInvoices');
const { requestStop, cancelUnstartedSession, closeInterruptedSession, requestWifiSetup, armRfidCapture, getRfidCapture, cancelRfidCapture } = require('../services/deviceSessions');
const timestamp = require('../models/timestamp');

const { bindRfidForUser } = require('../controllers/rfidController');

const { momoConfig } = require('../services/momoPayments');
const { topUpConfig } = require('../services/cloudTopups');

router.get('/operating-settings', verifyAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: {
    firestoreMode: process.env.FIRESTORE_EMULATOR_HOST ? 'emulator' : 'cloud',
    paymentMode: process.env.FIRESTORE_MODE !== 'cloud' && process.env.EV_SESSION_PAYMENT_MODE === 'qr' ? 'qr' : 'wallet',
    vietQrConfigured: Boolean(invoiceConfig()?.bin),
    momoConfigured: Boolean(momoConfig()),
    walletTopUpEnabled: process.env.FIRESTORE_MODE !== 'cloud' || Boolean(topUpConfig()) ||
      (Boolean(momoConfig()) && process.env.EV_WALLET_TOPUP_ENABLED === 'true'),
    scaledBillingStationId: process.env.EV_SCALED_BILLING_STATION_ID || null,
  } });
});

router.get('/alerts', verifyAdmin, async (req, res) => {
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

router.use('/rfid/capture', verifyAdmin);
router.route('/rfid/capture/:id')
  .post(async (req, res) => {
    if (process.env.FIRESTORE_MODE === 'cloud') return res.status(410).json({
      success: false, message: 'Thẻ mới được cấp tại quầy qua đầu đọc USB.',
    });
    if (!validId(req.params.id)) return res.sendStatus(400);
    const { expiresAt } = await armRfidCapture(req.params.id, req.user.userId);
    res.status(201).json({ success: true, data: { expiresAt } });
  })
  .get(async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(400);
    res.set('Cache-Control', 'no-store').json({ success: true, data: await getRfidCapture(req.params.id, req.user.userId) });
  })
  .delete(async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(400);
    await cancelRfidCapture(req.params.id, req.user.userId);
    res.json({ success: true });
  });

router.get('/rfid', verifyRfidOperator, async (req, res) => {
  const snapshot = await db.collection('Rfids').get();
  res.json({ success: true, data: snapshot.docs.map(doc => {
    const { rfid_uid, user_id, locked, owner_email } = doc.data();
    return { id: doc.id, uid: rfid_uid, userId: user_id, ownerEmail: owner_email, locked: locked === true };
  }) });
});

router.post('/rfid', verifyRfidOperator, async (req, res) => {
  if (process.env.FIRESTORE_MODE === 'cloud' && req.user.role !== 'counter') {
    return res.status(403).json({ success: false, message: 'Đăng nhập bằng tài khoản nhân viên quầy để cấp thẻ.' });
  }
  const { email, rfidUid, captureChargerId } = req.body || {};
  const usbOnly = process.env.FIRESTORE_MODE === 'cloud' || req.user.role === 'counter';
  if (usbOnly && captureChargerId !== undefined) {
    return res.status(410).json({ success: false, message: 'Thẻ mới được cấp tại quầy qua đầu đọc USB.' });
  }
  if (typeof email !== 'string' || email.trim().length > 254 || !email.trim().includes('@') ||
      (captureChargerId === undefined
        ? (usbOnly && req.body?.reader !== 'usb') || typeof rfidUid !== 'string' || !/^(?:[0-9a-f]{2}){2,10}$/i.test(rfidUid.trim())
        : !validId(captureChargerId))) {
    return res.status(400).json({ success: false, message: 'Nhập email tài khoản và quét thẻ bằng đầu đọc USB hoặc tại trụ.' });
  }
  const accounts = await db.collection('Users').where('email', '==', email.trim()).get();
  if (accounts.size !== 1) {
    return res.status(accounts.empty ? 404 : 409).json({ success: false,
      message: accounts.empty ? 'Không tìm thấy tài khoản có email này.' : 'Email trùng trên nhiều tài khoản.' });
  }
  if (accounts.docs[0].data().role !== 'user') {
    return res.status(400).json({ success: false, message: 'Chỉ cấp thẻ cho tài khoản khách hàng.' });
  }
  return bindRfidForUser(res, {
    userId: accounts.docs[0].id, rfidUid, ownerEmail: email.trim(), captureChargerId, adminId: req.user.userId,
  });
});

router.patch('/rfid/:id', verifyRfidOperator, async (req, res) => {
  if (!validId(req.params.id) || typeof req.body?.locked !== 'boolean') return res.sendStatus(400);
  const ref = db.collection('Rfids').doc(req.params.id);
  await db.runTransaction(async tx => {
    if (!(await tx.get(ref)).exists) throw Object.assign(new Error('Không tìm thấy thẻ.'), { status: 404 });
    tx.update(ref, { locked: req.body.locked, lockUpdatedBy: req.user.userId, lockUpdatedAt: new Date() });
  });
  return res.json({ success: true });
});

router.use(verifyAdmin);

router.patch('/rfid-operators', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const { enabled } = req.body || {};
  if (email.length > 254 || !email.includes('@') || typeof enabled !== 'boolean') return res.sendStatus(400);
  const accounts = await db.collection('Users').where('email', '==', email).get();
  if (accounts.size !== 1) {
    return res.status(accounts.empty ? 404 : 409).json({ success: false,
      message: accounts.empty ? 'Không tìm thấy tài khoản nhân viên.' : 'Email trùng trên nhiều tài khoản.' });
  }
  const ref = db.collection('Users').doc(accounts.docs[0].id);
  await db.runTransaction(async tx => {
    const account = (await tx.get(ref)).data();
    if (account?.email !== email || !['user', 'counter'].includes(account.role)) {
      throw Object.assign(new Error('Không thể thay đổi quyền của tài khoản này.'), { status: 409 });
    }
    tx.update(ref, { role: enabled ? 'counter' : 'user', roleUpdatedAt: new Date(), roleUpdatedBy: req.user.userId });
  });
  return res.json({ success: true, message: enabled ? 'Đã cấp quyền nhân viên quầy.' : 'Đã thu hồi quyền nhân viên quầy.' });
});

router.get('/charger-directory', async (req, res) => {
  const chargers = await db.collection('Chargers').get();
  res.json({ success: true, data: chargers.docs.map(doc => ({
    id: doc.id, code: doc.data().code, retired: Boolean(doc.data().retiredAt),
  })) });
});

router.patch('/chargers/:id', async (req, res) => {
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!validId(req.params.id) || !code || code.length > 40) {
    return res.status(400).json({ success: false, message: 'Nhập mã trụ từ 1 đến 40 ký tự.' });
  }
  const collection = db.collection('Chargers');
  const ref = collection.doc(req.params.id);
  await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger || charger.retiredAt) throw Object.assign(new Error('Không tìm thấy trụ đang vận hành.'), { status: 404 });
    const existing = await tx.get(collection.where('stationId', '==', charger.stationId));
    const reservedId = createHash('sha256').update(JSON.stringify([charger.stationId, code.toLowerCase()])).digest('hex').slice(0, 24);
    if (existing.docs.some(doc => doc.id !== ref.id &&
        (doc.id === reservedId || String(doc.data().code || '').trim().toLowerCase() === code.toLowerCase()))) {
      throw Object.assign(new Error('Mã trụ đã được dùng trong trạm này.'), { status: 409 });
    }
    tx.update(ref, { code, updatedAt: new Date() });
  });
  return res.json({ success: true });
});

router.delete('/chargers/:id', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  const ref = db.collection('Chargers').doc(req.params.id);
  await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    const archive = db.collection('RetiredChargers').doc(ref.id);
    if (!charger) {
      if ((await tx.get(archive)).exists) return;
      throw Object.assign(new Error('Không tìm thấy trụ.'), { status: 404 });
    }
    if (!charger.retiredAt) requireIdle(charger);
    const neverActivated = !charger.lastSeenAt && !charger.deviceKeyHash && !charger.monitoringOnly;
    const state = deviceState(charger);
    if (!charger.retiredAt && !neverActivated && (state.offline || state.relayClosed !== false)) {
      throw Object.assign(new Error('Cần tín hiệu mới xác nhận relay đã ngắt trước khi gỡ trụ.'), { status: 409 });
    }
    const now = new Date();
    tx.set(archive, {
      code: charger.code ?? null, stationId: charger.stationId ?? null,
      retiredAt: charger.retiredAt ?? now, retiredBy: charger.retiredBy ?? req.user.userId,
    });
    tx.delete(ref);
  });
  return res.json({ success: true });
});

router.post('/chargers/:id/wifi-setup', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  const data = await requestWifiSetup(req.params.id, req.user.userId);
  return res.status(202).json({ success: true, data });
});

router.patch('/chargers/:id/maintenance', async (req, res) => {
  if (!validId(req.params.id) || typeof req.body?.maintenance !== 'boolean') return res.sendStatus(400);
  const ref = db.collection('Chargers').doc(req.params.id);
  await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger || charger.retiredAt) throw Object.assign(new Error('Không tìm thấy trụ.'), { status: 404 });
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

router.post('/sessions/:id/close-interrupted', async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!validId(req.params.id) || req.body?.confirmed !== true || !reason || reason.length > 250) {
    return res.status(400).json({ success: false, message: 'Xác nhận đã kiểm tra relay và nhập lý do đóng phiên.' });
  }
  const data = await closeInterruptedSession(req.params.id, req.user.userId, reason);
  return res.json({ success: true, data });
});

router.post('/sessions/:id/overload-test', async (req, res) => {
  if (!validId(req.params.id)) return res.sendStatus(400);
  res.status(202).json({ success: true, data: await requestStop(req.params.id, req.user.userId, true) });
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

function newDeviceKey() {
  const deviceKey = randomBytes(32).toString('hex');
  return { deviceKey, deviceKeyHash: createHash('sha256').update(deviceKey).digest('hex') };
}

function enableDeviceProtocol(tx, ref, station, enabled) {
  if (!station) throw Object.assign(new Error('Không tìm thấy trạm.'), { status: 404 });
  if (station.deviceProtocol === 'v2') return;
  if (enabled !== true) {
    throw Object.assign(new Error('Cần xác nhận bật giao thức ESP32 v2 cho trạm.'), { status: 409 });
  }
  tx.update(ref, { deviceProtocol: 'v2', updatedAt: new Date() });
}

router.post('/chargers/:id/enrollment', async (req, res) => {
  const apiUrl = deviceApiUrl(false);
  if (!validId(req.params.id)) return res.sendStatus(400);
  const ref = db.collection('Chargers').doc(req.params.id);
  const { code, expiresAt, record } = createEnrollment(req.user.userId);
  const chargerCode = await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger) throw Object.assign(new Error('Không tìm thấy trụ.'), { status: 404 });
    if (charger.monitoringOnly) throw Object.assign(new Error('Trụ chỉ giám sát dùng luồng cấp khóa hiện tại.'), { status: 409 });
    requireIdle(charger);
    const stationRef = db.collection('Stations').doc(charger.stationId);
    const station = (await tx.get(stationRef)).data();
    enableDeviceProtocol(tx, stationRef, station, req.body?.enableStation);
    tx.update(ref, { enrollment: record });
    return charger.code;
  });
  res.set('Cache-Control', 'no-store').json({ success: true, data: {
    id: ref.id, code: chargerCode, pairingCode: ref.id + ':' + code, expiresAt, apiUrl,
  } });
});

router.post('/chargers/:id/device-key', async (req, res) => {
  const apiUrl = deviceApiUrl(false);
  if (!validId(req.params.id)) return res.sendStatus(400);
  const ref = db.collection('Chargers').doc(req.params.id);
  const { deviceKey, deviceKeyHash } = newDeviceKey();
  const data = await db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger) throw Object.assign(new Error('Không tìm thấy trụ.'), { status: 404 });
    if (charger.retiredAt) throw Object.assign(new Error('Trụ đã ngừng sử dụng.'), { status: 409 });
    if (charger.activeSessionId || charger.relayClosed === true || ['charging', 'reserved'].includes(charger.status)) {
      throw Object.assign(new Error('Chỉ cấp hoặc đổi khóa khi trụ đã dừng và không còn phiên đang mở.'), { status: 409 });
    }
    if (!charger.monitoringOnly) {
      const stationRef = db.collection('Stations').doc(charger.stationId);
      const station = (await tx.get(stationRef)).data();
      enableDeviceProtocol(tx, stationRef, station, req.body?.enableStation);
    }
    tx.update(ref, { deviceKeyHash, enrollment: null, deviceManaged: true, lastSeenAt: null, updatedAt: new Date() });
    return { id: ref.id, code: charger.code, deviceKey, apiUrl, monitoringOnly: charger.monitoringOnly === true };
  });
  res.set('Cache-Control', 'no-store').json({ success: true, data });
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
  const credentials = req.body?.provision === true ? newDeviceKey() : null;
  const enrollment = req.body?.provision === 'pairing' ? createEnrollment(req.user.userId) : null;
  const apiUrl = credentials || enrollment ? deviceApiUrl(false) : undefined;
  await db.runTransaction(async tx => {
    const stationRef = db.collection('Stations').doc(stationId);
    const station = await tx.get(stationRef);
    if (!station.exists) throw Object.assign(new Error('Không tìm thấy trạm.'), { status: 404 });
    const existing = await tx.get(chargers.where('stationId', '==', stationId));
    if (existing.docs.some(doc => doc.id === id || String(doc.data().code || '').toLowerCase() === code.toLowerCase())) {
      throw Object.assign(new Error('Mã trụ đã có trong trạm này.'), { status: 409 });
    }
    if (credentials || enrollment) enableDeviceProtocol(tx, stationRef, station.data(), req.body?.enableStation);
    tx.create(ref, { stationId, code, status: 'unknown', updatedAt: new Date(),
      ...(credentials ? { deviceManaged: true, monitoringOnly: false, deviceKeyHash: credentials.deviceKeyHash } : {}),
      ...(enrollment ? { deviceManaged: true, monitoringOnly: false, enrollment: enrollment.record } : {}),
    });
  });
  if (credentials || enrollment) res.set('Cache-Control', 'no-store');
  return res.status(201).json({ success: true, data: {
    id, stationId, code, apiUrl, ...(credentials ? { deviceKey: credentials.deviceKey } : {}),
    ...(enrollment ? { pairingCode: id + ':' + enrollment.code, expiresAt: enrollment.expiresAt } : {}),
  } });
});

let reportSnapshot;
let reportReadUntil = 0;

function readTransactions(paginated) {
  if (!paginated) return db.collection('Transactions').get();
  if (reportSnapshot && Date.now() < reportReadUntil) return reportSnapshot;
  reportReadUntil = Infinity;
  reportSnapshot = db.collection('Transactions').get().then(snapshot => {
    reportReadUntil = Date.now() + 10000;
    return snapshot;
  }).catch(error => {
    reportSnapshot = null;
    throw error;
  });
  return reportSnapshot;
}

router.get('/transaction-report', async (req, res) => {
  const range = amountRange(req.query);
  if (!range) {
    return res.status(400).json({ success: false, message: 'Khoảng tiền phải là số nguyên VND không âm, từ nhỏ đến lớn.' });
  }
  const dates = dateRange(req.query);
  if (!dates) return res.status(400).json({ success: false, message: 'Khoảng ngày báo cáo không hợp lệ.' });
  const { page, category, search } = req.query;
  if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,7}$/.test(page) ||
      (category !== undefined && !['chargingConfirmed', 'chargingUnconfirmed', 'topup', 'unknown'].includes(category)) ||
      (search !== undefined && (typeof search !== 'string' || search.length > 120)))) {
    return res.status(400).json({ success: false, message: 'Bộ lọc phân trang không hợp lệ.' });
  }
  const term = page === undefined ? '' : search?.trim().toLocaleLowerCase('vi-VN') || '';
  const useDaily = req.query.revenue === '1' && category === 'chargingConfirmed' && process.env.EV_REVENUE_DAILY_INDEX === '1';
  const [report, stations, chargers] = await Promise.all([
    useDaily ? readRevenueReport(db, range, dates)
      : readTransactions(page !== undefined).then(snapshot => transactionReport(snapshot.docs, range, dates)),
    term ? db.collection('Stations').get() : null,
    term ? db.collection('Chargers').get() : null,
  ]);
  if (page !== undefined) {
    const stationNames = new Map(stations?.docs.map(doc => [doc.id, doc.data().name]));
    const chargerCodes = new Map(chargers?.docs.map(doc => [doc.id, doc.data().code]));
    const rows = report.transactions.filter(tx => (!category || tx.category === category) &&
      (!term || [tx.id, tx.stationId, tx.chargerId, stationNames.get(tx.stationId), chargerCodes.get(tx.chargerId)]
        .some(value => String(value ?? '').toLocaleLowerCase('vi-VN').includes(term))));
    const size = 8;
    const pageCount = Math.max(1, Math.ceil(rows.length / size));
    const current = Math.min(Number(page), pageCount);
    report.transactions = rows.slice((current - 1) * size, current * size);
    report.pagination = { page: current, pageSize: size, pageCount, total: rows.length };
  }
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, data: report });
});

router.get('/charger-requests', (req, res) => listRequests(req, res, true));
router.get('/stations/:stationId/charger-requests', (req, res) => listRequests(req, res));
router.post('/stations/:stationId/charger-requests/:id/decision', decideRequest);
router.get('/stations/address-search', suggestStationAddresses);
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