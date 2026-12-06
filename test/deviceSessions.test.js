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
    doc(id = String(++nextId)) { return { name, id }; },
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
