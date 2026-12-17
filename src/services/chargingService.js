const { billingScaleForStation } = require('../models/billingEnergy');
const timestamp = require('../models/timestamp');
const { vndAmount } = require('../models/transactionReport');
const { db } = require('../config/firebase');
const { writeRevenueEntries } = require('../models/revenueDaily');

const chargingService = {
  getStations: async () => {
    const snapshot = await db.collection('Stations').get();
    return snapshot.docs.map(doc => {
      const station = doc.data();
      const { updatedAt, updated_at, start_time, end_time } = station;
      const latest = [updatedAt, updated_at, end_time, start_time].map(timestamp).filter(Boolean).sort().at(-1);
      const billingScale = billingScaleForStation(doc.id, station.billingScale);
      return { ...station, ...(billingScale !== 1 ? { billingScale } : {}), id: doc.id, updatedAt: latest || null };
    });
  },

  processPayment: async (data) => {
    const { user_id, station_id, energy_kwh, duration_min, cost, card_id } = data;
    const targetUserId = user_id || "U001";

    const txRef = db.collection('Transactions').doc();
    const userRef = db.collection('Users').doc(targetUserId);
    await db.runTransaction(async transaction => {
      const userDoc = await transaction.get(userRef);
      const record = {
        transaction_type: 'charging',
        settlement_status: 'unconfirmed',
        user_id: targetUserId,
        station_id: station_id || 'unknown',
        energy_kwh: energy_kwh || 0,
        duration_min: duration_min || 1,
        cost: cost || 0,
        card_id: card_id || 'N/A',
        status: 'completed',
        date: new Date(),
      };

      if (userDoc.exists) {
        const currentBalance = userDoc.data().wallet_balance || 0;
        const newBalance = Math.max(0, currentBalance - (cost || 0));
        transaction.update(userRef, { wallet_balance: newBalance });
        const settledAmount = currentBalance - newBalance;
        const billedAmount = vndAmount(cost);
        if (billedAmount !== null && vndAmount(currentBalance) !== null &&
            vndAmount(settledAmount) !== null && (settledAmount > 0 || billedAmount === 0)) {
          record.settlement_status = 'confirmed';
          record.settled_amount = settledAmount;
        }
      }

      writeRevenueEntries(db, transaction, txRef.id, record);
      transaction.set(txRef, record);
    });

    return { transactionId: txRef.id, message: 'Thanh toán thành công!' };
  }
};

module.exports = chargingService;