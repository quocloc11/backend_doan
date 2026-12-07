const timestamp = require('./timestamp');
const HEARTBEAT_TIMEOUT_MS = 30_000;

function deviceState(charger, now = Date.now()) {
  const lastSeenAt = timestamp(charger.lastSeenAt);
  const offline = lastSeenAt
    ? now - Date.parse(lastSeenAt) > HEARTBEAT_TIMEOUT_MS
    : charger.deviceManaged === true;
  return {
    lastSeenAt, offline,
    relayClosed: !offline && typeof charger.relayClosed === 'boolean' ? charger.relayClosed : null,
    voltage: !offline && Number.isFinite(charger.voltage) ? charger.voltage : null,
    ...(!offline && Number.isFinite(charger.simulatedVoltage) && Number.isFinite(charger.voltage)
      ? { simulatedVoltage: charger.simulatedVoltage } : {}),
    current: !offline && Number.isFinite(charger.current) ? charger.current : null,
    temperature: !offline && Number.isFinite(charger.temperature) ? charger.temperature : null,
    powerW: !offline && Number.isFinite(charger.powerW) ? charger.powerW : null,
    source: lastSeenAt ? 'device' : 'unknown',
  };
}

module.exports = { deviceState };
