const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { beforeEach, test } = require('node:test');

const secret = 'test-device-key';
const deviceKeyHash = createHash('sha256').update(secret).digest('hex');
let documents;
let nextId;
function snapshot(id, data) {
  return { id, exists: data !== undefined, data: () => data };
}
function collection(name) {
  return {
    doc(id = String(++nextId)) { return { name, id, async get() { return read(this); } }; },
    where(field, operator, value) {
      assert.equal(operator, '==');
      return { name, field, value, async get() { return read(this); } };
    },
  };
}
function read(ref) {
  const entries = documents[ref.name] || {};
  if (ref.id) return snapshot(ref.id, entries[ref.id]);
  const docs = Object.entries(entries).filter(([, data]) => !ref.field || data[ref.field] === ref.value)
    .map(([id, data]) => snapshot(id, data));
  return { docs, size: docs.length };
}
const db = { collection, async runTransaction(callback) {
  const changes = [];
  function change(ref, method, data) {
    changes.push(() => {
      const target = documents[ref.name] ||= {};
      if (method === 'delete') delete target[ref.id];
      else target[ref.id] = { ...target[ref.id], ...data };
    });
  }
  const result = await callback({
    get: async ref => read(ref),
    update: (ref, data) => change(ref, 'update', data),
    create: (ref, data) => change(ref, 'create', data),
    set: (ref, data) => change(ref, 'set', data),
    delete: ref => change(ref, 'delete'),
  });
  for (const apply of changes) apply();
  return result;
} };

const firebasePath = require.resolve('../src/config/firebase');
require.cache[firebasePath] = { id: firebasePath, loaded: true, exports: { db } };
const { heartbeat, startSession, stopSession, requestStop, reportIdleFault } = require('../src/services/deviceSessions');
const { deviceState } = require('../src/models/deviceState');
const { listChargers } = require('../src/models/charger');

beforeEach(() => {
  nextId = 0;
  const ready = { deviceManaged: true, deviceKeyHash, status: 'available', stationId: 'station', relayClosed: false, lastSeenAt: new Date() };
  documents = {
    Chargers: { first: { ...ready }, second: { ...ready } },
    Stations: { station: { status: 'Active', price_per_kwh: 4000, deviceProtocol: 'v2' } },
    Rfids: {
      first: { rfid_uid: 'CARD01', user_id: 'user' },
      second: { rfid_uid: 'CARD02', user_id: 'user' },
    },
    Users: { user: { wallet_balance: 20000 } },
  };
});

test('low wallet balance, locked cards, maintenance and invalid device credentials prevent authorization', async () => {
  documents.Users.user.wallet_balance = 9999;
  await assert.rejects(startSession('first', secret, 'CARD01'), /10.000/);
  assert.equal(documents.ChargingSessions, undefined);
  documents.Users.user.wallet_balance = 10000;
  documents.Rfids.first.locked = true;
  await assert.rejects(startSession('first', secret, 'CARD01'), /bị khóa/);
  documents.Rfids.first.locked = false;
  documents.Chargers.first.maintenance = true;
  await assert.rejects(startSession('first', secret, 'CARD01'), /bảo trì/);
  await assert.rejects(heartbeat('first', 'wrong', { relayClosed: false }), /xác thực/);
});

test('one account cannot reserve two chargers with the same or a second RFID card', async () => {
  await startSession('first', secret, 'CARD01');
  await assert.rejects(startSession('second', secret, 'CARD01'), /phiên sạc khác/);
  await assert.rejects(startSession('second', secret, 'CARD02'), /phiên sạc khác/);
  assert.equal(Object.keys(documents.ChargingSessions).length, 1);
});

test('remote stop waits for relay acknowledgement and stop retry cannot debit twice', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  documents.Stations.station.price_per_kwh = 9000;
  await heartbeat('first', secret, { relayClosed: true, voltage: 220 });
  assert.equal(documents.ChargingSessions[sessionId].status, 'charging');
  await requestStop(sessionId, 'admin');
  assert.equal(documents.Users.user.wallet_balance, 20000);
  assert.equal((await heartbeat('first', secret, { relayClosed: true })).stopRequested, true);
  await assert.rejects(stopSession('first', secret, sessionId, { relayClosed: true }), /relay đã ngắt/);
  const reading = { relayClosed: false, energyKwh: 1.5, reason: 'admin_remote' };
  const result = await stopSession('first', secret, sessionId, reading);
  assert.deepEqual(await stopSession('first', secret, sessionId, reading), result);
  assert.equal(result.status, 'stopped');
  assert.equal(documents.Users.user.wallet_balance, 14000);
  assert.equal(Object.keys(documents.Transactions).length, 1);
  assert.equal(documents.Transactions['device-' + sessionId].charger_id, 'first');
  assert.equal(documents.ChargingUserLocks.user, undefined);
});

