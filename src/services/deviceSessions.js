const { writeRevenueEntries } = require('../models/revenueDaily');
const { billingScaleForStation, billingEnergy } = require('../models/billingEnergy');
const { createHash, timingSafeEqual } = require('node:crypto');
const { db } = require('../config/firebase');
const { sessionReceipt } = require('../models/sessionReceipt');
const { momoConfig } = require('./momoPayments');
const { invoiceConfig, paymentView } = require('./sessionInvoices');
const timestamp = require('../models/timestamp');
const { deviceState } = require('../models/deviceState');

const chargers = db.collection.bind(db, 'Chargers');
const sessions = db.collection.bind(db, 'ChargingSessions');
const locks = db.collection.bind(db, 'ChargingUserLocks');
const IDLE_HEARTBEAT_WRITE_INTERVAL_MS = 20_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function verifyDevice(charger, token) {
  const hash = charger?.deviceKeyHash;
  if (!charger?.deviceManaged || typeof token !== 'string' ||
      typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash) ||
      !timingSafeEqual(Buffer.from(hash, 'hex'), createHash('sha256').update(token).digest())) {
    fail(401, 'Thiết bị chưa được xác thực.');
  }
}

async function registeredCharger(transaction, chargerId, token) {
  const ref = chargers().doc(chargerId);
  const data = (await transaction.get(ref)).data();
  verifyDevice(data, token);
  return { ref, data };
}

function persistChargerHeartbeat(tx, ref, previous, next, now) {
  const fields = ['voltage', 'simulatedVoltage', 'current', 'temperature', 'powerW'];
  const sensorAvailabilityChanged = fields.some(field => Number.isFinite(previous[field]) !== Number.isFinite(next[field]));
  const lastSeen = Date.parse(timestamp(previous.lastSeenAt));
  const idleAndStable = next.relayClosed === false &&
    previous.relayClosed === false && previous.status === next.status && !sensorAvailabilityChanged;
  if (!Object.hasOwn(next, 'wifiSetupRequestedUntil') && !Object.hasOwn(next, 'supportsWifiSetup') &&
      idleAndStable && Number.isFinite(lastSeen) && now.getTime() - lastSeen < IDLE_HEARTBEAT_WRITE_INTERVAL_MS) return;

  tx.update(ref, { ...next, lastSeenAt: now, updatedAt: now });
}

const ORPHANED_SESSION_GRACE_MS = 30000;

function canRecoverOrphan(session, now) {
  if (!session || !['active', 'charging'].includes(session.status)) return false;
  const activityAt = Date.parse(timestamp(session.updatedAt ?? session.authorizedAt));
  return Number.isFinite(activityAt) && now.getTime() - activityAt >= ORPHANED_SESSION_GRACE_MS;
}

