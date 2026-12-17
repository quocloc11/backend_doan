const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { db } = require('../config/firebase');
const timestamp = require('../models/timestamp');

const hash = value => createHash('sha256').update(value).digest('hex');
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function createEnrollment(adminId) {
  const code = randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  return { code, expiresAt, record: { hash: hash(code), expiresAt, issuedBy: adminId } };
}

function requireIdle(charger) {
  if (charger.retiredAt) fail(409, 'Trụ đã ngừng sử dụng.');
  if (charger.activeSessionId || charger.relayClosed === true || ['charging', 'reserved'].includes(charger.status)) {
    fail(409, 'Dừng phiên và kiểm tra relay trước khi ghép thiết bị.');
  }
}

async function redeemEnrollment(id, code, deviceKey) {
  const ref = db.collection('Chargers').doc(id);
  const presented = Buffer.from(hash(code), 'hex');
  const deviceKeyHash = hash(deviceKey);
  return db.runTransaction(async tx => {
    const charger = (await tx.get(ref)).data();
    const grant = charger?.enrollment;
    if (!grant || !/^[a-f0-9]{64}$/.test(grant.hash) ||
        !timingSafeEqual(Buffer.from(grant.hash, 'hex'), presented) ||
        !(Date.parse(timestamp(grant.expiresAt)) > Date.now())) {
      fail(403, 'Mã ghép không hợp lệ hoặc đã hết hạn.');
    }
    if (grant.redeemedAt) {
      if (charger.deviceKeyHash === deviceKeyHash) return;
      fail(403, 'Mã ghép đã được sử dụng.');
    }
    requireIdle(charger);
    const now = new Date();
    if (charger.installationRequestId) {
      tx.update(db.collection('ChargerInstallationRequests').doc(charger.installationRequestId), {
        status: 'paired', pairedAt: now,
      });
    }
    tx.update(ref, {
      deviceKeyHash, deviceManaged: true, monitoringOnly: false,
      lastSeenAt: null, supportsWifiSetup: false, wifiSetupRequestedUntil: null, updatedAt: now,
      enrollment: { ...grant, redeemedAt: now },
    });
  });
}

module.exports = { createEnrollment, requireIdle, redeemEnrollment };