test('demo scale is fixed at session start and billing preserves the measured energy', async () => {
  documents.Stations.station.billingScale = 2500000;
  const { sessionId } = await startSession('first', secret, 'CARD01');
  documents.Stations.station.billingScale = 1;
  await stopSession('first', secret, sessionId, { relayClosed: false, energyKwh: 0.000001077917, reason: 'rfid' });
  const session = documents.ChargingSessions[sessionId];
  assert.equal(session.billingScale, 2500000);
  assert.equal(session.energyKwh, 0.000001077917);
  assert.equal(documents.Users.user.wallet_balance, 9221);
});

test('fault settlement and idle alerts store readings and keep charger blocked', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await stopSession('first', secret, sessionId, { relayClosed: false, energyKwh: 0.5,
    reason: 'overcurrent', voltage: 217, current: 21, temperature: 36 });
  assert.equal(documents.DeviceAlerts['session-' + sessionId].current, 21);
  assert.equal(documents.Chargers.first.status, 'faulted');
  await heartbeat('first', secret, { relayClosed: false });
  await assert.rejects(startSession('first', secret, 'CARD01'), /chưa sẵn sàng/);
  const fault = { reason: 'overtemperature', temperature: 80 };
  await reportIdleFault('second', secret, 'fault-event', fault);
  await reportIdleFault('second', secret, 'fault-event', fault);
  assert.equal(Object.keys(documents.DeviceAlerts).length, 2);
});

test('heartbeat expires after 30 seconds and report suppresses stale relay state', async () => {
  const charger = documents.Chargers.first;
  const now = Date.now();
  charger.lastSeenAt = new Date(now - 30000);
  assert.equal(deviceState(charger, now).offline, false);
  assert.equal(deviceState(charger, now + 1).offline, true);
  charger.lastSeenAt = new Date(now - 31000);
  const result = await listChargers(db, { stationId: 'station', status: 'offline' });
  assert.equal(result.filteredCount, 1);
  assert.equal(result.data[0].relayClosed, null);
  await assert.rejects(startSession('first', secret, 'CARD01'), /chưa sẵn sàng/);
  await heartbeat('first', secret, { relayClosed: false });
  assert.equal(deviceState(documents.Chargers.first).offline, false);
});

test('monitoring-only hardware can report local relay and INA219 without opening an API session', async () => {
  documents.Chargers.first.monitoringOnly = true;
  const result = await heartbeat('first', secret, { relayClosed: true, voltage: 4.1, current: 0.015 });
  assert.deepEqual(result, { sessionId: null, stopRequested: false });
  assert.equal(documents.Chargers.first.status, 'charging');
  assert.equal(documents.Chargers.first.current, 0.015);
  assert.equal(documents.ChargingSessions, undefined);
  await heartbeat('first', secret, { relayClosed: false, voltage: 4, current: 0 });
  await assert.rejects(startSession('first', secret, 'CARD01'), /chưa sẵn sàng/);
});

