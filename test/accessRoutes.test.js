const assert = require('node:assert/strict');
const { after, before, mock, test } = require('node:test');
const express = require('express');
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
    t2: { user_id: 'u2', station_id: 'ST1', cost: 5000, date: updatedAt },
  },
  Stations: { ST1: { name: 'Station 1', status: 'Active', total_slots: 2 } },
  ChargingSessions: {
    s1: { userId: 'u1', stationId: 'ST1', chargerId: 'CH1', status: 'charging', updatedAt: { toDate: () => new Date(updatedAt) } },
    s2: { userId: 'u2', stationId: 'ST1', chargerId: 'CH2', status: 'completed' },
  },
};
const writes = [];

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
    };
  }
  return {
    get: async () => snapshot(documents),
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

let server;
let baseUrl;
const previousSecret = process.env.JWT_SECRET;

before(async () => {
  process.env.JWT_SECRET = secret;
  const firebasePath = require.resolve('../src/config/firebase');
  require.cache[firebasePath] = { id: firebasePath, loaded: true, exports: { db: { collection } } };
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
  assert.equal(writes.at(-2).values.status, 'completed');
  assert.equal(writes.at(-1).values.wallet_balance, 9000);
  const webhook = await request('/payment/webhook', {
    method: 'POST', body: { content: 'NAP TEST01', transferAmount: 20000 },
  });
  assert.equal(webhook.status, 200);
  assert.equal(writes.at(-2).values.status, 'success');
  assert.equal(writes.at(-1).name, 'Users');
});