async function heartbeat(chargerId, token, reading) {
  const { relayClosed, voltage = null, simulatedVoltage = null, current = null, temperature = null, powerW = null, energyKwh = null, elapsedSec = null } = reading;
  return db.runTransaction(async tx => {
    const ref = chargers().doc(chargerId);
    const data = (await tx.get(ref)).data();
    if (typeof token === 'string' && token.length && (!data || data.retiredAt)) {
      const archive = db.collection('RetiredChargers').doc(chargerId);
      if (data?.retiredAt) {
        tx.set(archive, {
          code: data.code ?? null, stationId: data.stationId ?? null,
          retiredAt: data.retiredAt, retiredBy: data.retiredBy ?? null,
        });
        tx.delete(ref);
        return { released: true };
      }
      if ((await tx.get(archive)).exists) return { released: true };
    }
    verifyDevice(data, token);
    const now = new Date();
    const supportsWifiSetup = reading.supportsWifiSetup === true;
    const openWifiSetup = supportsWifiSetup && !data.activeSessionId && relayClosed === false &&
      Date.parse(timestamp(data.wifiSetupRequestedUntil)) > now.getTime();
    const wifiChanges = {
      ...(supportsWifiSetup && data.supportsWifiSetup !== true ? { supportsWifiSetup: true } : {}),
      ...(openWifiSetup ? { wifiSetupRequestedUntil: null } : {}),
    };
    const wifiCommand = openWifiSetup ? { openWifiSetup: true } : {};
    if (data.monitoringOnly === true) {
      if (data.activeSessionId) fail(409, 'Trụ giám sát đang có phiên do backend quản lý.');
      const status = data.status === 'faulted' ? 'faulted' : relayClosed ? 'charging' : 'available';
      persistChargerHeartbeat(tx, ref, data, { relayClosed, voltage, simulatedVoltage, current, temperature, powerW, status, ...wifiChanges }, now);
      return { sessionId: null, stopRequested: false, ...wifiCommand };
    }
    const sessionId = data.activeSessionId || null;
    const sessionRef = sessionId ? sessions().doc(sessionId) : null;
    const session = sessionRef ? (await tx.get(sessionRef)).data() : null;
    const unexpectedRelay = relayClosed && !sessionId && data.status !== 'faulted';
    if (unexpectedRelay) {
      tx.create(db.collection('DeviceAlerts').doc(), {
        stationId: data.stationId, chargerId, reason: 'relay_closed_without_session',
        voltage, current, temperature, createdAt: now,
      });
    }
    const status = data.status === 'faulted' || unexpectedRelay ? 'faulted' : data.maintenance ? 'maintenance'
      : sessionId ? relayClosed ? 'charging' : 'reserved' : relayClosed ? 'faulted' : 'available';
    const budgetReached = session?.walletLimitVnd != null && Number.isFinite(energyKwh) &&
      billingEnergy(session, energyKwh) * session.pricePerKwh >= session.walletLimitVnd;
    if (session && relayClosed && ['active', 'charging'].includes(session.status)) {
      const measurements = { voltage, simulatedVoltage, current, powerW, energyKwh, elapsedSec };
      tx.update(sessionRef, { ...measurements, updatedAt: now,
        ...(session.status === 'active' ? { status: 'charging', startedAt: now } : {}) });
    }
    persistChargerHeartbeat(tx, ref, data, { relayClosed, voltage, simulatedVoltage, current, temperature, powerW, status, ...wifiChanges }, now);
    const recoverSessionId = reading.noLocalSession === true && relayClosed === false &&
      session?.chargerId === chargerId && canRecoverOrphan(session, now) ? sessionId : null;
    return { sessionId, ...(recoverSessionId ? { recoverSessionId } : {}), stopRequested: Boolean(session?.stopRequestedAt) || budgetReached || status === 'faulted' || (relayClosed && !sessionId), ...wifiCommand };
  });
}

async function requestWifiSetup(chargerId, adminId) {
  const ref = chargers().doc(chargerId);
  return db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger?.deviceManaged) fail(404, 'Không tìm thấy trụ đã ghép thiết bị.');
    if (deviceState(charger).offline) fail(409, 'Trụ mất kết nối. Mở cấu hình bằng nút tại trụ.');
    if (!charger.supportsWifiSetup) fail(409, 'Trụ cần firmware mới để nhận lệnh cấu hình Wi-Fi.');
    if (charger.activeSessionId || charger.relayClosed !== false || ['charging', 'reserved'].includes(charger.status)) {
      fail(409, 'Cần dừng sạc và xác nhận relay đã ngắt trước khi cấu hình Wi-Fi.');
    }
    const requestedUntil = new Date(Date.now() + 60000);
    tx.update(ref, { wifiSetupRequestedUntil: requestedUntil, wifiSetupRequestedBy: adminId });
    return { requestedUntil };
  });
}