test('direct QR closes the measured session without wallet debit until the authorized callback', async () => {
  const keys = ['EV_QR_BANK', 'EV_QR_ACCOUNT', 'EV_QR_WEBHOOK_TOKEN', 'EV_SESSION_PAYMENT_MODE'];
  const originals = keys.map(key => process.env[key]);
  const callbackToken = 'demo-token-that-is-at-least-32-characters';
  Object.assign(process.env, { EV_QR_BANK: 'MB', EV_QR_ACCOUNT: '123456789', EV_QR_WEBHOOK_TOKEN: callbackToken, EV_SESSION_PAYMENT_MODE: 'qr' });
  try {
    documents.Users.user.wallet_balance = 0;
    const { paymentView, confirmInvoice } = require('../src/services/sessionInvoices');
    const id = (await startSession('first', secret, 'CARD01', 'request-test-01')).sessionId;
    assert.equal((await startSession('first', secret, 'CARD01', 'request-test-01')).sessionId, id);
    await heartbeat('first', secret, { relayClosed: true, voltage: 10, current: 5, powerW: 50, energyKwh: 0.2, elapsedSec: 20 });
    const { sessionView } = require('../src/routes/sessionData');
    const live = sessionView(snapshot(id, documents.ChargingSessions[id]));
    assert.equal(live.voltage, 10);
    assert.equal(live.current, 5);
    assert.equal(documents.ChargingSessions[id].powerW, 50);
    const { deviceReceipt } = require('../src/services/deviceSessions');
    const stop = { relayClosed: false, energyKwh: 0.5, elapsedSec: 90, reason: 'user_stop' };
    const closed = await stopSession('first', secret, id, stop);
    assert.equal(closed.receipt.totalVnd, 2000);
    assert.equal(closed.receipt.elapsedSec, 90);
    assert.equal(closed.receipt.energyKwh, 0.5);
    assert.equal(closed.receipt.averagePowerW, 20000);
    assert.equal(closed.receipt.collectedVnd, 0);
    assert.equal(closed.receipt.dueVnd, 2000);
    assert.ok(closed.payment.qr.size >= 21 && closed.payment.qr.size <= 57);
    assert.equal(closed.payment.qr.hex.length, Math.ceil(closed.payment.qr.size ** 2 / 8) * 2);
    await assert.rejects(deviceReceipt('second', secret, id), /Không tìm thấy/);
    await assert.rejects(deviceReceipt('first', 'wrong', id), /xác thực/);
    assert.deepEqual(await deviceReceipt('first', secret, id), closed);
    const session = documents.ChargingSessions[id];
    assert.equal(session.paymentStatus, 'pending');
    assert.equal(session.amountDue, 2000);
    assert.equal(documents.Users.user.wallet_balance, 0);
    assert.equal(documents.Transactions['device-' + id].settlement_status, 'unconfirmed');
    await assert.rejects(startSession('second', secret, 'CARD01'), /chưa thanh toán/);
    assert.match(paymentView(session).qrUrl, /amount=2000/);

    async function callback(authorization, fields = {}) {
      let code;
      const res = { status(value) { code = value; return this; }, json() { return code; } };
      return confirmInvoice({ get: () => authorization, body: { code: session.paymentCode, amount: 2000, reference: 'test-ref', ...fields } }, res);
    }
    assert.equal(await callback(''), 401);
    assert.equal(await callback('Bearer ' + callbackToken, { amount: 100 }), 409);
    assert.equal(await callback('Bearer ' + callbackToken), 200);
    assert.equal(await callback('Bearer ' + callbackToken), 200);
    assert.equal(await callback('Bearer ' + callbackToken, { reference: 'different-ref' }), 409);
    assert.equal(documents.ChargingSessions[id].amountDue, 0);
    assert.equal(documents.ChargingSessions[id].chargedAmount, 2000);
    const paid = await deviceReceipt('first', secret, id);
    assert.equal(paid.receipt.collectedVnd, 2000);
    assert.equal(paid.receipt.dueVnd, 0);
    assert.equal(paid.payment, null);
    assert.equal(paid.receipt.paymentStatus, 'paid');
    assert.ok(paid.receipt.paidAt);
    assert.deepEqual(await stopSession('first', secret, id, stop), paid);
    assert.equal(paymentView(documents.ChargingSessions[id]), null);
    assert.equal(documents.Users.user.wallet_balance, 0);
    assert.equal(Object.keys(documents.PaymentReceipts).length, 1);
  } finally {
    for (const [index, key] of keys.entries()) {
      if (originals[index] === undefined) delete process.env[key];
      else process.env[key] = originals[index];
    }
  }
});

test('cloud top-up credits the exact amount once after a verified callback', async () => {
  const keys = ['FIRESTORE_MODE', 'EV_WALLET_TOPUP_ENABLED', 'EV_QR_BANK', 'EV_QR_ACCOUNT', 'EV_QR_WEBHOOK_TOKEN'];
  const previous = keys.map(key => process.env[key]);
  const callbackToken = 'authorized-cloud-topup-test-token';
  Object.assign(process.env, { FIRESTORE_MODE: 'cloud', EV_WALLET_TOPUP_ENABLED: 'true',
    EV_QR_BANK: '970422', EV_QR_ACCOUNT: '123456789', EV_QR_WEBHOOK_TOKEN: callbackToken });
  try {
    const { confirmCloudTopup } = require('../src/services/cloudTopups');
    const code = 'NAP0123456789ABCDEF';
    documents.Transactions = { [code]: {
      user_id: 'user', transaction_type: 'topup', transfer_content: code, status: 'pending', amount: 12000,
    } };
    async function callback(authorization, fields = {}) {
      let status;
      const res = { status(value) { status = value; return this; }, json() { return status; } };
      return confirmCloudTopup({ get: () => authorization, body: { code, amount: 12000, reference: 'bank-1', ...fields } }, res);
    }
    const auth = 'Bearer ' + callbackToken;
    assert.equal(await callback(''), 401);
    assert.equal(await callback(auth, { amount: 12001 }), 409);
    assert.equal(documents.Users.user.wallet_balance, 20000);
    assert.equal(await callback(auth), 200);
    assert.equal(await callback(auth), 200);
    assert.equal(await callback(auth, { reference: 'bank-2' }), 409);
    assert.equal(documents.Users.user.wallet_balance, 32000);
    assert.equal(documents.Transactions[code].status, 'success');
    assert.equal(Object.keys(documents.PaymentReceipts).length, 1);
  } finally {
    for (const [index, key] of keys.entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
  }
});

test('an unexpected closed relay records one alert and keeps the charger blocked', async () => {
  assert.equal((await heartbeat('first', secret, { relayClosed: true, voltage: 3.1 })).stopRequested, true);
  await heartbeat('first', secret, { relayClosed: true });
  await heartbeat('first', secret, { relayClosed: false });
  assert.equal(documents.Chargers.first.status, 'faulted');
  const alerts = Object.values(documents.DeviceAlerts);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].reason, 'relay_closed_without_session');
  assert.equal(alerts[0].chargerId, 'first');
  await assert.rejects(startSession('first', secret, 'CARD01'), /faulted/);
});

