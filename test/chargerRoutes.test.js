const assert = require('node:assert/strict');
const { after, before, mock, test } = require('node:test');
const express = require('express');

const documents = [
  { id: 'CH1', stationId: 'ST1', code: '01', status: 'available', hardwareId: 'internal' },
  { id: 'CH2', stationId: 'ST1', code: '02', status: 'charging' },
  { id: 'CH3', stationId: 'ST2', code: '01', status: 'available' },
  { id: 'CH4', stationId: 'ST2', code: '02' },
];

function snapshot(records) {
  return {
    size: records.length,
    docs: records.map(data => ({ id: data.id, data: () => data })),
  };
}

const db = {
  collection(name) {
    if (name === 'Stations') {
      return { get: async () => snapshot([{ id: 'ST1', status: 'Active', total_slots: 6 }]) };
    }
    assert.equal(name, 'Chargers');
    return {
      get: async () => snapshot(documents),
      where(field, operator, stationId) {
        assert.equal(field, 'stationId');
        assert.equal(operator, '==');
        return { get: async () => snapshot(documents.filter(doc => doc.stationId === stationId)) };
      },
    };
  },
};

let server;
let baseUrl;

before(async () => {
  const firebasePath = require.resolve('../src/config/firebase');
  require.cache[firebasePath] = { id: firebasePath, loaded: true, exports: { db } };

  await new Promise((resolve, reject) => {
    const listen = express.application.listen;
    const listener = mock.method(express.application, 'listen', function () {
      server = listen.call(this, 0, '127.0.0.1', resolve);
      server.once('error', reject);
      return server;
    });
    try {
      require('../src/server');
    } finally {
      listener.mock.restore();
    }
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/chargers`;
});

after(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('legacy station listing still returns the original fields', async () => {
  const response = await fetch(new URL('stations', baseUrl));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    data: [{ id: 'ST1', status: 'Active', total_slots: 6, updatedAt: null }],
  });
});

test('lists every charger by default and only exposes public fields', async () => {
  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.success, true);
  assert.equal(result.totalCount, 4);
  assert.equal(result.filteredCount, 4);
  assert.deepEqual(result.data[0], { id: 'CH1', stationId: 'ST1', code: '01', status: 'available', updatedAt: null });
});

test('station-only filter scopes both counts to the station', async () => {
  const response = await fetch(`${baseUrl}?stationId=ST1`);
  assert.equal(response.status, 200);
  const { data, totalCount, filteredCount } = await response.json();
  assert.deepEqual(data.map(charger => charger.id), ['CH1', 'CH2']);
  assert.equal(totalCount, 2);
  assert.equal(filteredCount, 2);
});

test('status filter retains the station total when both filters are set', async () => {
  const response = await fetch(`${baseUrl}?stationId=ST1&status=available`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    data: [{ id: 'CH1', stationId: 'ST1', code: '01', status: 'available', updatedAt: null }],
    totalCount: 2,
    filteredCount: 1,
  });
});

test('status alone keeps the global total and maps missing status to unknown', async () => {
  const response = await fetch(`${baseUrl}?status=unknown`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.data, [{ id: 'CH4', stationId: 'ST2', code: '02', status: 'unknown', updatedAt: null }]);
  assert.equal(result.totalCount, 4);
  assert.equal(result.filteredCount, 1);
});

test('station with no registered chargers returns zero counts', async () => {
  const response = await fetch(`${baseUrl}?stationId=ST-LEGACY`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, data: [], totalCount: 0, filteredCount: 0 });
});

test('rejects invalid or repeated filters', async () => {
  for (const query of ['status=invalid', 'status=', 'status=charging&status=available', 'stationId=', 'stationId=one&stationId=two', 'stationId=a%2Fb']) {
    const response = await fetch(`${baseUrl}?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).success, false);
  }
});

test('first-time activation is distinct from a stale connection', async () => {
  documents.push(
    { id: 'new-device', stationId: 'SETUP', code: 'New', deviceManaged: true, enrollment: { hash: 'internal' } },
    { id: 'old-device', stationId: 'SETUP', code: 'Old', deviceManaged: true, lastSeenAt: new Date(Date.now() - 60_000) },
  );
  try {
    const { data } = await fetch(baseUrl + '?stationId=SETUP').then(response => response.json());
    assert.deepEqual(data.map(device => device.status), ['pending_setup', 'offline']);
    assert.equal(data[0].enrollmentState, 'issued');
    assert.equal(data[0].enrollment, undefined);
  } finally {
    documents.splice(-2, 2);
  }
});
