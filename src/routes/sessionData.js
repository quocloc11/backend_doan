const timestamp = require('../models/timestamp');

function validId(value) {
  return typeof value === 'string' && value.trim() === value && value.length > 0 &&
    Buffer.byteLength(value) <= 1500 && !value.includes('/') && value !== '.' && value !== '..' &&
    !(value.startsWith('__') && value.endsWith('__'));
}

function sessionView(doc) {
  const { stationId, chargerId, status, startedAt, endedAt, updatedAt } = doc.data();
  return {
    id: doc.id, stationId, chargerId, status, startedAt: timestamp(startedAt),
    endedAt: timestamp(endedAt), updatedAt: timestamp(updatedAt),
  };
}

module.exports = { validId, sessionView };
