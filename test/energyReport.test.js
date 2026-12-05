const assert = require('node:assert/strict');
const { test } = require('node:test');
const { energyWindow, energyReport } = require('../src/models/energyReport');

const now = Date.parse('2026-12-05T04:00:00Z');
const session = (endedAt, energyKwh, extra = {}) => ({ data: () => ({
  stationId: 'S1', chargerId: 'C1', endedAt, energyKwh, status: 'completed', ...extra,
}) });

test('7, 30 and 90 day windows use Vietnam calendar dates', () => {
  for (const days of [7, 30, 90]) {
    const window = energyWindow(days, now);
    assert.equal(window.dates.length, days);
    assert.equal(window.dates.at(-1), '2026-12-05');
    assert.equal(window.until.getTime(), now);
  }
  assert.equal(energyWindow(7, now).from.toISOString(), '2026-11-28T17:00:00.000Z');
});

test('reports recorded finished-session energy by day, station and charger', () => {
  const window = energyWindow(7, now);
  const documents = [
    session('2026-11-28T16:59:59Z', 200),
    session('2026-11-28T17:00:00Z', 1.5),
    session('2026-12-04T17:00:00Z', 2, { status: 'faulted' }),
    session('2026-12-05T04:00:00Z', 3, { chargerId: 'C2' }),
    session('2026-12-05T03:00:00Z', 4, { stationId: 'S2' }),
    session('2026-12-05T03:00:00Z', 70, { status: 'charging' }),
    session('2026-12-05T04:00:01Z', 80),
    session('2026-12-05T03:00:00Z', -4),
  ];
  assert.equal(energyReport(documents, window).totalKWh, 10.5);
  assert.equal(energyReport(documents, window, 'S1').totalKWh, 6.5);
  const result = energyReport(documents, window, 'S1', 'C1');
  assert.equal(result.totalKWh, 3.5);
  assert.equal(result.sessionCount, 2);
  assert.deepEqual(result.series[0], { date: '2026-11-29', kWh: 1.5, count: 1 });
  assert.deepEqual(result.series.at(-1), { date: '2026-12-05', kWh: 2, count: 1 });
  assert.equal(result.series[1].kWh, 0);
});