test('start diagnostics do not reserve a session and identify the next blocking condition', async () => {
  const { checkStart } = require('../src/services/deviceSessions');
  const before = structuredClone(documents);
  assert.equal((await checkStart('first', 'CARD01')).allowed, true);
  assert.deepEqual(documents, before);
  documents.Chargers.first.status = 'faulted';
  await assert.rejects(checkStart('first', 'CARD01'), /faulted/);
  documents.Chargers.first.status = 'available';
  await assert.rejects(checkStart('first', 'UNKNOWN'), /Thẻ RFID/);
  await assert.rejects(startSession('first', secret, 'UNKNOWN'), /Thẻ RFID/);
});

test('a low-energy session preserves measured electricity when its VND cost rounds to zero', async () => {
  documents.Stations.station.price_per_kwh = 40000;
  const { sessionId } = await startSession('first', secret, 'CARD01');
  const { receipt, payment } = await stopSession('first', secret, sessionId, {
    relayClosed: false, energyKwh: 0.00000048, elapsedSec: 109, reason: 'user_stop',
  });
  assert.equal(receipt.energyKwh, 0.00000048);
  assert.ok(Math.abs(receipt.energyChargeBeforeRoundingVnd - 0.0192) < 1e-9);
  assert.equal(receipt.totalVnd, 0);
  assert.equal(receipt.dueVnd, 0);
  assert.equal(payment, null);
});

test('remote overload test waits for the relay, records one result and does not flag a real overload', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await assert.rejects(requestStop(sessionId, 'admin', true), /relay đang đóng/);
  await heartbeat('first', secret, { relayClosed: true });
  await requestStop(sessionId, 'admin', true);
  await requestStop(sessionId, 'other-admin', true);
  const alert = documents.DeviceAlerts['overload-test-' + sessionId];
  assert.equal(alert.requestedBy, 'admin');
  assert.equal(alert.testStatus, 'pending');
  assert.equal((await heartbeat('first', secret, { relayClosed: true })).stopRequested, true);
  await assert.rejects(stopSession('first', secret, sessionId, { relayClosed: true }), /relay đã ngắt/);
  assert.equal(documents.DeviceAlerts['overload-test-' + sessionId].testStatus, 'pending');
  const reading = { relayClosed: false, energyKwh: 0.5, reason: 'admin_remote' };
  await stopSession('first', secret, sessionId, reading);
  await stopSession('first', secret, sessionId, reading);
  assert.equal(documents.ChargingSessions[sessionId].reason, 'overload_test');
  assert.equal(documents.ChargingSessions[sessionId].status, 'stopped');
  assert.equal(documents.Chargers.first.status, 'available');
  assert.equal(documents.DeviceAlerts['overload-test-' + sessionId].testStatus, 'confirmed');
  assert.equal(Object.keys(documents.DeviceAlerts).length, 1);
  assert.equal(Object.keys(documents.Transactions).length, 1);
});

test('a real fault during a test is logged separately and does not confirm the simulation', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await heartbeat('first', secret, { relayClosed: true });
  await requestStop(sessionId, 'admin', true);
  await stopSession('first', secret, sessionId, { relayClosed: false, energyKwh: 0, reason: 'overcurrent' });
  assert.equal(documents.DeviceAlerts['overload-test-' + sessionId].testStatus, 'ended_other');
  assert.equal(documents.DeviceAlerts['session-' + sessionId].reason, 'overcurrent');
  assert.equal(documents.Chargers.first.status, 'faulted');
});

