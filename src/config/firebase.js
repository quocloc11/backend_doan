const fs = require('node:fs');
const path = require('node:path');
const { initializeApp, cert, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const mode = process.env.FIRESTORE_MODE;
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (mode && !['cloud', 'emulator'].includes(mode)) throw new Error('FIRESTORE_MODE phải là cloud hoặc emulator.');
if (mode === 'cloud' && emulatorHost) throw new Error('Hãy gỡ FIRESTORE_EMULATOR_HOST trước khi kết nối Cloud Firestore.');
if (mode === 'emulator' && !emulatorHost) throw new Error('Thiếu FIRESTORE_EMULATOR_HOST.');

let options;
if (emulatorHost) {
  options = { projectId: process.env.GCLOUD_PROJECT || 'demo-ev-charge' };
} else {
  if (mode !== 'cloud' || process.env.GCLOUD_PROJECT !== 'book-store-b31a1') {
    throw new Error('Cloud Firestore yêu cầu FIRESTORE_MODE=cloud và GCLOUD_PROJECT=book-store-b31a1.');
  }
  const legacyKeyPath = path.resolve(__dirname, '../../serviceAccountKey.json');
  const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    (fs.existsSync(legacyKeyPath) ? legacyKeyPath : null);
  let credential = applicationDefault();
  const inlineCredentials = process.env.EV_FIREBASE_SERVICE_ACCOUNT_JSON;
  if (inlineCredentials || keyPath) {
    let identity;
    try {
      identity = JSON.parse(inlineCredentials || fs.readFileSync(keyPath, 'utf8'));
    } catch {
      throw new Error('Không đọc được cấu hình service account Firebase.');
    }
    if (inlineCredentials && identity?.type !== 'service_account') {
      throw new Error('EV_FIREBASE_SERVICE_ACCOUNT_JSON phải chứa service account Firebase.');
    }
    if (identity.type === 'service_account') {
      if (identity.project_id !== process.env.GCLOUD_PROJECT) {
        throw new Error('Tệp service account thuộc project khác book-store-b31a1.');
      }
      credential = cert(identity);
    } else if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      throw new Error('serviceAccountKey.json phải là tệp service account.');
    }
  }
  options = { projectId: process.env.GCLOUD_PROJECT, credential };
}

module.exports = { db: getFirestore(initializeApp(options)) };
