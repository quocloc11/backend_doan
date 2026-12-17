const { isIP } = require('node:net');
const { createHash } = require('node:crypto');
const { db } = require('../config/firebase');
const { validId } = require('../routes/sessionData');
const { createEnrollment } = require('./deviceEnrollment');
const timestamp = require('../models/timestamp');

const requests = () => db.collection('ChargerInstallationRequests');
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const boundedId = value => validId(value) && Buffer.byteLength(value) <= 120;

function view(doc) {
  const { stationId, code, ownerEmail, status, chargerId, createdAt, decidedAt } = doc.data();
  return { id: doc.id, stationId, code, ownerEmail, status, chargerId: chargerId ?? null,
    createdAt: timestamp(createdAt), decidedAt: timestamp(decidedAt) };
}

async function listRequests(req, res, globalAdmin = false) {
  const stationId = req.params.stationId;
  if (stationId && !boundedId(stationId)) return res.sendStatus(400);
  const query = stationId ? requests().where('stationId', '==', stationId)
    : globalAdmin ? requests().where('status', '==', 'pending')
      : requests().where('ownerId', '==', req.user.userId);
  const snapshot = await query.get();
  return res.set('Cache-Control', 'no-store').json({ success: true,
    data: snapshot.docs.map(view).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')) });
}

async function submitRequest(req, res) {
  const { stationId } = req.body || {};
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!boundedId(stationId) || !code || code.length > 40) fail(400, 'Chọn trạm và nhập mã in trên tem trụ (tối đa 40 ký tự).');
  const ownerId = req.user.userId;
  const ref = requests().doc(hash([ownerId, stationId, code.toLowerCase()]));
  await db.runTransaction(async tx => {
    const station = (await tx.get(db.collection('Stations').doc(stationId))).data();
    const existing = (await tx.get(ref)).data();
    if (!station) fail(404, 'Không tìm thấy trạm đã chọn.');
    if (existing) fail(409, 'Yêu cầu này đã có. Kiểm tra trạng thái trong danh sách bên dưới.');
    tx.create(ref, { stationId, code, ownerId, ownerEmail: req.account.email ?? null, status: 'pending', createdAt: new Date() });
  });
  return res.status(201).json({ success: true, data: { id: ref.id } });
}

async function decideRequest(req, res) {
  const { stationId, id } = req.params;
  const { decision } = req.body || {};
  if (![stationId, id].every(boundedId) || !['approved', 'rejected'].includes(decision)) return res.sendStatus(400);
  const ref = requests().doc(id);
  await db.runTransaction(async tx => {
    const request = (await tx.get(ref)).data();
    if (!request || request.stationId !== stationId) fail(404, 'Không tìm thấy yêu cầu.');
    if (request.status === decision) return;
    if (request.status !== 'pending') fail(409, 'Yêu cầu đã được xử lý.');
    const now = new Date();
    const changes = { status: decision, decidedAt: now, decidedBy: req.user.userId };
    if (decision === 'approved') {
      const stationRef = db.collection('Stations').doc(stationId);
      const station = (await tx.get(stationRef)).data();
      if (!station) fail(404, 'Không tìm thấy trạm.');
      const chargers = db.collection('Chargers');
      const existing = await tx.get(chargers.where('stationId', '==', stationId));
      changes.chargerId = hash([stationId, request.code.toLowerCase()]).slice(0, 24);
      if (existing.docs.some(doc => doc.id === changes.chargerId ||
          String(doc.data().code || '').toLowerCase() === request.code.toLowerCase())) {
        fail(409, 'Mã trụ đã tồn tại tại trạm. Kiểm tra tem hoặc từ chối yêu cầu trùng.');
      }
      tx.create(chargers.doc(changes.chargerId), {
        stationId, code: request.code, status: 'unknown', updatedAt: now,
        deviceManaged: true, monitoringOnly: false, installationRequestId: id,
      });
      if (station.deviceProtocol !== 'v2') tx.update(stationRef, { deviceProtocol: 'v2', updatedAt: now });
    }
    tx.update(ref, changes);
  });
  return res.json({ success: true });
}

function deviceApiUrl(required = true) {
  const value = process.env.EV_INSTALL_DEVICE_API_URL?.trim();
  const publicOnly = process.env.EV_PUBLIC_DEPLOY === '1';
  if (!required && !publicOnly && !value) return undefined;
  if (/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/api$/i.test(value ?? '') && value.length <= 128) {
    let url;
    try { url = new URL(value); } catch { fail(503, 'Địa chỉ kết nối thiết bị không hợp lệ.'); }
    const host = url.hostname.toLowerCase();
    const local = host.endsWith('.local') || /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host);
    const publicHttps = url.protocol === 'https:' && host.includes('.') && !isIP(host) && !host.endsWith('.local');
    if (publicOnly ? publicHttps : host !== 'localhost' && !host.startsWith('127.') && (url.protocol === 'https:' || local)) {
      return value;
    }
  }
  fail(503, 'Chưa cấu hình địa chỉ kết nối thiết bị. Hãy báo quản trị viên.');
}

async function claimRequest(req, res) {
  const { id } = req.params;
  if (!boundedId(id)) return res.sendStatus(400);
  const enrollment = createEnrollment(req.user.userId);
  const { chargerId, apiUrl } = await db.runTransaction(async tx => {
    const request = (await tx.get(requests().doc(id))).data();
    if (!request || request.ownerId !== req.user.userId) fail(404, 'Không tìm thấy yêu cầu.');
    if (request.status !== 'approved') fail(409, 'Yêu cầu cần được Admin duyệt trước khi kích hoạt.');
    const ref = db.collection('Chargers').doc(request.chargerId);
    const charger = (await tx.get(ref)).data();
    if (!charger || charger.retiredAt || charger.installationRequestId !== id) fail(404, 'Không tìm thấy trụ đã duyệt.');
    if (charger.deviceKeyHash || charger.enrollment?.redeemedAt) fail(409, 'Trụ đã nhận cấu hình. Liên hệ quản trị viên nếu cần thay ESP32.');
    const apiUrl = deviceApiUrl();
    tx.update(ref, { enrollment: enrollment.record });
    return { chargerId: ref.id, apiUrl };
  });
  const pairing = `${chargerId}:${enrollment.code}|${apiUrl}`;
  return res.set('Cache-Control', 'no-store').json({
    success: true, data: { expiresAt: enrollment.expiresAt,
      setupUrl: 'http://192.168.4.1/?mode=pair#pair=' + encodeURIComponent(pairing) },
  });
}

module.exports = { listRequests, submitRequest, decideRequest, claimRequest, deviceApiUrl };