async function validateStart(tx, data, uid) {
  if (data.status === 'faulted') fail(409, 'Trụ sạc chưa sẵn sàng: đang khóa do trạng thái lỗi (faulted).');
  if (data.monitoringOnly === true) fail(409, 'Trụ sạc chưa sẵn sàng: đang ở chế độ chỉ giám sát.');
  if (data.maintenance) fail(409, 'Trụ đang bảo trì.');
  if (data.activeSessionId) fail(409, 'Trụ đã có phiên sạc đang mở.');
  if (deviceState(data).offline) fail(409, 'Trụ sạc chưa sẵn sàng: heartbeat đã hết hạn.');
  if (data.relayClosed !== false) fail(409, 'Chưa xác nhận relay đã ngắt.');
  if (!['available', 'online'].includes(data.status)) fail(409, 'Trụ sạc chưa sẵn sàng.');
  const [stationSnapshot, cards] = await Promise.all([
    tx.get(db.collection('Stations').doc(data.stationId)),
    tx.get(db.collection('Rfids').where('rfid_uid', '==', uid)),
  ]);
  const station = stationSnapshot.data();
  if (station?.deviceProtocol !== 'v2' || !['active', 'available', 'online'].includes(String(station.status).toLowerCase())) {
    fail(409, 'Trạm sạc chưa sẵn sàng.');
  }
  const price = Number(station.price_per_kwh);
  if (!Number.isSafeInteger(price) || price <= 0) fail(409, 'Trạm chưa có đơn giá hợp lệ.');

  if (cards.size !== 1) fail(403, 'Thẻ RFID chưa được liên kết hợp lệ.');
  const card = cards.docs[0].data();
  if (card.locked === true) fail(403, 'Thẻ RFID đã bị khóa.');
  if (typeof card.user_id !== 'string' || !card.user_id.trim() || card.user_id.includes('/') ||
      ['.', '..'].includes(card.user_id) || Buffer.byteLength(card.user_id) > 1500) {
    fail(403, 'Bản ghi RFID thiếu ID tài khoản hợp lệ.');
  }
  const userRef = db.collection('Users').doc(card.user_id);
  const lock = locks().doc(card.user_id);
  const [userSnapshot, lockSnapshot] = await Promise.all([tx.get(userRef), tx.get(lock)]);
  const user = userSnapshot.data();
  const prepaid = process.env.FIRESTORE_MODE === 'cloud';
  const paymentMode = !prepaid && process.env.EV_SESSION_PAYMENT_MODE === 'qr' ? 'qr' : 'wallet';
  if (paymentMode === 'qr' && !invoiceConfig()?.bin && !momoConfig()) {
    fail(409, 'Chưa cấu hình VietQR hoặc MoMo cho thanh toán phiên sạc.');
  }
  if (!user) fail(403, 'Không tìm thấy tài khoản của thẻ.');
  if (paymentMode === 'wallet' && (!Number.isSafeInteger(user.wallet_balance) || user.wallet_balance < 10000)) {
    fail(prepaid ? 402 : 403, 'Số dư ví phải từ 10.000 VND.');
  }
  if (lockSnapshot.exists) fail(409, 'Tài khoản đang có phiên sạc khác.');
  const existingInvoices = await tx.get(sessions().where('userId', '==', card.user_id));
  if (existingInvoices.docs.some(doc => doc.data().amountDue > 0)) fail(409, 'Tài khoản còn phiên chưa thanh toán.');
  return { card, lock, price, paymentMode, walletLimitVnd: prepaid ? user.wallet_balance : null, billingScale: billingScaleForStation(data.stationId, station.billingScale) };
}

function captureIsOpen(capture) {
  return Date.parse(timestamp(capture?.expiresAt)) > Date.now();
}

async function armRfidCapture(chargerId, adminId) {
  const ref = chargers().doc(chargerId);
  return db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    if (!charger?.deviceManaged || charger.monitoringOnly || charger.status === 'faulted' ||
        charger.activeSessionId || charger.relayClosed !== false || deviceState(charger).offline) {
      fail(409, 'Chọn trụ RFID đang kết nối, không có phiên mở và relay đã ngắt.');
    }
    if (captureIsOpen(charger.rfidCapture) && charger.rfidCapture.adminId !== adminId) {
      fail(409, 'Trụ đang được quản trị viên khác dùng để đọc thẻ.');
    }
    const capture = { adminId, expiresAt: new Date(Date.now() + 60000) };
    tx.update(ref, { rfidCapture: capture });
    return capture;
  });
}

async function getRfidCapture(chargerId, adminId) {
  const capture = (await chargers().doc(chargerId).get()).data()?.rfidCapture;
  if (!captureIsOpen(capture) || capture.adminId !== adminId) return { active: false };
  return { active: true, uid: capture.uid ?? null, expiresAt: timestamp(capture.expiresAt) };
}

async function cancelRfidCapture(chargerId, adminId) {
  const ref = chargers().doc(chargerId);
  await db.runTransaction(async tx => {
    const capture = (await tx.get(ref)).data()?.rfidCapture;
    if (capture?.adminId === adminId) tx.update(ref, { rfidCapture: null });
  });
}

