const { billingEnergy } = require('../models/billingEnergy');
const { sessionReceipt } = require('../models/sessionReceipt');
const { paymentView } = require('../services/sessionInvoices');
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
      ...(data.billingScale ? { billingScale: data.billingScale, billedEnergyKwh: billingEnergy(data) } : {}),
      energyKwh: data.energyKwh ?? null, elapsedSec: data.elapsedSec ?? null,
      ...(Number.isFinite(data.simulatedVoltage) ? { simulatedVoltage: data.simulatedVoltage } : {}),
      voltage: data.voltage ?? null, current: data.current ?? null,
      powerW: data.powerW ?? null, pricePerKwh: data.pricePerKwh ?? null,
      ...(data.walletLimitVnd != null ? { walletLimitVnd: data.walletLimitVnd } : {}),
      cost: data.cost ?? null, chargedAmount: data.chargedAmount ?? null,
      amountDue: data.amountDue ?? null, paymentStatus: data.paymentStatus ?? null, payment: process.env.FIRESTORE_MODE === 'cloud' ? null : paymentView(data), receipt: sessionReceipt(doc.id, data),
      ...(data.overloadTestRequested === true ? { overloadTestRequested: true } : {}),
      stopRequestedAt: timestamp(data.stopRequestedAt) } : {}),
    endedAt: timestamp(endedAt), updatedAt: timestamp(updatedAt),
  };
}

module.exports = { validId, sessionView };
