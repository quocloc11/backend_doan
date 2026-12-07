require('dotenv').config({ quiet: true });

const schemas = {
  Users: {
    email: value => typeof value === 'string' && value.trim().length > 0,
    password: value => typeof value === 'string' && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value),
    role: value => ['admin', 'user'].includes(value),
    wallet_balance: value => Number.isSafeInteger(value) && value >= 0,
  },
  Stations: {
    name: value => typeof value === 'string' && value.trim().length > 0,
    price_per_kwh: value => Number.isFinite(value) && value > 0,
    latitude: value => Number.isFinite(value) && Math.abs(value) <= 90,
    longitude: value => Number.isFinite(value) && Math.abs(value) <= 180,
  },
  Transactions: {
    user_id: value => typeof value === 'string' && value.length > 0,
    transaction_type: value => ['charging', 'topup'].includes(value),
  },
  Chargers: {
    stationId: value => typeof value === 'string' && value.length > 0,
    code: value => typeof value === 'string' && value.trim().length > 0,
  },
  ChargingUserLocks: {},
  ChargingSessions: {
    stationId: value => typeof value === 'string' && value.length > 0,
    chargerId: value => typeof value === 'string' && value.length > 0,
    userId: value => typeof value === 'string' && value.length > 0,
  },
  Rfids: {
    rfid_uid: value => typeof value === 'string' && value.length > 0,
    user_id: value => typeof value === 'string' && value.length > 0,
  },
  LiveTelemetry: {},
  ErrorLogs: {},
  DeviceAlerts: {},
  PaymentReceipts: {},
};

async function audit() {
  const { db } = require('../src/config/firebase');
  try {
    if (process.env.FIRESTORE_MODE === 'cloud') {
      const { getApp } = require('firebase-admin/app');
      await getApp().options.credential.getAccessToken();
    }
    const results = [];
    for (const [name, rules] of Object.entries(schemas)) {
      const collection = db.collection(name);
      const { count } = (await collection.count().get()).data();
      const fields = Object.keys(rules);
      const invalidInSample = {};
      let sampled = 0;
      if (fields.length && count) {
        const sample = await collection.select(...fields).limit(100).get();
        sampled = sample.size;
        for (const field of fields) {
          invalidInSample[field] = sample.docs.filter(doc => !rules[field](doc.get(field))).length;
        }
      }
      results.push({ collection: name, count, sampled, invalidInSample });
    }
    console.log(JSON.stringify({ projectId: db.projectId, mode: process.env.FIRESTORE_MODE || 'emulator', results }, null, 2));
  } finally {
    await db.terminate();
  }
}

audit().catch(error => {
  console.error('Không đọc được Firestore.', error.code ?? error.message);
  process.exitCode = 1;
});