async function checkStart(chargerId, uid) {
  return db.runTransaction(async tx => {
    const data = (await tx.get(chargers().doc(chargerId))).data();
    if (!data) fail(404, 'Không tìm thấy trụ.');
    if (data.deviceManaged !== true) fail(409, 'Trụ chưa được ghép thiết bị.');
    const { price, paymentMode } = await validateStart(tx, data, uid);
    return { allowed: true, pricePerKwh: price, paymentMode };
  }, { readOnly: true });
}

function startResponse(sessionId, session) {
  const { pricePerKwh, walletLimitVnd, billingScale = 1 } = session;
  return { sessionId, allowed: true, pricePerKwh,
    ...(walletLimitVnd != null ? { walletLimitVnd, energyLimitKwh: walletLimitVnd / pricePerKwh / billingScale } : {}) };
}

function cancellationRef(chargerId, requestId) {
  const id = createHash('sha256').update(JSON.stringify([chargerId, requestId])).digest('hex');
  return db.collection('ChargingStartCancellations').doc(id);
}

async function cancelStartRequest(chargerId, token, requestId) {
  return db.runTransaction(async tx => {
    const { ref, data } = await registeredCharger(tx, chargerId, token);
    const cancellation = cancellationRef(chargerId, requestId);
    if ((await tx.get(cancellation)).exists) return;
    const sessionRef = data.activeSessionId ? sessions().doc(data.activeSessionId) : null;
    const session = sessionRef ? (await tx.get(sessionRef)).data() : null;
    const now = new Date();
    if (session?.requestId === requestId) {
      if (session.status !== 'active' || session.startedAt || session.energyKwh > 0 ||
          session.elapsedSec > 0 || data.relayClosed !== false || data.status === 'charging') {
        fail(409, 'Phiên đã cấp điện. Cần gửi số đo kết thúc hoặc đối soát.');
      }
      const lockRef = locks().doc(session.userId);
      const lock = (await tx.get(lockRef)).data();
      tx.update(sessionRef, { status: 'interrupted', reason: 'unstarted_cancelled', endedAt: now, updatedAt: now });
      tx.update(ref, { activeSessionId: null, updatedAt: now,
        status: data.status === 'faulted' ? 'faulted' : data.maintenance ? 'maintenance' : 'available' });
      if (lock?.sessionId === data.activeSessionId) tx.delete(lockRef);
    }
    tx.create(cancellation, { createdAt: now });
  });
}

async function startSession(chargerId, token, uid, requestId, supportsWalletLimit) {
  const session = sessions().doc();
  return db.runTransaction(async tx => {
    const { ref, data } = await registeredCharger(tx, chargerId, token);
    if (requestId && (await tx.get(cancellationRef(chargerId, requestId))).exists) {
      fail(409, 'Yêu cầu quẹt thẻ đã hết hạn.');
    }
    if (requestId && data.activeSessionId && data.monitoringOnly !== true && data.status !== 'faulted') {
      const current = (await tx.get(sessions().doc(data.activeSessionId))).data();
      if (current?.requestId === requestId && current.rfidUid === uid && current.status === 'active' &&
          data.relayClosed === false && !current.stopRequestedAt && !data.maintenance && !deviceState(data).offline) {
        if (current.walletLimitVnd != null && !supportsWalletLimit) fail(409, 'Cần cập nhật firmware để giới hạn theo số dư ví.');
        return startResponse(data.activeSessionId, current);
      }
    }
    if (requestId && data.lastRfidCaptureRequestId === requestId) return { cardCaptured: true, allowed: false };
    if (captureIsOpen(data.rfidCapture)) {
      if (data.activeSessionId || data.relayClosed !== false) fail(409, 'Không thể đọc thẻ khi trụ đang cấp điện.');
      if (!data.rfidCapture.uid || requestId) {
        tx.update(ref, {
          ...(!data.rfidCapture.uid ? { rfidCapture: { ...data.rfidCapture, uid } } : {}),
          ...(requestId ? { lastRfidCaptureRequestId: requestId } : {}),
        });
      }
      return { cardCaptured: true, allowed: false };
    }
    const { card, lock, price, paymentMode, billingScale, walletLimitVnd } = await validateStart(tx, data, uid);
    if (walletLimitVnd != null && !supportsWalletLimit) fail(409, 'Cần cập nhật firmware để giới hạn theo số dư ví.');

    const now = new Date();
    tx.create(lock, { sessionId: session.id });
    const reservation = {
      stationId: data.stationId, chargerId, userId: card.user_id, rfidUid: uid,
      ...(requestId ? { requestId } : {}), status: 'active', pricePerKwh: price, paymentMode, ...(billingScale !== 1 ? { billingScale } : {}), authorizedAt: now, updatedAt: now,
      ...(walletLimitVnd != null ? { walletLimitVnd } : {}),
    };
    tx.create(session, reservation);
    tx.update(ref, { activeSessionId: session.id, status: 'reserved', updatedAt: now });
    return startResponse(session.id, reservation);
  });
}

