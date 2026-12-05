const timestamp = require('./timestamp');

const DAY_MS = 86_400_000;
const UTC_OFFSET_MS = 7 * 3_600_000;
const finished = new Set(['completed', 'stopped', 'faulted', 'interrupted']);

function energyWindow(days, now = Date.now()) {
  const localMidnight = Math.floor((now + UTC_OFFSET_MS) / DAY_MS) * DAY_MS;
  const first = localMidnight - (days - 1) * DAY_MS;
  return {
    from: new Date(first - UTC_OFFSET_MS),
    until: new Date(now),
    dates: Array.from({ length: days }, (_, i) => new Date(first + i * DAY_MS).toISOString().slice(0, 10)),
  };
}

function energyReport(documents, window, stationId, chargerId) {
  const days = new Map(window.dates.map(date => [date, { date, kWh: 0, count: 0 }]));
  for (const doc of documents) {
    const session = doc.data();
    if (!finished.has(session.status) || !Number.isFinite(session.energyKwh) || session.energyKwh < 0 ||
        (stationId && session.stationId !== stationId) || (chargerId && session.chargerId !== chargerId)) continue;

    const endedAt = Date.parse(timestamp(session.endedAt));
    if (!Number.isFinite(endedAt) || endedAt < window.from.getTime() || endedAt > window.until.getTime()) continue;
    const date = new Date(endedAt + UTC_OFFSET_MS).toISOString().slice(0, 10);
    const row = days.get(date);
    if (!row) continue;
    row.kWh += session.energyKwh;
    row.count++;
  }
  const series = [...days.values()];
  return {
    series,
    totalKWh: series.reduce((total, day) => total + day.kWh, 0),
    sessionCount: series.reduce((total, day) => total + day.count, 0),
  };
}

module.exports = { energyWindow, energyReport };