test('meter fault closes the session, records a device alert and blocks the next start', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await heartbeat('first', secret, { relayClosed: true });
  await stopSession('first', secret, sessionId, { relayClosed: false, energyKwh: 0, reason: 'meter_fault' });
  assert.equal(documents.DeviceAlerts['session-' + sessionId].reason, 'meter_fault');
  assert.equal(documents.ChargingSessions[sessionId].status, 'faulted');
  assert.equal(documents.Chargers.first.status, 'faulted');
  await assert.rejects(startSession('first', secret, 'CARD01'), /faulted/);
});

test('cloud sessions require budget-aware firmware and stop and debit within the original wallet balance', async () => {
  const previous = process.env.FIRESTORE_MODE;
  process.env.FIRESTORE_MODE = 'cloud';
  try {
    documents.Stations.station.billingScale = 2500000;
    documents.Users.user.wallet_balance = 9999;
    await assert.rejects(startSession('first', secret, 'CARD01', 'budget01', true), /10.000/);
    documents.Users.user.wallet_balance = 10000;
    await assert.rejects(startSession('first', secret, 'CARD01', 'budget01'), /firmware/);
    const start = await startSession('first', secret, 'CARD01', 'budget01', true);
    assert.equal(start.walletLimitVnd, 10000);
    assert.equal(start.energyLimitKwh, 0.000001);
    assert.deepEqual(await startSession('first', secret, 'CARD01', 'budget01', true), start);

    documents.Users.user.wallet_balance = 20000;
    assert.equal((await heartbeat('first', secret, { relayClosed: true, energyKwh: 0.0000011 })).stopRequested, true);
    const reading = { relayClosed: false, energyKwh: 0.0000011, reason: 'user_stop' };
    const result = await stopSession('first', secret, start.sessionId, reading);
    assert.equal(result.receipt.measuredCost, 11000);
    assert.equal(result.receipt.totalVnd, 10000);
    assert.equal(result.receipt.dueVnd, 0);
    assert.equal(result.payment, null);
    assert.equal(documents.Users.user.wallet_balance, 10000);
    assert.deepEqual(await stopSession('first', secret, start.sessionId, reading), result);
    assert.equal(documents.Users.user.wallet_balance, 10000);
  } finally {
    if (previous === undefined) delete process.env.FIRESTORE_MODE;
    else process.env.FIRESTORE_MODE = previous;
  }
});

test('an opted-in station freezes its scale and bills the wallet without scaling recorded measurements', async () => {
  const previous = process.env.EV_SCALED_BILLING_STATION_ID;
  const { energyReport, energyWindow } = require('../src/models/energyReport');
  const { normalizeTransaction } = require('../src/models/transactionReport');
  try {
    process.env.EV_SCALED_BILLING_STATION_ID = 'station';
    documents.Stations.station.price_per_kwh = 40000;
    const { sessionId } = await startSession('first', secret, 'CARD01');
    delete process.env.EV_SCALED_BILLING_STATION_ID;
    const stop = { relayClosed: false, energyKwh: 0.016 / 1000 / 60, elapsedSec: 60, reason: 'user_stop' };
    const result = await stopSession('first', secret, sessionId, stop);
    assert.equal(result.receipt.totalVnd, 4667);
    assert.equal(result.receipt.collectedVnd, 4667);
    assert.equal(result.receipt.energyKwh, stop.energyKwh);
    assert.ok(Math.abs(result.receipt.billedEnergyKwh - 7 / 60) < 1e-9);
    assert.equal(documents.Users.user.wallet_balance, 15333);
    const transaction = documents.Transactions['device-' + sessionId];
    assert.equal(transaction.energy_kwh, stop.energyKwh);
    const report = normalizeTransaction(snapshot('device-' + sessionId, transaction));
    assert.equal(report.category, 'chargingConfirmed');
    assert.equal(report.amount, 4667);
    const session = documents.ChargingSessions[sessionId];
    assert.equal(energyReport([snapshot(sessionId, session)], energyWindow(7, Date.now() + 1000)).totalKWh, stop.energyKwh);
    await stopSession('first', secret, sessionId, stop);
    assert.equal(documents.Users.user.wallet_balance, 15333);
  } finally {
    if (previous === undefined) delete process.env.EV_SCALED_BILLING_STATION_ID;
    else process.env.EV_SCALED_BILLING_STATION_ID = previous;
  }
});

