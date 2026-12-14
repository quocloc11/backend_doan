const { db } = require('../config/firebase');
const chargingService = require('../services/chargingService');
const { validId } = require('../routes/sessionData');

const { validBillingScale } = require('../models/billingEnergy');

const stationFields = {
  billingScale: validBillingScale,
  name: value => typeof value === 'string' && value.trim().length > 0,
  location: value => typeof value === 'string' && value.trim().length > 0,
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

async function getAllStationsAdmin(req, res) {
  res.json({ success: true, data: await chargingService.getStations() });
}

async function createStation(req, res) {
  const values = stationMetadata(req.body);
  if (!values || !['name', 'location', 'latitude', 'longitude'].every(key => Object.hasOwn(values, key))) {
    return res.status(400).json({ success: false, message: 'Thông tin trạm không hợp lệ' });
  }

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
    await db.collection('Stations').doc(req.params.id).update({ ...values, updatedAt: new Date().toISOString() });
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

module.exports = { getAllStationsAdmin, createStation, updateStation, deleteStation };
