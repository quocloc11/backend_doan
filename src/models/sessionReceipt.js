const timestamp = require('./timestamp');

function sessionReceipt(id, session) {
  if (!Number.isSafeInteger(session.cost) || session.cost < 0) return null;
  const { energyKwh, elapsedSec } = session;
  const averagePowerW = Number.isFinite(energyKwh) && energyKwh >= 0 && Number.isFinite(elapsedSec) && elapsedSec > 0
    ? energyKwh * 3600000 / elapsedSec : null;
  return {
    sessionId: id,
    totalVnd: session.cost,
    collectedVnd: session.chargedAmount ?? 0,
    dueVnd: session.amountDue ?? 0,
    paymentStatus: session.paymentStatus ?? null,
    pricePerKwh: session.pricePerKwh ?? null,
    elapsedSec: session.elapsedSec ?? null,
    energyKwh: energyKwh ?? null,
    averagePowerW: Number.isFinite(averagePowerW) ? averagePowerW : null,
    paymentCode: session.amountDue > 0 ? session.paymentCode ?? null : null,
    endedAt: timestamp(session.endedAt),
    paidAt: timestamp(session.paidAt),
  };
}

module.exports = { sessionReceipt };
