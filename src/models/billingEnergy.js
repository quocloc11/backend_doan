function billingScaleForStation(stationId) {
  return process.env.EV_SCALED_BILLING_STATION_ID && stationId === process.env.EV_SCALED_BILLING_STATION_ID
    ? 437500 : 1;
}

function billingEnergy(session, measuredKwh = session.energyKwh) {
  return Number.isFinite(measuredKwh) ? measuredKwh * (session.billingScale ?? 1) : null;
}

module.exports = { billingScaleForStation, billingEnergy };
