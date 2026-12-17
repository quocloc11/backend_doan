const { redeemEnrollment } = require('../services/deviceEnrollment');
const router = require('express').Router();
const { pollDeviceActivation } = require('../services/chargerRequests');
router.post('/commissioning/status', pollDeviceActivation);
const { validId } = require('./sessionData');
const { deviceReceipt, heartbeat, startSession, cancelStartRequest, stopSession, reportIdleFault, faultReasons } = require('../services/deviceSessions');

function validSensors(reading) {
  return ['voltage', 'simulatedVoltage', 'current', 'temperature', 'powerW', 'energyKwh', 'elapsedSec']
    .every(field => reading[field] == null || (typeof reading[field] === 'number' && Number.isFinite(reading[field])));
}

router.use('/chargers/:chargerId', (req, res, next) => {
  if (!validId(req.params.chargerId) || Buffer.byteLength(req.params.chargerId) > 120) return res.sendStatus(400);
  req.deviceToken = /^Bearer (\S+)$/i.exec(req.get('authorization') || '')?.[1];
  return next();
});

router.post('/chargers/:chargerId/enrollment', async (req, res) => {
  const { code, deviceKey } = req.body || {};
  if (typeof code !== 'string' || !/^[a-f0-9]{48}$/.test(code) ||
      typeof deviceKey !== 'string' || !/^[a-f0-9]{64}$/.test(deviceKey)) return res.sendStatus(400);
  await redeemEnrollment(req.params.chargerId, code, deviceKey);
  return res.set('Cache-Control', 'no-store').json({ success: true });
});

router.post('/chargers/:chargerId/heartbeat', async (req, res) => {
  if (typeof req.body?.relayClosed !== 'boolean' || !validSensors(req.body)) return res.status(400).json({ message: 'Cần trạng thái relay.' });
  const data = await heartbeat(req.params.chargerId, req.deviceToken, req.body);
  if (data.released) return res.status(410).json({ success: false, code: 'CHARGER_RELEASED' });
  return res.json({ success: true, data });
});

router.post('/chargers/:chargerId/start', async (req, res) => {
  const uid = req.body?.rfidUid;
  if (typeof uid !== 'string' || !/^[A-Z0-9-]{4,64}$/i.test(uid.trim())) {
    return res.status(400).json({ allowed: false, message: 'Mã RFID không hợp lệ.' });
  }
  const { requestId } = req.body;
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-z0-9-]{8,64}$/i.test(requestId))) {
    return res.status(400).json({ allowed: false, message: 'Mã yêu cầu phiên không hợp lệ.' });
  }
  const startedAt = Date.now();
  try {
    const data = await startSession(req.params.chargerId, req.deviceToken, uid.trim().toUpperCase(), requestId, req.body.supportsWalletLimit === true);
    return res.status(data.cardCaptured ? 202 : 201).json({ success: true, data });
  } catch (error) {
    if ([401, 403, 409].includes(error.status)) {
      console.warn('[session-start]', req.params.chargerId, error.status, error.message);
    }
    throw error;
  } finally {
    console.info("[session-start-duration]", req.params.chargerId, Date.now() - startedAt + "ms");
  }
});

router.post('/chargers/:chargerId/start/cancel', async (req, res) => {
  const { requestId, relayClosed } = req.body || {};
  if (relayClosed !== false || typeof requestId !== 'string' || !/^[a-z0-9_-]{8,64}$/i.test(requestId)) {
    return res.status(400).json({ success: false, message: 'Cần mã yêu cầu và xác nhận relay đã ngắt.' });
  }
  await cancelStartRequest(req.params.chargerId, req.deviceToken, requestId);
  return res.json({ success: true, data: { requestId } });
});

router.post('/chargers/:chargerId/sessions/:sessionId/stop', async (req, res) => {
  const { chargerId, sessionId } = req.params;
  const reading = req.body || {};
  const recovering = reading.reason === 'device_recovery';
  const validEnergy = Number.isFinite(reading.energyKwh) && reading.energyKwh >= 0;
  const validReason = faultReasons.has(reading.reason) || ['user_stop', 'admin_remote', 'wallet_limit'].includes(reading.reason);
  if (!validId(sessionId) || Buffer.byteLength(sessionId) > 120 || reading.relayClosed !== false || !validSensors(reading) ||
      (recovering ? reading.energyKwh !== undefined : !validEnergy || !validReason)) {
    return res.status(400).json({ message: 'Cần xác nhận relay đã ngắt, kWh và lý do dừng hợp lệ.' });
  }
  res.json({ success: true, data: await stopSession(chargerId, req.deviceToken, sessionId, reading) });
});

router.get('/chargers/:chargerId/sessions/:sessionId/receipt', async (req, res) => {
  const { chargerId, sessionId } = req.params;
  if (!validId(sessionId)) return res.sendStatus(400);
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, data: await deviceReceipt(chargerId, req.deviceToken, sessionId) });
});

router.post('/chargers/:chargerId/alerts/:eventId', async (req, res) => {
  const { chargerId, eventId } = req.params;
  const reading = req.body || {};
  if (!/^[a-z0-9_-]{1,80}$/i.test(eventId) || (reading.relayClosed !== false || !validSensors(reading)) || !faultReasons.has(reading.reason)) {
    return res.status(400).json({ message: 'Sự cố hoặc trạng thái relay không hợp lệ.' });
  }
  await reportIdleFault(chargerId, req.deviceToken, eventId, reading);
  res.json({ success: true });
});

module.exports = router;