test('ESP32 simulated voltage is exposed separately from physical measurements', async () => {
  const { sessionView } = require('../src/routes/sessionData');
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await heartbeat('first', secret, { relayClosed: true, voltage: 3.116, simulatedVoltage: 219.9896, current: 0.0052 });
  const view = sessionView(snapshot(sessionId, documents.ChargingSessions[sessionId]));
  assert.equal(view.voltage, 3.116);
  assert.equal(view.simulatedVoltage, 219.9896);
  assert.equal(deviceState(documents.Chargers.first).simulatedVoltage, 219.9896);
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.8 });
  assert.equal(deviceState(documents.Chargers.first).simulatedVoltage, undefined);
});

test('a pending reservation stays out of charging and can be cancelled after a fresh open-relay report', async () => {
  const { cancelUnstartedSession } = require('../src/services/deviceSessions');
  const { sessionId } = await startSession('first', secret, 'CARD01');
  assert.equal(documents.Chargers.first.status, 'reserved');
  await heartbeat('first', secret, { relayClosed: false });
  assert.equal(documents.Chargers.first.status, 'reserved');
  await requestStop(sessionId, 'admin');
  await assert.rejects(cancelUnstartedSession(sessionId, 'admin'), /60 giây/);
  documents.ChargingSessions[sessionId].authorizedAt = new Date(Date.now() - 65_000);
  await heartbeat('first', secret, { relayClosed: false });
  await cancelUnstartedSession(sessionId, 'admin');
  assert.equal(documents.Chargers.first.status, 'available');
  assert.equal(documents.ChargingSessions[sessionId].reason, 'unstarted_cancelled');
  assert.equal(documents.ChargingUserLocks.user, undefined);
  assert.equal(documents.Transactions, undefined);
  assert.ok((await startSession('first', secret, 'CARD01')).allowed);
});

test('a session that actually started cannot be cancelled as a reservation', async () => {
  const { cancelUnstartedSession } = require('../src/services/deviceSessions');
  const { sessionId } = await startSession('first', secret, 'CARD01');
  documents.ChargingSessions[sessionId].authorizedAt = new Date(Date.now() - 65_000);
  await heartbeat('first', secret, { relayClosed: true });
  await requestStop(sessionId, 'admin');
  await heartbeat('first', secret, { relayClosed: false });
  await assert.rejects(cancelUnstartedSession(sessionId, 'admin'), /chưa ghi nhận sạc/);
  assert.equal(documents.ChargingUserLocks.user.sessionId, sessionId);
});

test('idle heartbeats coalesce writes without delaying relay transitions or stop commands', async () => {
  const firstSeen = new Date(Date.now() - 10_000);
  const charger = documents.Chargers.first;
  Object.assign(charger, { lastSeenAt: firstSeen, voltage: 0.85 });
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.86 });
  assert.equal(documents.Chargers.first.lastSeenAt, firstSeen);
  assert.equal(documents.Chargers.first.voltage, 0.85);

  documents.Chargers.first.lastSeenAt = new Date(Date.now() - 20_000);
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.86 });
  assert.equal(documents.Chargers.first.voltage, 0.86);
  assert.equal(deviceState(documents.Chargers.first).offline, false);
  await heartbeat('first', secret, { relayClosed: false });
  assert.equal(documents.Chargers.first.voltage, null);

  const { sessionId } = await startSession('first', secret, 'CARD01');
  await heartbeat('first', secret, { relayClosed: true });
  assert.equal(documents.Chargers.first.relayClosed, true);
  await requestStop(sessionId, 'admin');
  assert.equal((await heartbeat('first', secret, { relayClosed: true })).stopRequested, true);
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.8 });
  assert.equal(documents.Chargers.first.status, 'reserved');
  const stopSeenAt = documents.Chargers.first.lastSeenAt;
  const waiting = await heartbeat('first', secret, { relayClosed: false, voltage: 0.81 });
  assert.equal(waiting.stopRequested, true);
  assert.equal(documents.Chargers.first.lastSeenAt, stopSeenAt);
  assert.equal(documents.Chargers.first.voltage, 0.8);
  await stopSession('first', secret, sessionId, { relayClosed: false, energyKwh: 0, reason: 'admin_remote' });
  assert.equal(documents.Chargers.first.relayClosed, false);
});

test('monitoring-only heartbeat throttles stable idle samples and records transitions immediately', async () => {
  Object.assign(documents.Chargers.first, { monitoringOnly: true, voltage: 0.8 });
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.81 });
  assert.equal(documents.Chargers.first.voltage, 0.8);
  await heartbeat('first', secret, { relayClosed: true, voltage: 3.1 });
  assert.equal(documents.Chargers.first.status, 'charging');
  await heartbeat('first', secret, { relayClosed: false, voltage: 0.81 });
  assert.equal(documents.Chargers.first.status, 'available');
});

