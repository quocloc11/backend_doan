const fs = require('node:fs');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const app = process.env.FIRESTORE_EMULATOR_HOST
  ? initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-ev-charge' })
  : initializeApp({ credential: cert(JSON.parse(fs.readFileSync('./serviceAccountKey.json', 'utf8'))) });

module.exports = { db: getFirestore(app) };
