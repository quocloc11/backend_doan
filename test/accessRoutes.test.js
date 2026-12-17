const assert = require('node:assert/strict');
const { after, before, mock, test } = require('node:test');
const express = require('express');
const { createHash } = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const secret = 'local-test-signing-key';
const updatedAt = '2026-11-30T11:00:00.000Z';
const records = {
  Users: {
    u1: { email: 'user@example.invalid', role: 'user', wallet_balance: 12000, password: bcrypt.hashSync('test-password', 4), rfid_cards: [{ card_id: 'OLD1' }] },
    u2: { email: 'other@example.invalid', role: 'user', wallet_balance: 20000 },
    admin: { email: 'admin@example.invalid', role: 'admin' },
  },
  Rfids: { r1: { user_id: 'u1', rfid_uid: 'CARD1' } },
  Transactions: {
    t1: { user_id: 'u1', station_id: 'ST1', cost: 3000, date: updatedAt },
    pending: { user_id: 'u1', amount: 20000, status: 'pending', transfer_content: 'NAP TEST01' },
    t2: { user_id: 'u2', station_id: 'ST1', cost: 5000, date: updatedAt, status: 'completed' },
    r100: { transaction_type: 'charging', settlement_status: 'confirmed', settled_amount: 100, cost: 100, station_id: 'A', charger_id: '01' },
    r200: { transaction_type: 'charging', settlement_status: 'confirmed', settled_amount: 200, cost: 400, station_id: 'A' },
    r201: { transaction_type: 'charging', settlement_status: 'confirmed', settled_amount: 201, cost: 201, station_id: 'B', charger_id: '01' },
    r0: { transaction_type: 'charging', settlement_status: 'confirmed', settled_amount: 0, cost: 0 },
    legacy: { status: 'completed', cost: 150 },
    topo: { status: 'success', amount: 175, transfer_content: 'NAP LEGACY' },
    invalid: { transaction_type: 'charging', settlement_status: 'confirmed', settled_amount: 600, cost: 150 },
    unknown: { amount: 150 },
    missing: { status: 'completed' },
  },
  Stations: {
    ST1: { name: 'Station 1', status: 'Active', total_slots: 2 },
    managed: { name: 'Managed', status: 'Active', deviceProtocol: 'v2' },
  },
  Chargers: {
    managed: { deviceManaged: true, stationId: 'managed', status: 'unknown',
      deviceKeyHash: createHash('sha256').update('test-hardware').digest('hex') },
  },
  ChargingSessions: {
    s1: { userId: 'u1', stationId: 'ST1', chargerId: 'CH1', status: 'charging', updatedAt: { toDate: () => new Date(updatedAt) } },
    s2: { userId: 'u2', stationId: 'ST1', chargerId: 'CH2', status: 'completed' },
  },
};
const writes = [];
let exhaustStations = false;

function doc(id, data) {
  return { id, exists: Boolean(data), data: () => data };
}

function collection(name) {
  const data = records[name] || {};
  const documents = Object.entries(data).map(([id, value]) => doc(id, value));
  function snapshot(docs) {
    return { docs, empty: docs.length === 0, size: docs.length, forEach: callback => docs.forEach(callback) };
  }
  function ref(id = 'generatedId') {
    return {
      id, get: async () => doc(id, data[id]),
      update: async values => writes.push({ name, id, values }),
      set: async values => writes.push({ name, id, values }),
      delete: async () => { if (records[name]) delete records[name][id]; },
      create: async values => {
        const target = records[name] ||= {};
        assert.equal(target[id], undefined);
        target[id] = values;
      },
    };
  }
  return {
    get: async () => {
      if (exhaustStations && name === 'Stations') throw Object.assign(new Error('Quota exceeded'), { code: 8 });
      return snapshot(documents);
    },
    where(key, operator, value) {
      assert.equal(operator, '==');
      return { get: async () => snapshot(documents.filter(item => item.data()[key] === value)) };
    },
    doc: ref,
    add: async values => {
      const item = ref();
      await item.set(values);
      return item;
    },
  };
}

async function runTransaction(callback) {
  const operations = [];
  const result = await callback({
    get: ref => ref.get(),
    update: (ref, value) => operations.push(() => ref.update(value)),
    set: (ref, value) => operations.push(() => ref.set(value)),
    create: (ref, value) => operations.push(() => ref.create(value)),
    delete: ref => operations.push(() => ref.delete()),
  });
  for (const operation of operations) await operation();
  return result;
}

let server;
let baseUrl;
const previousSecret = process.env.JWT_SECRET;