test('admin reconciles a pending stop only with fresh open relay and preserves recorded energy', async () => {
  const { closeInterruptedSession, deviceReceipt } = require('../src/services/deviceSessions');
  const { sessionId } = await startSession('first', secret, 'CARD01');
  await heartbeat('first', secret, { relayClosed: true, energyKwh: 0.004, elapsedSec: 90 });
  await requestStop(sessionId, 'admin');
  const close = () => closeInterruptedSession(sessionId, 'admin', 'Thiết bị khởi động lại');
  await assert.rejects(close(), { status: 409 });

  const session = documents.ChargingSessions[sessionId];
  session.stopRequestedAt = new Date(Date.now() - 65_000);
  await assert.rejects(close(), { status: 409 });
  await heartbeat('first', secret, { relayClosed: false });
  documents.Chargers.first.lastSeenAt = new Date(Date.now() - 40_000);
  await assert.rejects(close(), { status: 409 });
  await heartbeat('first', secret, { relayClosed: false });

  await close();
  await close();
  const result = documents.ChargingSessions[sessionId];
  assert.equal(result.status, 'interrupted');
  assert.equal(result.closedBy, 'admin');
  assert.equal(result.energyKwh, 0.004);
  assert.equal(result.elapsedSec, 90);
  assert.equal(result.cost, 0);
  assert.equal(documents.Chargers.first.activeSessionId, null);
  assert.equal(documents.ChargingUserLocks.user, undefined);
  assert.equal(documents.Transactions?.['device-' + sessionId], undefined);
  assert.equal((await deviceReceipt('first', secret, sessionId)).status, 'interrupted');
});

test('Admin Wi-Fi setup is a one-shot request for an idle compatible trụ', async () => {
  const { requestWifiSetup } = require('../src/services/deviceSessions');
  const openRelay = { relayClosed: false, supportsWifiSetup: true };
  await assert.rejects(requestWifiSetup('first', 'admin'), { status: 409 });
  await heartbeat('first', secret, openRelay);
  assert.equal(documents.Chargers.first.supportsWifiSetup, true);
  await requestWifiSetup('first', 'admin');
  assert.equal((await heartbeat('first', secret, openRelay)).openWifiSetup, true);
  assert.equal((await heartbeat('first', secret, openRelay)).openWifiSetup, undefined);
  await startSession('first', secret, 'CARD01');
  await assert.rejects(requestWifiSetup('first', 'admin'), { status: 409 });
});

test('device pairing expires and is single-use with idempotent delivery to the same key', async () => {
  const { createEnrollment, redeemEnrollment } = require('../src/services/deviceEnrollment');
  const firstKey = 'a'.repeat(64);
  const otherKey = 'b'.repeat(64);
  const grant = createEnrollment('admin');
  const charger = documents.Chargers.first;
  charger.enrollment = grant.record;

  charger.activeSessionId = 'active';
  await assert.rejects(redeemEnrollment('first', grant.code, firstKey), { status: 409 });
  delete charger.activeSessionId;
  await assert.rejects(redeemEnrollment('first', '0'.repeat(48), firstKey), { status: 403 });

  await redeemEnrollment('first', grant.code, firstKey);
  await redeemEnrollment('first', grant.code, firstKey);
  await assert.rejects(redeemEnrollment('first', grant.code, otherKey), { status: 403 });
  await assert.rejects(heartbeat('first', secret, { relayClosed: false }), { status: 401 });
  assert.equal((await heartbeat('first', firstKey, { relayClosed: false })).sessionId, null);

  const expired = createEnrollment('admin');
  documents.Chargers.first.enrollment = { ...expired.record, expiresAt: new Date(0) };
  await assert.rejects(redeemEnrollment('first', expired.code, otherKey), { status: 403 });
});

test('RFID enrollment captures the first tap without opening a charging session', async () => {
  const { armRfidCapture, getRfidCapture, cancelRfidCapture } = require('../src/services/deviceSessions');
  await armRfidCapture('first', 'admin');
  await assert.rejects(armRfidCapture('first', 'another'), { status: 409 });
  assert.deepEqual(await startSession('first', secret, 'AABBCCDD'), { cardCaptured: true, allowed: false });
  await startSession('first', secret, '11223344', 'last-test-scan');
  assert.equal((await getRfidCapture('first', 'admin')).uid, 'AABBCCDD');
  assert.deepEqual(await getRfidCapture('first', 'another'), { active: false });
  assert.equal(documents.ChargingSessions, undefined);
  await cancelRfidCapture('first', 'admin');
  assert.equal((await getRfidCapture('first', 'admin')).active, false);
  assert.equal((await startSession('first', secret, '11223344', 'last-test-scan')).cardCaptured, true);
  const { sessionId } = await startSession('first', secret, 'CARD01');
  assert.ok(sessionId);
  await assert.rejects(armRfidCapture('first', 'admin'), { status: 409 });
});

