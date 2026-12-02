const timestamp = require('../models/timestamp');
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

const chargingService = {
  getStations: async () => {
    const snapshot = await db.collection('Stations').get();
    return snapshot.docs.map(doc => {
      const station = doc.data();
      const { updatedAt, updated_at, start_time, end_time } = station;
      const latest = [updatedAt, updated_at, end_time, start_time].map(timestamp).filter(Boolean).sort().at(-1);
      return { ...station, id: doc.id, updatedAt: latest || null };
    });
  },

  processPayment: async (data) => {
    const { user_id, station_id, energy_kwh, duration_min, cost, card_id } = data;
    const targetUserId = user_id || "U001";

    // 1. Lưu lịch sử giao dịch
    const txRef = await db.collection('Transactions').add({
      user_id: targetUserId,
      station_id: station_id || "unknown",
      energy_kwh: energy_kwh || 0,
      duration_min: duration_min || 1,
      cost: cost || 0,
      card_id: card_id || "N/A",
      status: 'completed',
      date: FieldValue.serverTimestamp()
    });

    // 2. Trừ tiền ví của User
    const userRef = db.collection('Users').doc(targetUserId);
    const userDoc = await userRef.get();

    if (userDoc.exists) {
      const currentBalance = userDoc.data().wallet_balance || 0;
      const newBalance = Math.max(0, currentBalance - (cost || 0));
      await userRef.update({ wallet_balance: newBalance });
    } else {
      console.warn(`⚠️ Không tìm thấy user với ID: ${targetUserId} trên Firestore`);
    }

    return { transactionId: txRef.id, message: 'Thanh toán thành công!' };
  }
};

module.exports = chargingService;