const { test } = require('node:test');
const assert = require('node:assert/strict');
const { amountRange, dateRange, transactionReport } = require('../src/models/transactionReport');

test('revenue combines amount boundaries and inclusive Vietnamese calendar days', () => {
  const docs = [
    ['prior', '2026-12-04T16:59:59Z', 20000],
    ['first', '2026-12-04T17:00:00Z', 10000],
    ['last', '2026-12-05T16:59:59Z', 20000],
    ['next', '2026-12-05T17:00:00Z', 20000],
    ['low', '2026-12-05T12:00:00Z', 9999],
  ].map(([id, date, amount]) => ({
    id, data: () => ({ transaction_type: 'charging', settlement_status: 'confirmed', cost: amount, settled_amount: amount, date }),
  }));
  const report = transactionReport(docs, amountRange({ minAmount: '10000', maxAmount: '20000' }),
    dateRange({ fromDate: '2026-12-05', toDate: '2026-12-05' }));
  assert.deepEqual(report.transactions.map(row => row.id), ['last', 'first']);
  assert.deepEqual(report.categories.chargingConfirmed, { count: 2, amount: 30000 });
  assert.equal(dateRange({ fromDate: '2026-02-30' }), null);
  assert.equal(dateRange({ fromDate: '2026-12-05', toDate: '2026-12-04' }), null);
});

test('wallet and QR takings from one session stay in their own collection dates', () => {
  const documents = [{ id: 'mixed', data: () => ({
    transaction_type: 'charging', settlement_status: 'confirmed', cost: 30000,
    settled_amount: 30000, payment_confirmed_at: '2026-12-06T04:00:00Z',
    collections: { wallet: { amount: 10000, date: '2026-12-05T10:00:00Z' },
      qr: { amount: 20000, date: '2026-12-06T04:00:00Z' } },
  }) }];
  const range = amountRange({});
  const on = day => transactionReport(documents, range, dateRange({ fromDate: day, toDate: day }));
  assert.equal(on('2026-12-05').categories.chargingConfirmed.amount, 10000);
  assert.equal(on('2026-12-06').categories.chargingConfirmed.amount, 20000);
  assert.equal(on('2026-12-07').transactions.length, 0);
  assert.equal(transactionReport(documents, range).categories.chargingConfirmed.amount, 30000);
});
