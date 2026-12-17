const { deviceState } = require('./deviceState');
const timestamp = require('./timestamp');
const CHARGERS_COLLECTION = 'Chargers';

const CHARGER_STATUSES = Object.freeze([
  'available',
  'charging',
  'reserved',
  'maintenance',
  'offline',
  'pending_setup',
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

  const chargers = snapshot.docs.filter(doc => !doc.data().retiredAt).map(doc => {
    const charger = doc.data();
    const state = deviceState(charger);
    return {
      id: doc.id,
      stationId: charger.stationId,
      code: charger.code,
      updatedAt: timestamp(charger.updatedAt),
      status: charger.deviceManaged && !state.lastSeenAt ? 'pending_setup' : state.offline ? 'offline' : charger.maintenance ? 'maintenance'
        : charger.status === 'charging' && charger.activeSessionId && state.relayClosed === false ? 'reserved'
          : CHARGER_STATUSES.includes(charger.status) ? charger.status : 'unknown',
      ...(charger.enrollment ? { enrollmentState: charger.enrollment.redeemedAt ? 'redeemed' : 'issued' } : {}),
      ...(charger.supportsWifiSetup === true ? { supportsWifiSetup: true } : {}),
      ...(charger.monitoringOnly === true ? { monitoringOnly: true } : {}),
      ...(charger.deviceManaged || state.lastSeenAt ? { ...state, deviceManaged: charger.deviceManaged === true, maintenance: charger.maintenance === true } : {}),
    };
  });
  const data = status ? chargers.filter(charger => charger.status === status) : chargers;

  return { data, totalCount: chargers.length, filteredCount: data.length };
}

module.exports = { CHARGERS_COLLECTION, CHARGER_STATUSES, listChargers };
