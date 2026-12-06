const timestamp = require('./timestamp');

function sessionReceipt(id, session) {
  if (!Number.isSafeInteger(session.cost) || session.cost < 0) return null;
  return {
    sessionId: id,
    totalVnd: session.cost,
    collectedVnd: session.chargedAmount ?? 0,
    dueVnd: session.amountDue ?? 0,
    paymentStatus: session.paymentStatus ?? null,
    pricePerKwh: session.pricePerKwh ?? null,
    elapsedSec: session.elapsedSec ?? null,
    energyKwh: session.energyKwh ?? null,
    paymentCode: session.amountDue > 0 ? session.paymentCode ?? null : null,
    endedAt: timestamp(session.endedAt),
    paidAt: timestamp(session.paidAt),
  };
}

module.exports = { sessionReceipt };
