const CHARGING_SESSIONS_COLLECTION = 'ChargingSessions';

/**
 * Firestore ChargingSessions/{sessionId}.
 * @typedef {object} ChargingSession
 * @property {string} stationId Parent Stations document ID.
 * @property {string} chargerId Chargers document ID.
 * @property {string} userId Users document ID.
 * @property {'charging'|'completed'|'interrupted'} status Session lifecycle status.
 * @property {FirebaseFirestore.Timestamp} startedAt Start confirmed by the device.
 * @property {FirebaseFirestore.Timestamp} [endedAt] End confirmed by the device.
 * @property {FirebaseFirestore.Timestamp} [updatedAt] Last session update.
 */

function chargingSessionsCollection(db) {
  return db.collection(CHARGING_SESSIONS_COLLECTION);
}

module.exports = { CHARGING_SESSIONS_COLLECTION, chargingSessionsCollection };
