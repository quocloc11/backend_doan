require('dotenv').config();
const { FieldPath } = require('firebase-admin/firestore');
const { db } = require('../src/config/firebase');
const { revenueEntries, writeRevenueEntries } = require('../src/models/revenueDaily');

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--apply')) {
    throw new Error('Cú pháp: node scripts/backfill-revenue-daily.js [--apply]');
  }
  const apply = args[0] === '--apply';
  const base = db.collection('Transactions').orderBy(FieldPath.documentId()).limit(100);
  let query = base;
  let scanned = 0;
  let indexed = 0;
  while (true) {
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      scanned++;
      if (!revenueEntries(doc.id, doc.data()).size) continue;
      if (apply) {
        await db.runTransaction(async tx => {
          const current = await tx.get(doc.ref);
          if (current.exists) writeRevenueEntries(db, tx, current.id, current.data());
        });
      }
      indexed++;
    }
    query = base.startAfter(page.docs.at(-1));
  }
  console.log(`Đã đọc ${scanned} giao dịch, ${indexed} giao dịch có doanh thu (${apply ? 'đã ghi' : 'chạy thử'}).`);
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
