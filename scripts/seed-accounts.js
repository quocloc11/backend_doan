require('dotenv').config();
const bcrypt = require('bcryptjs');
const { randomBytes } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Chỉ seed tài khoản trên Firestore Emulator.');
  const projectId = process.env.GCLOUD_PROJECT || 'demo-ev-charge';
  if (!projectId.startsWith('demo-')) throw new Error('GCLOUD_PROJECT phải bắt đầu bằng demo-.');
  const db = getFirestore(initializeApp({ projectId }));
  const accountSpecs = [
    { id: 'demo-admin', email: 'admin@example.test', role: 'admin' },
    { id: 'demo-user', email: 'user@example.test', role: 'user', wallet_balance: 50000 },
  ];
  const accounts = await Promise.all(accountSpecs.map(async spec => {
    const supplied = process.env['SEED_' + spec.role.toUpperCase() + '_PASSWORD'];
    const password = supplied || randomBytes(15).toString('base64url');
    return { spec, password, supplied, hash: await bcrypt.hash(password, 10) };
  }));

  const uid = 'DEMO-RFID-01';
  await db.runTransaction(async transaction => {
    const refs = accounts.map(account => db.collection('Users').doc(account.spec.id));
    const existing = await Promise.all(refs.map(ref => transaction.get(ref)));
    const cardRef = db.collection('Rfids').doc('demo-rfid');
    const cards = await transaction.get(db.collection('Rfids').where('rfid_uid', '==', uid));
    const emailMatches = await Promise.all(accounts.map(({ spec }) =>
      transaction.get(db.collection('Users').where('email', '==', spec.email))));
    if (cards.docs.some(doc => doc.id !== cardRef.id || doc.data().user_id !== 'demo-user')) {
      throw new Error('Mã RFID mẫu đang được dùng ở bản ghi khác.');
    }

    for (const [index, account] of accounts.entries()) {
      const { spec, supplied, hash } = account;
      if (emailMatches[index].docs.some(doc => doc.id !== spec.id)) throw new Error('Email mẫu đã được dùng ở bản ghi khác.');
      const saved = existing[index].data();
      if (saved && (saved.email !== spec.email || saved.role !== spec.role ||
          !supplied || typeof saved.password !== 'string' || !(await bcrypt.compare(supplied, saved.password)))) {
        throw new Error('Tài khoản mẫu đã tồn tại. Cung cấp đúng SEED_ADMIN_PASSWORD và SEED_USER_PASSWORD để xác minh.');
      }
      if (!saved) {
        const { id, ...fields } = spec;
        transaction.create(refs[index], { ...fields, password: hash, full_name: `EV Demo ${id}` });
      }
    }
    if (cards.empty) transaction.create(cardRef, { rfid_uid: uid, user_id: 'demo-user', locked: false });
  });

  for (const { spec, password } of accounts) console.log(`${spec.role}: ${spec.email} / ${password}`);
  console.log('RFID mẫu:', uid);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
