const timestamp = require('./timestamp');
const CHARGERS_COLLECTION = 'Chargers';

const CHARGER_STATUSES = Object.freeze([
  'available',
  'charging',
  'maintenance',
  'offline',
  'faulted',
  'unknown',
]);

/**
 * Firestore Chargers/{chargerId}. The document ID is the stable charger ID.
 * @typedef {object} Charger
 * @property {string} stationId Parent Stations document ID.
 * @property {string} code Charger label within the station.
 * @property {string} status One of CHARGER_STATUSES.
 * @property {string} [hardwareId] Internal hardware identifier.
 * @property {FirebaseFirestore.Timestamp} [updatedAt] Last status update.
 */

async function listChargers(db, { stationId, status }) {
  const collection = db.collection(CHARGERS_COLLECTION);
  const query = stationId ? collection.where('stationId', '==', stationId) : collection;
  const snapshot = await query.get();

  const chargers = snapshot.docs.map(doc => {
    const charger = doc.data();
    return {
      id: doc.id,
      stationId: charger.stationId,
      code: charger.code,
      updatedAt: timestamp(charger.updatedAt),
      status: CHARGER_STATUSES.includes(charger.status) ? charger.status : 'unknown',
    };
  });
  const data = status ? chargers.filter(charger => charger.status === status) : chargers;

  return { data, totalCount: snapshot.size, filteredCount: data.length };
}

module.exports = { CHARGERS_COLLECTION, CHARGER_STATUSES, listChargers };
