const timestamp = require('../models/timestamp');

function validId(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    Buffer.byteLength(value) <= 1500 && !value.includes('/') && value !== '.' && value !== '..' &&
    !(value.startsWith('__') && value.endsWith('__'));
}

function sessionView(doc) {
  const { stationId, chargerId, status, startedAt, endedAt, updatedAt } = doc.data();
  const data = doc.data();
  return {
    id: doc.id, stationId, chargerId, status, startedAt: timestamp(startedAt),
    ...(data.authorizedAt ? { source: 'device', reason: data.reason ?? null,
      energyKwh: data.energyKwh ?? null, stopRequestedAt: timestamp(data.stopRequestedAt) } : {}),
    endedAt: timestamp(endedAt), updatedAt: timestamp(updatedAt),
  };
}

module.exports = { validId, sessionView };