const faultReasons = new Set(['overcurrent', 'overtemperature', 'emergency', 'meter_fault']);
const finalStates = new Set(['completed', 'stopped', 'faulted', 'interrupted']);

function stopResponse(sessionId, session) {
  return { sessionId, status: session.status, chargedAmount: session.chargedAmount ?? null,
    receipt: sessionReceipt(sessionId, session), payment: paymentView(session, true) };
}

async function deviceReceipt(chargerId, token, sessionId) {
  const charger = (await chargers().doc(chargerId).get()).data();
  verifyDevice(charger, token);
  const session = (await sessions().doc(sessionId).get()).data();
  if (!session || session.chargerId !== chargerId) fail(404, 'Không tìm thấy phiên sạc.');
  if (!finalStates.has(session.status)) fail(409, 'Phiên sạc chưa kết thúc.');
  return stopResponse(sessionId, session);
}

async function stopSession(chargerId, token, sessionId, reading) {
  const sessionRef = sessions().doc(sessionId);
  const paymentRef = db.collection('Transactions').doc('device-' + sessionId);
  return db.runTransaction(async tx => {
    const { ref, data } = await registeredCharger(tx, chargerId, token);
    const session = (await tx.get(sessionRef)).data();
    if (!session || session.chargerId !== chargerId) fail(404, 'Không tìm thấy phiên sạc.');
    if (finalStates.has(session.status)) return stopResponse(sessionId, session);
    if (data.activeSessionId !== sessionId) fail(409, 'Phiên không còn gắn với trụ.');
    if (reading.relayClosed !== false) fail(409, 'Chưa xác nhận relay đã ngắt.');
    const recovering = reading.reason === 'device_recovery';
    if (recovering) {
      const orphaned = reading.noLocalSession === true;
      if (orphaned && (data.relayClosed !== false || !canRecoverOrphan(session, new Date()))) {
        fail(409, 'Chưa đủ điều kiện đối soát phiên mất dấu.');
      }
      const unstarted = orphaned && session.status === 'active' && !session.startedAt &&
        (session.energyKwh == null || session.energyKwh === 0) &&
        (session.elapsedSec == null || session.elapsedSec === 0);
      if (unstarted) {
        const lockRef = locks().doc(session.userId);
        const lock = (await tx.get(lockRef)).data();
        const now = new Date();
        const closed = { status: 'interrupted', reason: 'unstarted_cancelled', endedAt: now, updatedAt: now };
        tx.update(sessionRef, closed);
        tx.update(ref, { activeSessionId: null, updatedAt: now,
          status: data.status === 'faulted' ? 'faulted' : data.maintenance ? 'maintenance' : 'available' });
        if (lock?.sessionId === sessionId) tx.delete(lockRef);
        return stopResponse(sessionId, { ...session, ...closed });
      }
      if (session.status !== 'charging' || !Number.isFinite(session.energyKwh) || session.energyKwh < 0) {
        fail(409, 'Phiên gián đoạn chưa có số đo xác thực. Cần Admin đối soát.');
      }
      reading = { ...reading, energyKwh: session.energyKwh, elapsedSec: session.elapsedSec,
        voltage: session.voltage, current: session.current, temperature: session.temperature };
    }

    const userRef = db.collection('Users').doc(session.userId);
    const user = (await tx.get(userRef)).data();
    const lock = locks().doc(session.userId);
    const lockData = (await tx.get(lock)).data();
    const billedEnergyKwh = billingEnergy(session, reading.energyKwh);
    const measuredCost = Math.round(billedEnergyKwh * session.pricePerKwh);
    if (!Number.isSafeInteger(measuredCost) || measuredCost < 0) fail(400, 'Điện năng hoặc đơn giá không hợp lệ.');
    const balance = user?.wallet_balance;
    const walletAvailable = Number.isSafeInteger(balance) && balance >= 0 ? balance : 0;
    const cost = session.walletLimitVnd != null ? Math.min(measuredCost, session.walletLimitVnd, walletAvailable) : measuredCost;
    const qrEnabled = Boolean(invoiceConfig());
    const directQr = session.paymentMode === 'qr';
    const settledAmount = !directQr && Number.isSafeInteger(balance) && balance >= 0 ? Math.min(balance, cost) : 0;
    const amountDue = cost - settledAmount;
    const paymentStatus = amountDue === 0 ? 'paid' : qrEnabled ? 'pending' : 'due';
    const paymentCode = 'EV' + sessionId;
    const confirmed = Boolean(user) && (settledAmount > 0 || cost === 0);

    const now = new Date();
    const remoteStop = reading.reason === 'admin_remote' && Boolean(session.stopRequestedAt);
    const reason = remoteStop && session.overloadTestRequested === true ? 'overload_test'
      : reading.reason === 'admin_remote' && !remoteStop ? 'user_stop' : reading.reason;
    const faulted = faultReasons.has(reason);
    const status = faulted ? 'faulted' : recovering ? 'interrupted' : remoteStop ? 'stopped' : 'completed';

    const startTime = session.startedAt && (typeof session.startedAt.toMillis === 'function'
      ? session.startedAt.toMillis() : new Date(session.startedAt).getTime());
    const elapsedSec = Number.isSafeInteger(reading.elapsedSec) && reading.elapsedSec >= 0 ? reading.elapsedSec
      : !recovering && Number.isFinite(startTime) ? Math.max(0, Math.round((now.getTime() - startTime) / 1000)) : null;

    if (settledAmount) tx.update(userRef, { wallet_balance: balance - settledAmount });
    const payment = {
      transaction_type: 'charging', status: 'completed', session_id: sessionId,
      station_id: session.stationId, charger_id: chargerId, user_id: session.userId,
      energy_kwh: reading.energyKwh,
      ...(session.billingScale ? { billing_scale: session.billingScale, billed_energy_kwh: billedEnergyKwh } : {}), ...(elapsedSec == null ? {} : { duration_min: Math.ceil(elapsedSec / 60) }), cost, settled_amount: settledAmount,
      settlement_status: confirmed ? 'confirmed' : 'unconfirmed', date: now,
      collections: settledAmount > 0 ? { wallet: { amount: settledAmount, date: now } } : {},
    };
    writeRevenueEntries(db, tx, paymentRef.id, payment);
    tx.create(paymentRef, payment);
    const closed = { status, reason, ...(cost < measuredCost ? { measuredCost } : {}), energyKwh: reading.energyKwh, elapsedSec, cost, amountDue,
      paymentStatus, paymentCode, chargedAmount: settledAmount, endedAt: now, updatedAt: now,
      ...(paymentStatus === 'paid' ? { paidAt: now } : {}) };
    tx.update(sessionRef, closed);
    tx.update(ref, {
      status: faulted || (recovering && data.status === 'faulted') ? 'faulted' : data.maintenance ? 'maintenance' : 'available',
      activeSessionId: null, relayClosed: false, lastSeenAt: now, updatedAt: now,
      voltage: reading.voltage ?? null, simulatedVoltage: null, current: reading.current ?? null, temperature: reading.temperature ?? null, powerW: null,
    });
    if (lockData?.sessionId === sessionId) tx.delete(lock);
    if (session.overloadTestRequested === true) {
      tx.update(db.collection('DeviceAlerts').doc('overload-test-' + sessionId), {
        testStatus: reason === 'overload_test' ? 'confirmed' : 'ended_other',
        resolvedAt: now, endReason: reason,
      });
    }
    if (faulted) {
      tx.create(db.collection('DeviceAlerts').doc('session-' + sessionId), {
        stationId: session.stationId, chargerId, sessionId, reason,
        voltage: reading.voltage ?? null, current: reading.current ?? null,
        temperature: reading.temperature ?? null, createdAt: now,
      });
    }
    return stopResponse(sessionId, { ...session, ...closed });
  });
}

