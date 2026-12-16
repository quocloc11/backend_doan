const { billingEnergy } = require('./billingEnergy');
const timestamp = require('./timestamp');

function sessionReceipt(id, session) {
  if (!Number.isSafeInteger(session.cost) || session.cost < 0) return null;
  const { energyKwh, elapsedSec, pricePerKwh } = session;
  const averagePowerW = Number.isFinite(energyKwh) && energyKwh >= 0 && Number.isFinite(elapsedSec) && elapsedSec > 0
    ? energyKwh * 3600000 / elapsedSec : null;
  const billedEnergyKwh = billingEnergy(session);
  const measuredAmount = Number.isFinite(energyKwh) && energyKwh >= 0 &&
    Number.isFinite(pricePerKwh) && pricePerKwh > 0 ? billedEnergyKwh * pricePerKwh : null;
  return {
    sessionId: id,
    totalVnd: session.cost,
    ...(session.measuredCost != null ? { measuredCost: session.measuredCost } : {}),
    ...(session.walletLimitVnd != null ? { walletLimitVnd: session.walletLimitVnd } : {}),
    collectedVnd: session.chargedAmount ?? 0,
    dueVnd: session.amountDue ?? 0,
    paymentStatus: session.paymentStatus ?? null,
    pricePerKwh: pricePerKwh ?? null,
    energyChargeBeforeRoundingVnd: Number.isFinite(measuredAmount) ? measuredAmount : null,
    elapsedSec: session.elapsedSec ?? null,
    energyKwh: energyKwh ?? null,
    ...(session.billingScale ? { billingScale: session.billingScale, billedEnergyKwh } : {}),
    averagePowerW: Number.isFinite(averagePowerW) ? averagePowerW : null,
    paymentCode: session.amountDue > 0 ? session.paymentCode ?? null : null,
    endedAt: timestamp(session.endedAt),
    paidAt: timestamp(session.paidAt),
    ...(session.paymentStatus === 'voided' ? {
      voidedVnd: session.voidedAmount, voidedAt: timestamp(session.voidedAt),
    } : {}),
  };
}

module.exports = { sessionReceipt };