test('device restart settles from the last saved reading and debits once', async () => {
  const { sessionId } = await startSession('first', secret, 'CARD01');
  const recovery = { relayClosed: false, reason: 'device_recovery' };
  await assert.rejects(stopSession('first', secret, sessionId, recovery), /chưa có số đo/);
  await heartbeat('first', secret, { relayClosed: true, energyKwh: 1, elapsedSec: 90 });
  await assert.rejects(stopSession('first', secret, sessionId, { ...recovery, relayClosed: true }), /relay/);
  const result = await stopSession('first', secret, sessionId, recovery);
  assert.equal(result.status, 'interrupted');
  assert.equal(result.receipt.energyKwh, 1);
  assert.equal(result.receipt.elapsedSec, 90);
  assert.equal(documents.Users.user.wallet_balance, 16000);
  assert.deepEqual(await stopSession('first', secret, sessionId, recovery), result);
  assert.equal(documents.Users.user.wallet_balance, 16000);
  assert.equal(documents.Chargers.first.activeSessionId, null);
});

test('cancelling a lost start reply clears an unpowered reservation and prevents delayed starts', async () => {
  const { cancelStartRequest } = require('../src/services/deviceSessions');
  const { sessionId } = await startSession('first', secret, 'CARD01', 'missed-reply');
  await cancelStartRequest('first', secret, 'missed-reply');
  await cancelStartRequest('first', secret, 'missed-reply');
  assert.equal(documents.Chargers.first.activeSessionId, null);
  assert.equal(documents.ChargingSessions[sessionId].reason, 'unstarted_cancelled');
  assert.equal(documents.Users.user.wallet_balance, 20000);
  assert.equal(documents.Transactions, undefined);
  await assert.rejects(startSession('first', secret, 'CARD01', 'missed-reply'), /hết hạn/);

  await cancelStartRequest('first', secret, 'late-request');
  await assert.rejects(startSession('first', secret, 'CARD01', 'late-request'), /hết hạn/);
  const next = await startSession('first', secret, 'CARD01', 'next-attempt');
  await heartbeat('first', secret, { relayClosed: true, energyKwh: 0.5 });
  await assert.rejects(cancelStartRequest('first', secret, 'next-attempt'), /đã cấp điện/);
  assert.equal(documents.Chargers.first.activeSessionId, next.sessionId);
});

test('idle device recovers stale reservations and measured sessions it no longer remembers', async () => {
  const idle = { relayClosed: false, noLocalSession: true };
  const recovery = { ...idle, reason: 'device_recovery' };
  const { sessionId } = await startSession('first', secret, 'CARD01', 'existing-reservation');
  assert.equal((await heartbeat('first', secret, idle)).recoverSessionId, undefined);
  await assert.rejects(stopSession('first', secret, sessionId, recovery), /chưa đủ điều kiện/i);
  documents.ChargingSessions[sessionId].updatedAt = new Date(Date.now() - 31000);
  assert.equal((await heartbeat('first', secret, { relayClosed: false })).recoverSessionId, undefined);
  assert.equal((await heartbeat('first', secret, idle)).recoverSessionId, sessionId);
  assert.equal((await stopSession('first', secret, sessionId, recovery)).status, 'interrupted');
  assert.equal(documents.ChargingUserLocks.user, undefined);
  assert.equal(documents.Users.user.wallet_balance, 20000);
  assert.equal(documents.Transactions, undefined);

  const second = await startSession('first', secret, 'CARD01', 'existing-charging');
  assert.equal((await heartbeat('first', secret, { ...idle, relayClosed: true, energyKwh: 0.5, elapsedSec: 90 })).recoverSessionId, undefined);
  documents.ChargingSessions[second.sessionId].updatedAt = new Date(Date.now() - 31000);
  await assert.rejects(stopSession('first', secret, second.sessionId, recovery), /chưa đủ điều kiện/i);
  assert.equal((await heartbeat('first', secret, idle)).recoverSessionId, second.sessionId);
  const closed = await stopSession('first', secret, second.sessionId, recovery);
  assert.equal(closed.receipt.energyKwh, 0.5);
  assert.equal(documents.Users.user.wallet_balance, 18000);
  assert.deepEqual(await stopSession('first', secret, second.sessionId, recovery), closed);
  assert.equal(documents.Users.user.wallet_balance, 18000);
});