async function requestStop(sessionId, userId, overloadTest = false) {
  const ref = sessions().doc(sessionId);
  return db.runTransaction(async tx => {
    const session = (await tx.get(ref)).data();
    if (!session) fail(404, 'Không tìm thấy phiên sạc.');
    if (!['active', 'charging'].includes(session.status)) fail(409, 'Phiên sạc đã kết thúc.');
    const charger = (await tx.get(chargers().doc(session.chargerId))).data();
    if (!charger?.deviceManaged || charger.activeSessionId !== sessionId) fail(409, 'Thiết bị chưa hỗ trợ yêu cầu dừng.');
    if (overloadTest) {
      if (session.overloadTestRequested === true) return { sessionId, stopRequested: true };
      if (session.stopRequestedAt) fail(409, 'Phiên đã có yêu cầu dừng.');
      if (session.status !== 'charging' || charger.relayClosed !== true || charger.status !== 'charging' ||
          charger.monitoringOnly === true || charger.maintenance || deviceState(charger).offline) {
        fail(409, 'Kiểm thử cần trụ đang sạc, còn kết nối và relay đang đóng.');
      }
    }
    if (!session.stopRequestedAt) {
      const now = new Date();
      tx.update(ref, { stopRequestedAt: now, stopRequestedBy: userId, updatedAt: now,
        ...(overloadTest ? { overloadTestRequested: true } : {}),
      });
      if (overloadTest) {
        tx.create(db.collection('DeviceAlerts').doc('overload-test-' + sessionId), {
          stationId: session.stationId, chargerId: session.chargerId, sessionId,
          reason: 'overload_test', testStatus: 'pending', requestedBy: userId, createdAt: now,
        });
      }
    }
    return { sessionId, stopRequested: true };
  });
}

