const { createHash } = require('node:crypto');
const { normalizeTransaction, collectionPostings, summarizeTransactions } = require('./transactionReport');

const COLLECTION = 'RevenueDailyEntries';

function vietnamDay(time) {
  return new Date(time + 7 * 3600000).toISOString().slice(0, 10);
}

function revenueEntries(id, data) {
  const entries = new Map();
  if (!data) return entries;
  const transaction = normalizeTransaction({ id, data: () => data });
  if (transaction.category !== 'chargingConfirmed') return entries;

  for (const posting of collectionPostings(data) || [{ amount: transaction.amount, date: transaction.date }]) {
    const day = posting.date ? vietnamDay(Date.parse(posting.date)) : '';
    const key = createHash('sha256').update(JSON.stringify([id, day])).digest('hex');
    const entry = entries.get(key) || {
      ...transaction, day, originalDate: transaction.date, date: null, amount: 0,
    };
    entry.amount += posting.amount;
    if (posting.date && (!entry.date || posting.date > entry.date)) entry.date = posting.date;
    entries.set(key, entry);
  }
  return entries;
}

function writeRevenueEntries(db, tx, id, data, previous) {
  const collection = db.collection(COLLECTION);
  const entries = revenueEntries(id, data);
  for (const key of revenueEntries(id, previous).keys()) {
    if (!entries.has(key)) tx.delete(collection.doc(key));
  }
  for (const [key, entry] of entries) tx.set(collection.doc(key), entry);
}

async function readRevenueReport(db, range, dates) {
  let query = db.collection(COLLECTION);
  if (Number.isFinite(dates.from)) query = query.where('day', '>=', vietnamDay(dates.from));
  if (Number.isFinite(dates.until)) query = query.where('day', '<', vietnamDay(dates.until));
  if (dates.bounded && !Number.isFinite(dates.from)) query = query.where('day', '>', '');

  const transactions = new Map();
  for (const doc of (await query.get()).docs) {
    const { day, originalDate, ...entry } = doc.data();
    const { id, amount } = entry;
    const date = dates.bounded ? entry.date : originalDate;
    const row = transactions.get(id);
    if (!row) {
      transactions.set(id, { ...entry, date });
      continue;
    }
    row.amount += amount;
    if (date && (!row.date || date > row.date)) row.date = date;
  }
  return summarizeTransactions([...transactions.values()], range, dates);
}

module.exports = { revenueEntries, writeRevenueEntries, readRevenueReport };
