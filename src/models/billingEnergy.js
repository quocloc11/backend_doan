function validBillingScale(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 2500000;
}

function billingScaleForStation(stationId, configuredScale) {
  if (validBillingScale(configuredScale)) return configuredScale;
  return process.env.EV_SCALED_BILLING_STATION_ID && stationId === process.env.EV_SCALED_BILLING_STATION_ID
    ? 437500 : 1;
}

function billingEnergy(session, measuredKwh = session.energyKwh) {
  return Number.isFinite(measuredKwh) ? measuredKwh * (session.billingScale ?? 1) : null;
}

module.exports = { billingScaleForStation, billingEnergy, validBillingScale };
