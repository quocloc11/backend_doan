// src/controllers/paymentController.js
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

const paymentController = {
  // 1. Tạo yêu cầu nạp tiền trong Emulator
  createTopUpUrl: async (req, res) => {
    try {
      const { amount, paymentMethod } = req.body || {};
      const userId = req.user.userId;

      if (!['number', 'string'].includes(typeof amount) || !Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) {
        return res.status(400).json({ success: false, message: 'Số tiền nạp không hợp lệ!' });
      }

      const txRef = db.collection('Transactions').doc();
      const transactionId = txRef.id;
      const shortCode = transactionId.slice(-6).toUpperCase();
      const transferContent = `NAP ${shortCode}`;

      await txRef.set({
        transaction_id: transactionId,
        transaction_type: 'topup',
        user_id: userId,
        amount: Number(amount),
        payment_method: paymentMethod || 'bank_qr',
        transfer_content: transferContent,
        status: 'pending',
        created_at: FieldValue.serverTimestamp()
      });

      return res.status(200).json({
        success: true,
        message: 'Đã tạo yêu cầu nạp ví thử nghiệm.',
        transactionId,
        transferContent,
        amount
      });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }, // 🌟 ĐÃ BỔ SUNG DẤU PHẨY NGĂN CÁCH Ở ĐÂY

  // 2. Webhook nhận biến động số dư từ SePay hoặc dịch vụ ngân hàng tự động
  paymentWebhook: async (req, res) => {
    try {
      const { content, transferAmount } = req.body;

      if (!content || !transferAmount) {
        return res.status(400).json({ success: false, message: 'Dữ liệu webhook không hợp lệ!' });
      }

      const matches = content.match(/NAP\s+([A-Z0-9]+)/i);
      if (!matches) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy mã giao dịch trong nội dung chuyển khoản' });
      }

      const shortCode = matches[1].toUpperCase();

      const txsRef = db.collection('Transactions');
      const snapshot = await txsRef.where('status', '==', 'pending').get();

      let targetTx = null;
      snapshot.forEach(doc => {
        const data = doc.data();
        if (data.transfer_content && data.transfer_content.toUpperCase().includes(shortCode)) {
          targetTx = { id: doc.id, ...data };
        }
      });

      if (!targetTx) {
        return res.status(404).json({ success: false, message: 'Giao dịch không tồn tại hoặc đã được xử lý trước đó.' });
      }

      if (Number(transferAmount) < Number(targetTx.amount)) {
        return res.status(400).json({ success: false, message: 'Số tiền chuyển khoản thực tế ít hơn số tiền tạo lệnh!' });
      }

      await txsRef.doc(targetTx.id).update({
        status: 'success',
        updated_at: FieldValue.serverTimestamp()
      });

      const userRef = db.collection('Users').doc(targetTx.user_id);
      await userRef.update({
        wallet_balance: FieldValue.increment(targetTx.amount)
      });

      return res.status(200).json({ success: true, message: 'Đối soát thành công, đã tự động cộng tiền vào ví!' });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }
};

module.exports = paymentController;