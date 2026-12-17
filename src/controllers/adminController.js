const { db } = require('../config/firebase');
const chargingService = require('../services/chargingService');
const { validId } = require('../routes/sessionData');

const { validBillingScale } = require('../models/billingEnergy');

const stationFields = {
  billingScale: validBillingScale,
  name: value => typeof value === 'string' && value.trim().length > 0,
  location: value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 300,
  latitude: value => Number.isFinite(value) && Math.abs(value) <= 90,
  longitude: value => Number.isFinite(value) && Math.abs(value) <= 180,
  total_slots: value => Number.isSafeInteger(value) && value >= 0,
  price_per_kwh: value => Number.isSafeInteger(value) && value > 0,
};

function stationMetadata(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const entries = Object.entries(body);
  if (!entries.length || entries.some(([key, value]) =>
    !Object.hasOwn(stationFields, key) || !stationFields[key](value))) return null;
  return Object.fromEntries(entries);
}

// Search only on submit. Serialize public Nominatim requests per server.
let addressSearch = Promise.resolve();
let nextSearchAt = 0;
function searchAddresses(location, limit) {
  const lookup = addressSearch.then(async () => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, nextSearchAt - Date.now())));
    nextSearchAt = Date.now() + 1100;
    const url = new URL('/search', process.env.EV_GEOCODER_URL || 'https://nominatim.openstreetmap.org');
    url.search = new URLSearchParams({ q: location, format: 'jsonv2', countrycodes: 'vn', limit: String(limit), 'accept-language': 'vi' });
    let matches;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'EVChargeStation/1.0 (station address lookup)' },
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error('Geocoder unavailable');
      matches = await response.json();
    } catch {
      throw Object.assign(new Error('Dịch vụ bản đồ chưa phản hồi. Vui lòng thử lại sau.'), { status: 503 });
    }
    return (Array.isArray(matches) ? matches : []).flatMap(match => {
      if (match?.lat == null || match.lon == null) return [];
      const latitude = Number(match.lat);
      const longitude = Number(match.lon);
      const label = typeof match.display_name === 'string' ? match.display_name.trim() : location;
      return label && label.length <= 300 && stationFields.latitude(latitude) && stationFields.longitude(longitude)
        ? [{ label, latitude, longitude }] : [];
    });
  });
  addressSearch = lookup.catch(() => {});
  return lookup;
}

async function locateAddress(location) {
  const [result] = await searchAddresses(location, 1);
  if (!result) {
    throw Object.assign(new Error('Chưa tìm thấy địa chỉ. Hãy nhập số nhà, tên đường, phường và tỉnh/thành phố.'), { status: 400 });
  }
  const { latitude, longitude } = result;
  return { latitude, longitude };
}

async function suggestStationAddresses(req, res) {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (query.length < 3 || query.length > 300) {
    return res.status(400).json({ success: false, message: 'Nhập tên đường hoặc địa điểm cần tìm.' });
  }
  const matches = await searchAddresses(query, 5);
  if (matches.length) return res.json({ success: true, data: matches });
  const street = query.replace(/^\d+[\w/.-]*\s+/, '');
  const broader = /gò vấp|thủ đức/i.test(street) && !/hồ chí minh|hcm/i.test(street)
    ? street + ', Thành phố Hồ Chí Minh' : street;
  const nearby = broader === query ? [] : await searchAddresses(broader, 5);
  return res.json({ success: true, data: nearby.map(match => ({ ...match, approximate: true })) });
}

async function getAllStationsAdmin(req, res) {
  res.json({ success: true, data: await chargingService.getStations() });
}

async function createStation(req, res) {
  const values = stationMetadata(req.body);
  if (!values || !['name', 'location'].every(key => Object.hasOwn(values, key))) {
    return res.status(400).json({ success: false, message: 'Thông tin trạm không hợp lệ' });
  }

  if (values.latitude == null || values.longitude == null) Object.assign(values, await locateAddress(values.location.trim()));
  const { total_slots = 0, price_per_kwh = 3500 } = values;
  const now = new Date().toISOString();
  const station = await db.collection('Stations').add({
    ...values, total_slots, price_per_kwh, available_slots: total_slots,
    status: 'Active', created_at: now, updatedAt: now,
  });
  return res.status(201).json({ success: true, id: station.id });
}

async function updateStation(req, res) {
  const values = stationMetadata(req.body);
  if (!validId(req.params.id) || !values) {
    return res.status(400).json({ success: false, message: 'Thông tin trạm không hợp lệ' });
  }
  try {
    const ref = db.collection('Stations').doc(req.params.id);
    if (values.location && values.latitude == null && values.longitude == null) {
      const station = (await ref.get()).data();
      if (!station) return res.sendStatus(404);
      if (station.location !== values.location || !stationFields.latitude(station.latitude) ||
          !stationFields.longitude(station.longitude)) Object.assign(values, await locateAddress(values.location.trim()));
    }
    await ref.update({ ...values, updatedAt: new Date().toISOString() });
    return res.json({ success: true });
  } catch (error) {
    if (error.code === 5) return res.sendStatus(404);
    throw error;
  }
}

async function deleteStation(req, res) {
  const id = req.params.id;
  if (!validId(id)) return res.sendStatus(400);

  const station = db.collection('Stations').doc(id);
  const chargers = db.collection('Chargers').where('stationId', '==', id).limit(1);
  const sessions = db.collection('ChargingSessions').where('stationId', '==', id).limit(1);
  const status = await db.runTransaction(async transaction => {
    const doc = await transaction.get(station);
    if (!doc.exists) return 404;
    const { hardware_id, status } = doc.data();
    if (hardware_id || String(status).toLowerCase() === 'charging') return 409;
    if (!(await transaction.get(chargers)).empty || !(await transaction.get(sessions)).empty) return 409;
    transaction.delete(station);
    return 200;
  });
  if (status === 409) return res.status(409).json({ success: false, message: 'Trạm có thiết bị hoặc phiên sạc' });
  if (status === 404) return res.sendStatus(404);
  return res.json({ success: true });
}

module.exports = { getAllStationsAdmin, createStation, updateStation, deleteStation, suggestStationAddresses };
