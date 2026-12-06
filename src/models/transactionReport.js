const timestamp = require('./timestamp');

function vndAmount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function amountRange(query) {
  const parse = value => typeof value === 'string' && /^\d+$/.test(value) ? vndAmount(value) : null;
  const minAmount = query.minAmount === undefined ? 0 : parse(query.minAmount);
  const maxAmount = query.maxAmount === undefined ? Number.MAX_SAFE_INTEGER : parse(query.maxAmount);
  if (minAmount === null || maxAmount === null || minAmount > maxAmount) return null;
  return { minAmount, maxAmount, bounded: query.minAmount !== undefined || query.maxAmount !== undefined };
}

function dateRange({ fromDate, toDate }) {
  function boundary(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const utc = new Date(day + 'T00:00:00.000Z');
    return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === day
      ? utc.getTime() - 7 * 3600000 : null;
  }
  const from = fromDate === undefined ? -Infinity : boundary(fromDate);
  const to = toDate === undefined ? Infinity : boundary(toDate);
  if (from === null || to === null || from > to) return null;
  return { from, until: to + 86400000, bounded: fromDate !== undefined || toDate !== undefined };
}

function reference(value) {
  return typeof value === 'string' && value.trim() && value.trim().toLowerCase() !== 'unknown'
    ? value.trim() : null;
}

function normalize(doc) {
  const tx = doc.data();
  const billed = vndAmount(tx.cost);
  const requested = vndAmount(tx.amount);
  const settled = vndAmount(tx.settled_amount);
  const chargingEvidence = billed !== null && Boolean(reference(tx.station_id) || tx.status === 'completed');
  const topupEvidence = requested !== null && Boolean(tx.transfer_content || tx.payment_method);
  let category = 'unknown';
  let amount = billed === null || requested === null ? billed ?? requested : null;

  const type = tx.transaction_type ?? (
    chargingEvidence === topupEvidence ? null : chargingEvidence ? 'charging' : 'topup'
  );
  if (type === 'charging') {
    const confirmed = tx.transaction_type === 'charging' && tx.settlement_status === 'confirmed' &&
      billed !== null && settled !== null && settled <= billed;
    category = confirmed ? 'chargingConfirmed' : 'chargingUnconfirmed';
    amount = confirmed ? settled : billed;
  } else if (type === 'topup') {
    category = 'topup';
    amount = requested;
  }

  return {
    id: doc.id, category, amount,
    stationId: reference(tx.station_id ?? tx.stationId),
    chargerId: reference(tx.charger_id ?? tx.chargerId),
    date: timestamp(tx.payment_confirmed_at ?? tx.date ?? tx.created_at),
    status: typeof tx.status === 'string' ? tx.status : null,
  };
}

function transactionReport(documents, range, dates) {
  const transactions = documents.map(normalize)
    .filter(tx => !dates?.bounded || (Date.parse(tx.date) >= dates.from && Date.parse(tx.date) < dates.until))
    .filter(tx => tx.amount === null ? !range.bounded : tx.amount >= range.minAmount && tx.amount <= range.maxAmount)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));
  const categories = {
    chargingConfirmed: { count: 0, amount: 0 },
    chargingUnconfirmed: { count: 0, amount: 0 },
    topup: { count: 0, amount: 0 },
    unknown: { count: 0, amount: 0 },
  };
  const stations = new Map();
  const chargers = new Map();

  for (const tx of transactions) {
    const total = categories[tx.category];
    total.count++;
    total.amount += tx.amount ?? 0;
    if (tx.category !== 'chargingConfirmed') continue;

    const stationKey = tx.stationId;
    const chargerKey = JSON.stringify([tx.stationId, tx.chargerId]);
    if (!stations.has(stationKey)) stations.set(stationKey, { stationId: tx.stationId, count: 0, amount: 0 });
    if (!chargers.has(chargerKey)) chargers.set(chargerKey, { stationId: tx.stationId, chargerId: tx.chargerId, count: 0, amount: 0 });
    for (const group of [stations.get(stationKey), chargers.get(chargerKey)]) {
      group.count++;
      group.amount += tx.amount;
    }
  }

  const byAmount = (a, b) => b.amount - a.amount;
  return {
    transactions, categories,
    byStation: [...stations.values()].sort(byAmount),
    byCharger: [...chargers.values()].sort(byAmount),
  };
}

module.exports = { amountRange, dateRange, transactionReport, vndAmount };
