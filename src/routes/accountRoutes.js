const router = require('express').Router();
const { db } = require('../config/firebase');
const { verifyAccount } = require('../middlewares/authMiddleware');
const { chargingSessionsCollection } = require('../models/chargingSession');
const { sessionView, validId } = require('./sessionData');
const timestamp = require('../models/timestamp');
const { normalizeTransaction } = require('../models/transactionReport');
const { bindRfidForUser } = require('../controllers/rfidController');

const { momoConfig } = require('../services/momoPayments');
const { topUpConfig } = require('../services/cloudTopups');

const { drivingRoute } = require('../services/drivingRoute');

const { listRequests, submitRequest, claimRequest } = require('../services/chargerRequests');

router.use(verifyAccount);
router.route('/charger-requests').get((req, res) => listRequests(req, res)).post(submitRequest);
router.post('/charger-requests/:id/claim', claimRequest);
router.post('/driving-route', drivingRoute);
router.get('/', async (req, res) => {
  const { email, full_name, phone, wallet_balance, rfid_cards, rfidCards } = req.account;
  const legacyCards = Array.isArray(rfid_cards || rfidCards) ? (rfid_cards || rfidCards) : [];
  const linkedCards = await db.collection('Rfids').where('user_id', '==', req.user.userId).get();
  const cards = new Map();
  for (const card of [...legacyCards, ...linkedCards.docs.map(doc => doc.data())]) {
    const cardId = card.cardId || card.card_id || card.rfid_uid;
    if (typeof cardId !== 'string' || !cardId) continue;
    const key = cardId.toUpperCase();
    if (!cards.has(key)) cards.set(key, {
      cardId, isDefault: card.isDefault === true, vehicle_name: card.vehicle_name,
    });
  }
  for (const doc of linkedCards.docs) {
    const card = doc.data();
    const uid = typeof card.rfid_uid === 'string' ? card.rfid_uid.toUpperCase() : '';
    if (cards.has(uid)) cards.get(uid).locked = card.locked === true;
  }
  const momoEnabled = Boolean(momoConfig());
  const bankTopUpEnabled = Boolean(topUpConfig());
  const momoTopUpEnabled = momoEnabled && process.env.EV_WALLET_TOPUP_ENABLED === 'true';
  res.json({ success: true, data: {
    id: req.user.userId, role: req.user.role, email, full_name, phone,
    wallet_balance: wallet_balance || 0,
    minimumChargingBalanceVnd: 10000,
    topUpEnabled: process.env.FIRESTORE_MODE !== 'cloud' || bankTopUpEnabled || momoTopUpEnabled,
    topUpBankOnly: process.env.FIRESTORE_MODE === 'cloud' && !momoTopUpEnabled,
    topUpMomoOnly: process.env.FIRESTORE_MODE === 'cloud' && momoTopUpEnabled && !bankTopUpEnabled,
    momoEnabled,
    rfid_cards: [...cards.values()],
  } });
});

router.patch('/', async (req, res) => {
  const name = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';
  if (!name || name.length > 100) {
    return res.status(400).json({ success: false, message: 'Nhập họ và tên, tối đa 100 ký tự.' });
  }
  await db.collection('Users').doc(req.user.userId).update({ full_name: name });
  return res.json({ success: true, data: { full_name: name } });
});

router.post('/rfid', async (req, res) => {
  if (process.env.FIRESTORE_MODE === 'cloud') {
    return res.status(403).json({ success: false, message: 'Vui lòng đăng ký thẻ tại trạm với nhân viên vận hành.' });
  }
  const { rfidUid, vehicleName } = req.body || {};
  if (typeof rfidUid !== 'string' || !/^[A-Z0-9-]{4,64}$/i.test(rfidUid.trim()) ||
      (vehicleName !== undefined && (typeof vehicleName !== 'string' || vehicleName.length > 100))) {
    return res.status(400).json({ success: false, message: 'Thông tin thẻ RFID không hợp lệ' });
  }
  return bindRfidForUser(res, {
    userId: req.user.userId, rfidUid: rfidUid.trim().toUpperCase(), vehicleName: vehicleName?.trim(),
  });
});

router.get('/transactions', async (req, res) => {
  const snapshot = await db.collection('Transactions').where('user_id', '==', req.user.userId).get();
  const data = snapshot.docs.map(doc => {
    const tx = doc.data();
    const { category } = normalizeTransaction(doc);
    const type = category === 'topup' ? 'topup' : category === 'unknown' ? 'unknown' : 'charging';
    return {
      id: doc.id, sessionId: tx.session_id, stationId: tx.station_id, stationName: tx.station_name || tx.station_id,
      date: timestamp(tx.date ?? tx.created_at), cost: tx.cost ?? tx.amount ?? 0,
      settledVnd: Number.isSafeInteger(tx.settled_amount) && tx.settled_amount >= 0 ? tx.settled_amount : null,
      settlementStatus: tx.settlement_status ?? null,
      receivableStatus: tx.receivable_status ?? null,
      energyKwh: tx.energy_kwh ?? 0, durationMin: tx.duration_min ?? 0, cardId: tx.card_id,
      status: tx.status, type,
    };
  }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  res.json({ success: true, data });
});

router.get('/sessions', async (req, res) => {
  const { stationId } = req.query;
  if (stationId !== undefined && !validId(stationId)) {
    return res.status(400).json({ success: false, message: 'Invalid stationId' });
  }
  const snapshot = await chargingSessionsCollection(db).where('userId', '==', req.user.userId).get();
  const data = snapshot.docs.map(sessionView).filter(session => !stationId || session.stationId === stationId);
  res.json({ success: true, data });
});

router.get('/sessions/:sessionId', async (req, res) => {
  if (!validId(req.params.sessionId)) return res.sendStatus(400);
  const doc = await chargingSessionsCollection(db).doc(req.params.sessionId).get();
  if (!doc.exists || doc.data().userId !== req.user.userId) return res.sendStatus(404);
  res.json({ success: true, data: sessionView(doc) });
});

module.exports = router;