async function cancelUnstartedSession(sessionId, adminId) {
  const ref = sessions().doc(sessionId);
  return db.runTransaction(async tx => {
    const session = (await tx.get(ref)).data();
    if (!session) fail(404, 'Không tìm thấy phiên sạc.');
    if (session.reason === 'unstarted_cancelled') return { sessionId };
    const chargerRef = chargers().doc(session.chargerId);
    const charger = (await tx.get(chargerRef)).data();
    const lockRef = locks().doc(session.userId);
    const lock = (await tx.get(lockRef)).data();
    const authorizedAt = Date.parse(timestamp(session.authorizedAt));
    const lastSeen = Date.parse(timestamp(charger?.lastSeenAt));
    const now = Date.now();
    if (session.status !== 'active' || session.startedAt || session.endedAt || session.energyKwh > 0 || session.elapsedSec > 0 ||
        !session.stopRequestedAt || !Number.isFinite(authorizedAt) || now - authorizedAt < 60_000 ||
        !charger?.deviceManaged || charger.monitoringOnly || charger.activeSessionId !== sessionId ||
        charger.relayClosed !== false || !Number.isFinite(lastSeen) || lastSeen < authorizedAt + 60_000 ||
        deviceState(charger, now).offline || charger.status === 'faulted') {
      fail(409, 'Chỉ có thể hủy phiên chờ đã gửi lệnh dừng, chưa ghi nhận sạc và trụ còn online, relay ngắt sau ít nhất 60 giây.');
    }
    const endedAt = new Date(now);
    tx.update(ref, { status: 'interrupted', reason: 'unstarted_cancelled', endedAt, updatedAt: endedAt, cancelledBy: adminId });
    tx.update(chargerRef, { activeSessionId: null, status: charger.maintenance ? 'maintenance' : 'available', updatedAt: endedAt });
    if (lock?.sessionId === sessionId) tx.delete(lockRef);
    return { sessionId };
  });
}