before(async () => {
  process.env.JWT_SECRET = secret;
  const firebasePath = require.resolve('../src/config/firebase');
  require.cache[firebasePath] = { id: firebasePath, loaded: true, exports: { db: { collection, runTransaction } } };
  await new Promise((resolve, reject) => {
    const listen = express.application.listen;
    const listener = mock.method(express.application, 'listen', function () {
      server = listen.call(this, 0, '127.0.0.1', resolve);
      server.once('error', reject);
    });
    try {
      require('../src/server');
    } finally {
      listener.mock.restore();
    }
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (previousSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousSecret;
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

function token(userId, role = 'user') {
  return jwt.sign({ userId, role }, secret, { expiresIn: '5m' });
}

function request(path, { auth, method, body } = {}) {
  return fetch(baseUrl + path, {
    method,
    headers: {
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('admin routes require valid auth and use the current account role', async () => {
  assert.equal((await request('/admin/stations')).status, 401);
  assert.equal((await request('/admin/stations', { auth: jwt.sign({ userId: 'admin' }, 'invalid') })).status, 401);
  assert.equal((await request('/admin/stations', { auth: token('u1', 'admin') })).status, 403);
  assert.equal((await request('/admin/stations', { auth: token('admin') })).status, 200);
});

test('admin station metadata rejects relay, role, and occupancy fields', async () => {
  const auth = token('admin');
  for (const field of ['relay_status', 'role', 'available_slots', 'status']) {
    const response = await request('/admin/stations/ST1', { auth, method: 'PUT', body: { name: 'Updated', [field]: true } });
    assert.equal(response.status, 400, field);
  }
  const response = await request('/admin/stations/ST1', { auth, method: 'PUT', body: { name: 'Updated' } });
  assert.equal(response.status, 200);
  assert.equal(writes.at(-1).values.name, 'Updated');
  assert.ok(writes.at(-1).values.updatedAt);
});

test('profile and transaction reads expose only the signed-in account data', async () => {
  const auth = token('u1');
  const profile = await request('/me', { auth }).then(response => response.json());
  assert.equal(profile.data.role, 'user');
  assert.equal(profile.data.wallet_balance, 12000);
  assert.equal(profile.data.password, undefined);
  assert.deepEqual(profile.data.rfid_cards.map(card => card.cardId), ['OLD1', 'CARD1']);
  const transactions = await request('/me/transactions?userId=u2', { auth }).then(response => response.json());
  assert.deepEqual(transactions.data.map(item => item.id), ['t1', 'pending']);
});

test('sessions are scoped to owner or station admin, with normalized updatedAt', async () => {
  const auth = token('u1');
  const list = await request('/me/sessions?stationId=ST1', { auth }).then(response => response.json());
  assert.deepEqual(list.data.map(item => item.id), ['s1']);
  const own = await request('/me/sessions/s1', { auth }).then(response => response.json());
  assert.equal(own.data.updatedAt, updatedAt);
  assert.equal(own.data.userId, undefined);
  assert.equal((await request('/me/sessions/s2', { auth })).status, 404);
  assert.equal((await request('/admin/stations/ST1/sessions', { auth })).status, 403);
  const admin = await request('/admin/stations/ST1/sessions', { auth: token('admin') }).then(response => response.json());
  assert.deepEqual(admin.data.map(item => item.id), ['s1', 's2']);
});

test('top-up and RFID linking use the authenticated owner', async () => {
  const auth = token('u1');
  const topup = await request('/payment/create-topup-url', { auth, method: 'POST', body: { amount: 12000, userId: 'u2' } });
  assert.equal(topup.status, 200);
  assert.equal(writes.at(-1).values.user_id, 'u1');
  assert.equal(writes.at(-1).values.status, 'pending');
  assert.equal(writes.at(-1).values.transaction_type, 'topup');
  const link = await request('/me/rfid', { auth, method: 'POST', body: { rfidUid: ' new12 ', userId: 'u2' } });
  assert.equal(link.status, 200);
  assert.equal(writes.at(-1).values.user_id, 'u1');
  assert.equal(writes.at(-1).values.rfid_uid, 'NEW12');
});

test('device RFID and start/stop retain their legacy contract', async () => {
  const scan = await request('/station/rfid-scan', { method: 'POST', body: { rfidUid: 'CARD1', stationId: 'ST1' } });
  assert.equal(scan.status, 200);
  assert.equal((await scan.json()).allowed, true);
  const start = await request('/station/start', { method: 'POST', body: { stationId: 'ST1' } });
  assert.equal(start.status, 200);
  assert.equal(writes.at(-1).values.status, 'charging');
  const stop = await request('/station/stop', { method: 'POST', body: { stationId: 'ST1', totalSeconds: 60 } });
  assert.equal(stop.status, 200);
  assert.equal(writes.at(-1).values.status, 'completed');
  assert.equal(writes.at(-1).values.last_total_seconds, 60);
});

test('backend-issued login token is accepted by the account endpoint', async () => {
  const login = await request('/auth/login', {
    method: 'POST', body: { email: 'user@example.invalid', password: 'test-password' },
  });
  assert.equal(login.status, 200);
  const { token: auth, user } = await login.json();
  assert.equal(user.role, 'user');
  assert.equal((await request('/me', { auth })).status, 200);
});

test('legacy settlement and webhook still perform their existing writes', async () => {
  const stop = await request('/stop', {
    method: 'POST', body: { user_id: 'u1', station_id: 'ST1', energy_kwh: 1, duration_min: 1, cost: 3000 },
  });
  assert.equal(stop.status, 200);
  assert.equal((await stop.json()).transactionId, 'generatedId');
  assert.equal(writes.at(-3).values.wallet_balance, 9000);
  assert.equal(writes.at(-1).values.status, 'completed');
  assert.equal(writes.at(-1).values.settlement_status, 'confirmed');
  assert.equal(writes.at(-1).values.settled_amount, 3000);
  const webhook = await request('/payment/webhook', {
    method: 'POST', body: { content: 'NAP TEST01', transferAmount: 20000 },
  });
  assert.equal(webhook.status, 200);
  assert.equal(writes.at(-2).values.status, 'success');
  assert.equal(writes.at(-1).name, 'Users');
});

test('charging records the amount actually debited and leaves missing wallets unconfirmed', async () => {
  const options = { method: 'POST', body: { user_id: 'u1', station_id: 'ST1', cost: 15000 } };
  assert.equal((await request('/stop', options)).status, 200);
  assert.equal(writes.at(-3).values.wallet_balance, 0);
  assert.equal(writes.at(-1).values.cost, 15000);
  assert.equal(writes.at(-1).values.settled_amount, 12000);
  const writeCount = writes.length;
  options.body.user_id = 'missing-user';
  assert.equal((await request('/stop', options)).status, 200);
  assert.equal(writes.length, writeCount + 1);
  assert.equal(writes.at(-1).values.settlement_status, 'unconfirmed');
  assert.equal(writes.at(-1).values.settled_amount, undefined);
});

test('report is admin-only and aggregates the same inclusive transaction amount range', async () => {
  assert.equal((await request('/admin/transaction-report')).status, 401);
  assert.equal((await request('/admin/transaction-report', { auth: token('u1') })).status, 403);
  const auth = token('admin');
  const response = await request('/admin/transaction-report?minAmount=100&maxAmount=200', { auth });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(data.transactions.map(tx => tx.id), ['invalid', 'legacy', 'r100', 'r200', 'topo', 'unknown']);
  assert.deepEqual(data.categories, {
    chargingConfirmed: { count: 2, amount: 300 },
    chargingUnconfirmed: { count: 2, amount: 300 },
    topup: { count: 1, amount: 175 },
    unknown: { count: 1, amount: 150 },
  });
  assert.deepEqual(data.byStation, [{ stationId: 'A', count: 2, amount: 300 }]);
  assert.deepEqual(data.byCharger, [
    { stationId: 'A', chargerId: null, count: 1, amount: 200 },
    { stationId: 'A', chargerId: '01', count: 1, amount: 100 },
  ]);
});

test('report handles absent amounts, zero, one-sided bounds and invalid ranges', async () => {
  const auth = token('admin');
  const full = await request('/admin/transaction-report', { auth }).then(response => response.json());
  assert.equal(full.data.transactions.find(row => row.id === 'missing').amount, null);
  assert.ok(full.data.byStation.some(row => row.stationId === null && row.count === 1));
  const zero = await request('/admin/transaction-report?maxAmount=0', { auth }).then(response => response.json());
  assert.deepEqual(zero.data.transactions.map(item => item.id), ['r0']);
  const min = await request('/admin/transaction-report?minAmount=200', { auth }).then(response => response.json());
  assert.equal(min.data.transactions.some(item => item.id === 'r200'), true);
  assert.equal(min.data.transactions.some(item => item.id === 'r100'), false);
  for (const query of ['minAmount=-1', 'minAmount=2&maxAmount=1', 'maxAmount=1.5', 'maxAmount=', 'minAmount=1&minAmount=2', 'maxAmount=9007199254740992']) {
    assert.equal((await request('/admin/transaction-report?' + query, { auth })).status, 400, query);
  }
});

test('login validates missing input and explains an absent stored hash', async () => {
  for (const body of [{}, { email: 'user@example.invalid' }, { password: 'x' }, { email: 'x', password: 1 }]) {
    const response = await request('/auth/login', { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /email và mật khẩu/);
  }
  const response = await request('/auth/login', {
    method: 'POST', body: { email: 'other@example.invalid', password: 'not-set' },
  });
  assert.equal(response.status, 401);
  assert.match((await response.json()).message, /chưa có mật khẩu hợp lệ/);
});

test('device HTTP heartbeat requires its own credentials and v2 rejects legacy bypasses', async () => {
  const path = '/device/chargers/managed/heartbeat';
  const body = { relayClosed: false, voltage: 220 };
  assert.equal((await request(path, { method: 'POST', body, auth: token('admin') })).status, 401);
  const allowed = await request(path, { method: 'POST', body, auth: 'test-hardware' });
  assert.equal(allowed.status, 200);
  assert.deepEqual((await allowed.json()).data, { sessionId: null, stopRequested: false });
  assert.equal(writes.at(-1).name, 'Chargers');
  assert.equal(writes.at(-1).values.voltage, 220);
  for (const [legacyPath, legacyBody] of [
    ['/station/rfid-scan', { rfidUid: 'CARD1', stationId: 'managed' }],
    ['/station/start', { stationId: 'managed' }],
    ['/station/stop', { stationId: 'managed', totalSeconds: 1 }],
    ['/stop', { station_id: 'managed', user_id: 'u1', cost: 1 }],
  ]) {
    assert.equal((await request(legacyPath, { method: 'POST', body: legacyBody })).status, 409);
  }
  assert.equal((await request('/admin/sessions/s1/remote-stop', { method: 'POST', auth: token('u1') })).status, 403);
  assert.equal((await request('/admin/sessions/s1/overload-test', { method: 'POST' })).status, 401);
  assert.equal((await request('/admin/sessions/s1/overload-test', { method: 'POST', auth: token('u1') })).status, 403);
  assert.equal((await request('/admin/sessions/s1/void-receivable', { method: 'POST', auth: token('u1'), body: { reason: 'demo', expectedDueVnd: 1 } })).status, 403);
  assert.equal((await request('/admin/sessions/s1/void-receivable', { method: 'POST', auth: token('admin'), body: { reason: 'demo', expectedDueVnd: 1 } })).status, 404);
});

test('energy and charger administration routes enforce roles and validate filters', async () => {
  assert.equal((await request('/admin/energy-report')).status, 401);
  assert.equal((await request('/admin/energy-report', { auth: token('u1') })).status, 403);
  const auth = token('admin');
  assert.equal((await request('/admin/energy-report?days=8', { auth })).status, 400);
  assert.equal((await request('/admin/energy-report?chargerId=CH1', { auth })).status, 400);
  assert.equal((await request('/admin/stations/ST1/chargers', { auth: token('u1'), method: 'POST', body: { code: 'X' } })).status, 403);
  assert.equal((await request('/admin/stations/ST1/chargers', { auth, method: 'POST', body: { code: ' ' } })).status, 400);
});

test('admin registers multiple chargers under one station and rejects duplicate codes', async () => {
  const auth = token('admin');
  const add = code => request('/admin/stations/ST1/chargers', { auth, method: 'POST', body: { code } });
  const first = await add('CAB-01');
  const second = await add('CAB-02');
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal((await add('cab-01')).status, 409);
  const listing = await request('/chargers?stationId=ST1').then(response => response.json());
  assert.equal(listing.totalCount, 2);
  assert.ok(listing.data.every(charger => charger.stationId === 'ST1' && charger.status === 'unknown'));
});

test('cloud mode blocks legacy device and wallet writes while keeping reads and device authentication', async () => {
  const previous = process.env.FIRESTORE_MODE;
  process.env.FIRESTORE_MODE = 'cloud';
  try {
    const beforeWrites = writes.length;
    const routes = ['/stop', '/station/start', '/station/stop', '/station/rfid-scan', '/station/bind',
      '/payment/webhook', '/payment/rfid/verify'];
    for (const path of routes) {
      assert.equal((await request(path, { method: 'POST', body: {} })).status, 503, path);
    }
    assert.equal((await request('/stations')).status, 200);
    const profile = await request('/me', { auth: token('u1') }).then(response => response.json());
    assert.equal(profile.data.topUpEnabled, false);
    assert.equal((await request('/payment/create-topup-url', { auth: token('u1'), method: 'POST', body: { amount: 10000 } })).status, 503);
    const heartbeat = await request('/device/chargers/managed/heartbeat', {
      method: 'POST', body: { relayClosed: false },
    });
    assert.equal(heartbeat.status, 401);
    assert.equal(writes.length, beforeWrites);
  } finally {
    if (previous === undefined) delete process.env.FIRESTORE_MODE;
    else process.env.FIRESTORE_MODE = previous;
  }
});

test('admin provisions and rotates device keys without listing secrets or replacing an active key', async () => {
  const auth = token('admin');
  const path = '/admin/stations/managed/chargers';
  const body = { code: 'CAB-PROVISION', provision: true };
  assert.equal((await request(path, { auth: token('u1'), method: 'POST', body })).status, 403);
  const created = await request(path, { auth, method: 'POST', body });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { data: { id, deviceKey } } = await created.json();
  assert.match(deviceKey, /^[a-f0-9]{64}$/);
  const charger = records.Chargers[id];
  assert.equal(charger.deviceManaged, true);
  assert.equal(charger.deviceKeyHash, createHash('sha256').update(deviceKey).digest('hex'));
  assert.equal(charger.deviceKey, undefined);
  const listing = await request('/chargers?stationId=managed').then(response => response.json());
  const publicCharger = listing.data.find(item => item.id === id);
  assert.equal(publicCharger.lastSeenAt, null);
  assert.equal(publicCharger.deviceKey, undefined);
  assert.equal(publicCharger.deviceKeyHash, undefined);

  const rotate = () => request('/admin/chargers/' + id + '/device-key', { auth, method: 'POST', body: {} });
  charger.activeSessionId = 'active';
  assert.equal((await rotate()).status, 409);
  delete charger.activeSessionId;
  const rotated = await rotate();
  assert.equal(rotated.status, 200);
  const { data: { deviceKey: nextKey } } = await rotated.json();
  assert.notEqual(nextKey, deviceKey);
  assert.equal(writes.at(-1).values.deviceKeyHash, createHash('sha256').update(nextKey).digest('hex'));
  assert.equal(writes.at(-1).values.lastSeenAt, null);
});

test('admin enables v2 at a legacy station only on explicit confirmation', async () => {
  const auth = token('admin');
  const body = { code: 'CAB-LEGACY-MIGRATION', provision: true };
  const create = body => request('/admin/stations/ST1/chargers', { auth, method: 'POST', body });
  assert.equal((await create(body)).status, 409);
  assert.equal((await create({ ...body, enableStation: true })).status, 201);
  assert.equal(writes.at(-1).values.deviceProtocol, 'v2');
});

test('admin links an RFID UID by email and rejects existing UIDs', async () => {
  const auth = token('admin');
  const link = (rfidUid, email = 'other@example.invalid', credentials = auth) =>
    request('/admin/rfid', { auth: credentials, method: 'POST', body: { email, rfidUid } });
  assert.equal((await link('c39e0a38', 'other@example.invalid', token('u1'))).status, 403);
  assert.equal((await link('c39e0a38', 'missing@example.invalid')).status, 404);
  const created = await link(' c39e0a38 ');
  assert.equal(created.status, 200);
  assert.equal(writes.at(-1).values.user_id, 'u2');
  assert.equal(writes.at(-1).values.rfid_uid, 'C39E0A38');
  assert.equal(writes.at(-1).values.locked, false);
  records.Rfids.linked = writes.at(-1).values;
  assert.equal((await link('c39e0a38')).status, 409);
});


test('Firestore quota errors surface as retryable service outages on public and admin station routes', async () => {
  const auth = token('admin');
  exhaustStations = true;
  try {
    for (const path of ['/stations', '/admin/stations']) {
      const response = await request(path, { auth });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('retry-after'), '60');
      assert.equal((await response.json()).code, 'FIRESTORE_RESOURCE_EXHAUSTED');
    }
  } finally {
    exhaustStations = false;
  }
});

test('registration and profile changes preserve real names without allowing role changes', async () => {
  const registered = await request('/auth/register', { method: 'POST', body: {
    email: 'new-profile@example.invalid', password: 'test-password-2026', full_name: '  Nguyễn Văn An  ',
  } });
  assert.equal(registered.status, 201);
  assert.equal((await registered.json()).user.full_name, 'Nguyễn Văn An');
  assert.equal((await request('/me', { method: 'PATCH', body: { full_name: 'Tên mới' } })).status, 401);
  const updated = await request('/me', { auth: token('u1'), method: 'PATCH', body: {
    full_name: '  Trần Thị Hương  ', role: 'admin', wallet_balance: 99999999,
  } });
  assert.equal(updated.status, 200);
  assert.deepEqual(writes.at(-1).values, { full_name: 'Trần Thị Hương' });
});

test('MoMo IPN verifies signatures and credits a valid top-up only once', async () => {
  const { createHmac } = require('node:crypto');
  const settings = {
    EV_MOMO_MODE: 'test', EV_MOMO_PARTNER_CODE: 'merchant', EV_MOMO_ACCESS_KEY: 'access',
    EV_MOMO_SECRET_KEY: 'secret', EV_MOMO_IPN_URL: 'https://backend.example.test/ipn',
    EV_MOMO_REDIRECT_URL: 'https://app.example.test/',
  };
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const orderId = 'EVMC' + 'a'.repeat(24);
  const code = 'NAP' + 'B'.repeat(16);
  records.MomoOrders = { [orderId]: { code, amount: 15000, modeHost: 'test-payment.momo.vn', partnerCode: 'merchant' } };
  records.Transactions[code] = { transaction_type: 'topup', transfer_content: code, user_id: 'u2', amount: 15000, status: 'pending' };
  try {
    const body = { amount: 15000, extraData: '', message: 'Success', orderId, orderInfo: 'Nap vi EV',
      orderType: 'momo_wallet', partnerCode: 'merchant', payType: 'qr', requestId: orderId,
      responseTime: 1700000000000, resultCode: 0, transId: 123456 };
    const data = ['accessKey=access', ...Object.entries(body).map(([key, value]) => `${key}=${value}`)].join('&');
    const signature = createHmac('sha256', 'secret').update(data).digest('hex');
    const post = payload => request('/payment/momo/ipn', { method: 'POST', body: payload });
    assert.equal((await post({ ...body, amount: 20000, signature })).status, 401);
    const firstWrite = writes.length;
    assert.equal((await post({ ...body, signature })).status, 204);
    assert.equal((await post({ ...body, signature })).status, 204);
    const credits = writes.slice(firstWrite).filter(item => item.name === 'Users');
    assert.deepEqual(credits.map(item => item.values.wallet_balance), [35000]);
  } finally {
    delete records.Transactions[code];
    delete records.MomoOrders;
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('SePay only settles an MB invoice for the configured receiving account and exact amount', async () => {
  const settings = {
    EV_QR_BANK: '970422', EV_QR_ACCOUNT: '1234567890', EV_QR_WEBHOOK_TOKEN: 'legacy-token-for-tests-only-12345',
    EV_SEPAY_WEBHOOK_API_KEY: 'sepay-key-for-tests',
  };
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const sessionId = 'BankTest';
  const paymentCode = 'EV' + sessionId;
  records.ChargingSessions[sessionId] = { paymentCode, paymentStatus: 'pending', amountDue: 10376 };
  records.Transactions['device-' + sessionId] = { settled_amount: 0 };
  const body = { id: 12345, gateway: 'MBBank', accountNumber: '1234567890',
    transferType: 'in', transferAmount: 10376, content: 'Thanh toan ' + paymentCode };
  const post = (payload, key = settings.EV_SEPAY_WEBHOOK_API_KEY) => fetch(baseUrl + '/payment/sepay/webhook', {
    method: 'POST', headers: { Authorization: 'Apikey ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  try {
    const writeIndex = writes.length;
    assert.equal((await post(body, 'wrong')).status, 401);
    assert.equal((await post({ ...body, accountNumber: '9999999999' })).status, 200);
    assert.equal((await post({ ...body, transferAmount: 1 })).status, 409);
    assert.equal(writes.length, writeIndex);
    assert.equal((await post(body)).status, 200);
    assert.equal((await post(body)).status, 200);
    const payments = writes.slice(writeIndex).filter(item => item.name === 'Transactions');
    assert.deepEqual(payments.map(item => item.values.settled_amount), [10376]);
  } finally {
    delete records.ChargingSessions[sessionId];
    delete records.Transactions['device-' + sessionId];
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('admin can create a station from an address without entering coordinates', async () => {
  const fetchApi = globalThis.fetch;
  const address = '12 Nguyễn Văn Bảo, Gò Vấp, TP. Hồ Chí Minh';
  const geocoder = mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).startsWith(baseUrl)) return fetchApi(url, options);
    assert.equal(url.searchParams.get('q'), address);
    return Promise.resolve(Response.json([{ lat: '10.8271', lon: '106.6851' }]));
  });
  try {
    const created = await request('/admin/stations', { method: 'POST', auth: token('admin'), body: { name: 'Trạm thử địa chỉ', location: address } });
    assert.equal(created.status, 201);
    assert.equal(writes.at(-1).values.latitude, 10.8271);
    assert.equal(writes.at(-1).values.longitude, 106.6851);
  } finally {
    geocoder.mock.restore();
  }
});

test('cloud issuance requires a counter account and a USB scan', async () => {
  const previous = process.env.FIRESTORE_MODE;
  process.env.FIRESTORE_MODE = 'cloud';
  records.Users.counterUsb = { email: 'usb@example.invalid', role: 'counter' };
  const body = { email: 'other@example.invalid', rfidUid: 'AABB2244', reader: 'usb' };
  try {
    assert.equal((await request('/admin/rfid', { method: 'POST', auth: token('u1'), body })).status, 403);
    assert.equal((await request('/admin/rfid', { method: 'POST', auth: token('admin'), body })).status, 403);
    assert.equal((await request('/admin/rfid', { method: 'POST', auth: token('counterUsb'), body })).status, 200);
    assert.equal(writes.at(-1).values.rfid_uid, 'AABB2244');
    assert.equal(writes.at(-1).values.linked_by, 'counterUsb');
    assert.equal(writes.at(-1).values.user_id, 'u2');
  } finally {
    delete records.Users.counterUsb;
    if (previous === undefined) delete process.env.FIRESTORE_MODE;
    else process.env.FIRESTORE_MODE = previous;
  }
});

test('authenticated driving route validates coordinates and converts the provider geometry', async () => {
  const originalFetch = globalThis.fetch;
  const start = { longitude: 106.69, latitude: 10.777 };
  const end = { longitude: 106.70, latitude: 10.775 };
  let providerCalls = 0;
  const provider = mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).startsWith(baseUrl)) return originalFetch(url, options);
    providerCalls++;
    assert.match(String(url), /106\.69,10\.777;106\.7,10\.775/);
    return Promise.resolve(Response.json({ code: 'Ok', routes: [{
      distance: 1650, duration: 240, geometry: { coordinates: [[106.69, 10.777], [106.70, 10.775]] },
    }] }));
  });
  try {
    const send = (auth, origin = start) => request('/me/driving-route', {
      method: 'POST', auth, body: { origin, destination: end },
    });
    assert.equal((await send(undefined)).status, 401);
    assert.equal((await send(token('u1'), { ...start, latitude: 91 })).status, 400);
    const response = await send(token('u1'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await response.json()).data, { coordinates: [start, end], distanceM: 1650, durationSec: 240 });
    assert.equal(providerCalls, 1);
  } finally {
    provider.mock.restore();
  }
});

test('installer submits, admin decides, and only the requester claims the approved trụ', async () => {
  const previous = process.env.EV_INSTALL_DEVICE_API_URL;
  process.env.EV_INSTALL_DEVICE_API_URL = 'https://devices.example.test/api';
  const admin = token('admin');
  const installer = token('u1');
  const other = token('u2');
  const base = '/admin/stations/managed/charger-requests/';
  const submit = code => request('/me/charger-requests', {
    method: 'POST', auth: installer, body: { stationId: 'managed', code },
  });
  const claim = (id, auth = installer) => request('/me/charger-requests/' + id + '/claim', { method: 'POST', auth });
  const decide = (id, decision, auth = admin) => request(base + id + '/decision', { method: 'POST', auth, body: { decision } });
  try {
    const proposed = await submit('PHONE-TEST');
    assert.equal(proposed.status, 201);
    const { data: { id } } = await proposed.json();
    assert.equal((await submit('phone-test')).status, 409);
    assert.equal((await claim(id)).status, 409);
    assert.equal((await decide(id, 'approved', installer)).status, 403);
    const isolated = await request('/me/charger-requests', { auth: other }).then(response => response.json());
    assert.equal(isolated.data.some(item => item.id === id), false);

    assert.equal((await decide(id, 'approved')).status, 200);
    Object.assign(records.ChargerInstallationRequests[id], writes.at(-1).values);
    const { chargerId } = records.ChargerInstallationRequests[id];
    assert.equal(records.Chargers[chargerId].deviceKeyHash, undefined);
    assert.equal((await claim(id, other)).status, 404);
    const approved = await claim(id);
    assert.equal(approved.status, 200);
    assert.equal(approved.headers.get('cache-control'), 'no-store');
    const { data } = await approved.json();
    const setup = new URL(data.setupUrl);
    assert.equal(setup.hostname, '192.168.4.1');
    const pairing = new URLSearchParams(setup.hash.slice(1)).get('pair');
    assert.match(pairing, new RegExp('^' + chargerId + ':[a-f0-9]{48}\\|https://devices\\.example\\.test/api$'));
    assert.equal(writes.at(-1).values.enrollment.hash.length, 64);

    const denied = await submit('PHONE-REJECT');
    const { data: { id: rejectedId } } = await denied.json();
    assert.equal((await decide(rejectedId, 'rejected')).status, 200);
    Object.assign(records.ChargerInstallationRequests[rejectedId], writes.at(-1).values);
    assert.equal((await claim(rejectedId)).status, 409);
    assert.equal(records.ChargerInstallationRequests[rejectedId].chargerId, undefined);
  } finally {
    delete records.ChargerInstallationRequests;
    for (const [id, charger] of Object.entries(records.Chargers)) {
      if (charger.installationRequestId) delete records.Chargers[id];
    }
    if (previous === undefined) delete process.env.EV_INSTALL_DEVICE_API_URL;
    else process.env.EV_INSTALL_DEVICE_API_URL = previous;
  }
});

test('public health responds and Admin pairing uses the configured HTTPS device API', async () => {
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { success: true });
  const previous = process.env.EV_INSTALL_DEVICE_API_URL;
  process.env.EV_INSTALL_DEVICE_API_URL = 'https://devices.example.test/api';
  try {
    const response = await request('/admin/stations/managed/chargers', {
      method: 'POST', auth: token('admin'), body: { code: 'TLS-TEST', provision: 'pairing' },
    });
    assert.equal(response.status, 201);
    const { data } = await response.json();
    assert.equal(data.apiUrl, 'https://devices.example.test/api');
    assert.match(data.pairingCode, /:[a-f0-9]{48}$/);
    delete records.Chargers[data.id];
  } finally {
    if (previous === undefined) delete process.env.EV_INSTALL_DEVICE_API_URL;
    else process.env.EV_INSTALL_DEVICE_API_URL = previous;
  }
});

test('paginated revenue keeps category totals across pages', async () => {
  const auth = token('admin');
  const added = Array.from({ length: 11 }, (_, index) => 'pagination-' + index);
  for (const id of added) records.Transactions[id] = {
    transaction_type: 'charging', settlement_status: 'confirmed', cost: 100, settled_amount: 100,
    date: '2026-12-15T10:00:00.000Z', station_id: 'managed',
  };
  try {
    const first = await request('/admin/transaction-report?fromDate=2026-12-15&category=chargingConfirmed&page=1', { auth })
      .then(response => response.json());
    const second = await request('/admin/transaction-report?fromDate=2026-12-15&category=chargingConfirmed&page=2', { auth })
      .then(response => response.json());
    assert.equal(first.data.transactions.length, 8);
    assert.equal(first.data.pagination.total, 11);
    assert.equal(second.data.transactions.length, 3);
    assert.deepEqual(first.data.categories, second.data.categories);
    assert.equal(second.data.categories.chargingConfirmed.amount, 1100);
  } finally {
    for (const id of added) delete records.Transactions[id];
  }
});

test('only Admin can rename or retire a charger and an open session blocks retirement', async () => {
  const id = 'retire-test-tru';
  records.Chargers[id] = { code: 'test', stationId: 'managed', status: 'reserved', activeSessionId: 'open-session' };
  const path = '/admin/chargers/' + id;
  const auth = token('admin');
  try {
    assert.equal((await request(path, { auth: token('u1'), method: 'DELETE' })).status, 403);
    assert.equal((await request(path, { auth, method: 'DELETE' })).status, 409);
    assert.equal((await request(path, { auth, method: 'PATCH', body: { code: 'TRU Moi' } })).status, 200);
    assert.equal(writes.at(-1).values.code, 'TRU Moi');
    Object.assign(records.Chargers[id], { activeSessionId: null, status: 'unknown' });
    assert.equal((await request(path, { auth, method: 'DELETE' })).status, 200);
    assert.equal(records.Chargers[id], undefined);
    assert.equal(writes.at(-1).name, 'RetiredChargers');
    assert.equal(writes.at(-1).values.stationId, 'managed');
    records.RetiredChargers = { [id]: writes.at(-1).values };
    const release = await request('/device/chargers/' + id + '/heartbeat', {
      method: 'POST', auth: 'previous-device-key', body: { relayClosed: false },
    });
    assert.equal(release.status, 410);
    assert.equal((await release.json()).code, 'CHARGER_RELEASED');
    const { data } = await request('/chargers?stationId=managed').then(response => response.json());
    assert.equal(data.some(charger => charger.id === id), false);
    assert.equal((await request(path + '/device-key', { auth, method: 'POST' })).status, 404);
  } finally {
    delete records.Chargers[id];
    delete records.RetiredChargers;
  }
});

test('counter can issue and lock USB cards and loses access when revoked', async () => {
  records.Users.staff = { email: 'staff@example.invalid', role: 'user' };
  const admin = token('admin');
  const staff = token('staff');
  const changeRole = (auth, enabled, email = 'staff@example.invalid') =>
    request('/admin/rfid-operators', { method: 'PATCH', auth, body: { email, enabled } });
  try {
    assert.equal((await changeRole(staff, true)).status, 403);
    assert.equal((await changeRole(admin, true, 'admin@example.invalid')).status, 409);
    assert.equal((await changeRole(admin, true)).status, 200);
    assert.equal(writes.at(-1).values.role, 'counter');
    // This fixture records updates without applying them to the in-memory user.
    records.Users.staff.role = writes.at(-1).values.role;
    assert.equal((await request('/me', { auth: staff }).then(res => res.json())).data.role, 'counter');
    assert.equal((await request('/admin/rfid', { auth: staff })).status, 200);
    assert.equal((await request('/admin/rfid', { method: 'POST', auth: staff,
      body: { reader: 'usb', rfidUid: '112233AA', email: 'user@example.invalid' } })).status, 200);
    assert.equal(writes.at(-1).values.linked_by, 'staff');
    assert.equal((await request('/admin/rfid/r1', { method: 'PATCH', auth: staff, body: { locked: true } })).status, 200);
    assert.equal(writes.at(-1).values.lockUpdatedBy, 'staff');
    for (const endpoint of ['/admin/transaction-report', '/admin/stations', '/admin/rfid/capture/managed']) {
      assert.equal((await request(endpoint, { auth: staff })).status, 403);
    }
    assert.equal((await changeRole(staff, false)).status, 403);
    assert.equal((await changeRole(admin, false)).status, 200);
    records.Users.staff.role = writes.at(-1).values.role;
    assert.equal((await request('/admin/rfid', { auth: staff })).status, 403);
  } finally {
    delete records.Users.staff;
  }
});

test('TFT code binds an approved request to the device and allows response-loss retry', async () => {
  const { createHash } = require('node:crypto');
  const key = 'ab'.repeat(32);
  const digest = createHash('sha256').update(key).digest('hex');
  const deviceCode = digest.slice(0, 12).toUpperCase();
  const submit = auth => request('/me/charger-requests', {
    method: 'POST', auth, body: { stationId: 'managed', code: 'TFT-TEST', deviceCode },
  });
  const poll = (auth = key) => request('/device/commissioning/status', { method: 'POST', auth, body: {} });
  const id = 'device-' + deviceCode;
  let chargerId;
  try {
    assert.equal((await poll(deviceCode)).status, 401);
    assert.equal((await (await poll()).json()).data.status, 'unregistered');
    assert.equal((await submit(token('u1'))).status, 201);
    assert.equal((await submit(token('u2'))).status, 409);
    assert.equal((await (await poll()).json()).data.status, 'pending');
    assert.equal((await request('/admin/stations/managed/charger-requests/' + id + '/decision', {
      method: 'POST', auth: token('admin'), body: { decision: 'approved' },
    })).status, 200);
    Object.assign(records.ChargerInstallationRequests[id], writes.at(-1).values);
    chargerId = records.ChargerInstallationRequests[id].chargerId;
    assert.equal((await request('/me/charger-requests/' + id + '/claim', { method: 'POST', auth: token('u1') })).status, 409);
    assert.deepEqual((await (await poll('cd'.repeat(32))).json()).data, { status: 'unregistered' });
    assert.deepEqual((await (await poll()).json()).data, { status: 'activated', chargerId });
    assert.equal(writes.at(-2).values.deviceKeyHash, digest);
    Object.assign(records.Chargers[chargerId], writes.at(-2).values);
    Object.assign(records.ChargerInstallationRequests[id], writes.at(-1).values);
    const before = writes.length;
    assert.deepEqual((await (await poll()).json()).data, { status: 'activated', chargerId });
    assert.equal(writes.length, before);
  } finally {
    if (records.ChargerInstallationRequests) delete records.ChargerInstallationRequests[id];
    if (chargerId) delete records.Chargers[chargerId];
  }
});
