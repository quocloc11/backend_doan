const assert = require('node:assert/strict');
const { test } = require('node:test');
const { revenueEntries, writeRevenueEntries, readRevenueReport } = require('../src/models/revenueDaily');
const { amountRange, dateRange, transactionReport } = require('../src/models/transactionReport');

test('daily projection preserves Vietnam payment dates and per-session filters', async () => {
  const payment = {
    transaction_type: 'charging', settlement_status: 'confirmed', status: 'completed',
    cost: 501, settled_amount: 501, station_id: 'station', charger_id: 'charger',
    date: '2026-12-15T16:59:00Z', payment_confirmed_at: '2026-12-15T17:01:00Z',
    collections: {
      wallet: { amount: 200, date: '2026-12-15T16:59:00Z' },
      qr: { amount: 301, date: '2026-12-15T17:01:00Z' },
    },
  };
  const documents = [
    { id: 'split', data: () => payment },
    { id: 'zero', data: () => ({ ...payment, cost: 0, settled_amount: 0, collections: {}, payment_confirmed_at: null }) },
    { id: 'undated', data: () => ({ ...payment, collections: {}, date: null, payment_confirmed_at: null }) },
    { id: 'topup', data: () => ({ transaction_type: 'topup', amount: 900 }) },
  ];
  const dataset = documents.flatMap(doc => [...revenueEntries(doc.id, doc.data()).values()]);
  const indexedReads = [];
  const query = (entries, filters = []) => ({
    where(field, operator, value) {
      assert.equal(field, 'day');
      const filtered = entries.filter(entry => operator === '<' ? entry.day < value
        : operator === '>' ? entry.day > value : entry.day >= value);
      return query(filtered, [...filters, [operator, value]]);
    },
    async get() {
      indexedReads.push(filters);
      return { docs: entries.map(entry => ({ data: () => entry })) };
    },
  });
  const db = { collection(name) { assert.equal(name, 'RevenueDailyEntries'); return query(dataset); } };
  for (const filter of [
    { fromDate: '2026-12-15', toDate: '2026-12-15', minAmount: '100' },
    { toDate: '2026-12-16' },
    { fromDate: '2026-12-16' },
    {},
  ]) {
    const range = amountRange(filter);
    const dates = dateRange(filter);
    const expected = transactionReport(documents, range, dates);
    const actual = await readRevenueReport(db, range, dates);
    assert.deepEqual(actual.transactions, expected.transactions.filter(row => row.category === 'chargingConfirmed'));
    assert.deepEqual(actual.byStation, expected.byStation);
    assert.deepEqual(actual.byCharger, expected.byCharger);
  }
  assert.deepEqual(indexedReads[0], [['>=', '2026-12-15'], ['<', '2026-12-16']]);

  const store = new Map();
  const writeDb = { collection: () => ({ doc: key => key }) };
  const tx = { set: (key, data) => store.set(key, data), delete: key => store.delete(key) };
  const previous = { ...payment, collections: {}, date: '2026-12-14T10:00:00Z', payment_confirmed_at: null };
  writeRevenueEntries(writeDb, tx, 'split', previous);
  writeRevenueEntries(writeDb, tx, 'split', payment, previous);
  writeRevenueEntries(writeDb, tx, 'split', payment);
  assert.deepEqual([...store.values()].map(entry => entry.day).sort(), ['2026-12-15', '2026-12-16']);
});