async function closeInterruptedSession(sessionId, adminId, reason) {
  const ref = sessions().doc(sessionId);
  return db.runTransaction(async tx => {
    const session = (await tx.get(ref)).data();
    if (!session) fail(404, 'Không tìm thấy phiên sạc.');
    if (session.reason === 'admin_interrupted_close') return { sessionId };
    const chargerRef = chargers().doc(session.chargerId);
    const charger = (await tx.get(chargerRef)).data();
    const requestedAt = Date.parse(timestamp(session.stopRequestedAt));
    const seenAt = Date.parse(timestamp(charger?.lastSeenAt));
    const now = new Date();
    if (session.status !== 'charging' || session.endedAt || !Number.isFinite(requestedAt) ||
        now.getTime() - requestedAt < 60_000 || !(seenAt >= requestedAt) ||
        !charger?.deviceManaged || charger.monitoringOnly || charger.activeSessionId !== sessionId ||
        charger.relayClosed !== false || deviceState(charger, now.getTime()).offline) {
      fail(409, 'Cần phiên đã sạc, lệnh dừng đã gửi ít nhất 60 giây và telemetry mới xác nhận relay đã ngắt.');
    }
    const lockRef = locks().doc(session.userId);
    const lock = (await tx.get(lockRef)).data();
    let cost = 0;
    let measuredCost;
    if (session.walletLimitVnd != null) {
      const userRef = db.collection('Users').doc(session.userId);
      const user = (await tx.get(userRef)).data();
      measuredCost = Math.round(billingEnergy(session) * session.pricePerKwh);
      if (!Number.isSafeInteger(measuredCost) || measuredCost < 0 ||
          !Number.isSafeInteger(user?.wallet_balance) || user.wallet_balance < 0) {
        fail(409, 'Cần số đo hợp lệ đã nhận từ trụ và số dư ví hợp lệ để đối soát phiên.');
      }
      cost = Math.min(measuredCost, session.walletLimitVnd, user.wallet_balance);
      if (cost) tx.update(userRef, { wallet_balance: user.wallet_balance - cost });
      const paymentRef = db.collection('Transactions').doc('device-' + sessionId);
      const payment = {
        transaction_type: 'charging', status: 'completed', session_id: sessionId,
        station_id: session.stationId, charger_id: session.chargerId, user_id: session.userId,
        energy_kwh: session.energyKwh, cost, settled_amount: cost,
        settlement_status: 'confirmed', date: now,
        collections: cost ? { wallet: { amount: cost, date: now } } : {},
      };
      writeRevenueEntries(db, tx, paymentRef.id, payment);
      tx.create(paymentRef, payment);
    }
    tx.update(ref, {
      status: 'interrupted', reason: 'admin_interrupted_close', closedBy: adminId, closeReason: reason,
      endedAt: now, updatedAt: now, cost, amountDue: 0, chargedAmount: cost, paymentStatus: 'paid',
      ...(cost > 0 ? { paidAt: now } : {}),
      ...(measuredCost > cost ? { measuredCost } : {}),
    });
    tx.update(chargerRef, { activeSessionId: null, updatedAt: now,
      status: charger.status === 'faulted' ? 'faulted' : charger.maintenance ? 'maintenance' : 'available' });
    if (lock?.sessionId === sessionId) tx.delete(lockRef);
    if (session.overloadTestRequested === true) {
      tx.set(db.collection('DeviceAlerts').doc('overload-test-' + sessionId),
        { testStatus: 'ended_other', resolvedAt: now, endReason: 'admin_interrupted_close' }, { merge: true });
    }
    return { sessionId };
  });
}

async function reportIdleFault(chargerId, token, eventId, reading) {
  return db.runTransaction(async tx => {
    const { ref, data } = await registeredCharger(tx, chargerId, token);
    const alert = db.collection('DeviceAlerts').doc(chargerId + ':' + eventId);
    if ((await tx.get(alert)).exists) return;
    if (data.activeSessionId) fail(409, 'Gửi sự cố cùng mã phiên và điện năng qua endpoint kết thúc phiên.');
    const now = new Date();
    tx.create(alert, {
      stationId: data.stationId, chargerId, reason: reading.reason,
      voltage: reading.voltage ?? null, current: reading.current ?? null,
      temperature: reading.temperature ?? null, createdAt: now,
    });
    tx.update(ref, { status: 'faulted', relayClosed: false, lastSeenAt: now, updatedAt: now,
      voltage: reading.voltage ?? null, simulatedVoltage: null, current: reading.current ?? null, temperature: reading.temperature ?? null });
  });
}

module.exports = { checkStart, cancelStartRequest, deviceReceipt, heartbeat, startSession, stopSession, requestStop, cancelUnstartedSession, closeInterruptedSession, reportIdleFault, requestWifiSetup, faultReasons, armRfidCapture, getRfidCapture, cancelRfidCapture };
