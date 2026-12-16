const timestamp = require('../models/timestamp');
const { createHash } = require('node:crypto');
const admin = require('firebase-admin');
const { db } = require('../config/firebase');

async function usesDeviceProtocol(stationId) {
  if (typeof stationId !== 'string' || !stationId || stationId.includes('/')) return false;
  const station = await db.collection('Stations').doc(stationId).get();
  return station.data()?.deviceProtocol === 'v2';
}

exports.usesDeviceProtocol = usesDeviceProtocol;

// ==========================================
// 1. API XÁC THỰC THẺ RFID (ESP32 QUẸT THẺ)
// ==========================================
exports.verifyRfidForCharging = async (req, res) => {
  try {
    const { rfidUid, stationId } = req.body;

    if (!rfidUid) {
      return res.status(400).json({ allowed: false, message: 'Thiếu mã UID thẻ RFID!' });
    }

    if (await usesDeviceProtocol(stationId)) {
      return res.status(409).json({ allowed: false, message: 'Trạm yêu cầu giao thức thiết bị mới.' });
    }

    let userId = null;
    let cardFound = null;

    // Tìm trong collection 'Rfids'
    const rfidSnapshot = await db.collection('Rfids').where('rfid_uid', '==', rfidUid).get();

    if (!rfidSnapshot.empty) {
      const rfidData = rfidSnapshot.docs[0].data();
      userId = rfidData.user_id;
      cardFound = rfidData;
    } else {
      // Hoặc quét trong mảng rfid_cards của các document Users
      const usersSnapshot = await db.collection('Users').get();
      for (let doc of usersSnapshot.docs) {
        const userData = doc.data();
        const cards = userData.rfid_cards || userData.rfidCards || [];
        const match = cards.find(c => c.cardId === rfidUid || c.rfid_uid === rfidUid);
        if (match) {
          userId = doc.id;
          cardFound = match;
          break;
        }
      }
    }

    if (!userId || !cardFound) {
      return res.status(404).json({ allowed: false, message: 'Thẻ RFID chưa được liên kết với bất kỳ tài khoản nào!' });
    }

    if (cardFound.locked === true) {
      return res.status(403).json({ allowed: false, message: 'Thẻ RFID đã bị khóa.' });
    }

    // Kiểm tra số dư ví của User sở hữu thẻ
    const userDoc = await db.collection('Users').doc(userId).get();
    if (!userDoc.exists) {
      return res.status(404).json({ allowed: false, message: 'Không tìm thấy thông tin chủ tài khoản!' });
    }

    const userData = userDoc.data();
    const balance = userData.wallet_balance || 0;
    const MIN_BALANCE = 10000; // Số dư tối thiểu để được phép sạc (10.000đ)

    if (balance < MIN_BALANCE) {
      return res.status(400).json({
        allowed: false,
        message: `Số dư ví không đủ để sạc (${balance.toLocaleString()}đ). Vui lòng nạp thêm tối thiểu 10.000đ!`,
        balance
      });
    }

    // Thỏa mãn điều kiện -> Cho phép mở trạm sạc
    console.log(`✅ Xác thực thành công thẻ ${rfidUid} cho trạm ${stationId}`);
    return res.status(200).json({
      allowed: true,
      message: 'Xác thực thành công! Đang kích hoạt trụ sạc...',
      userId: userId,
      userName: userData.full_name || 'Khách hàng',
      balance: balance
    });

  } catch (error) {
    console.error('Lỗi xác thực RFID:', error);
    return res.status(500).json({ allowed: false, message: error.message });
  }
};


// ==========================================
// 2. API NHẬN LỆNH BẮT ĐẦU SẠC (ESP32 BẤM START)
// ==========================================
// ==========================================
// 2. API NHẬN LỆNH BẮT ĐẦU SẠC (ESP32 BẤM START)
// ==========================================
exports.handleStationStart = async (req, res) => {
  try {
    const { stationId } = req.body;
    if (await usesDeviceProtocol(stationId)) {
      return res.status(409).json({ success: false, message: 'Trạm yêu cầu giao thức thiết bị mới.' });
    }
    console.log(`⚡ Trụ ${stationId} đã BẮT ĐẦU SẠC từ phần cứng.`);

    // Cập nhật trạng thái 'charging' lên Firestore
    await db.collection('Stations').doc(stationId).set({
      status: 'charging',
      start_time: new Date()
    }, { merge: true });

    return res.status(200).json({ success: true, message: 'Đã ghi nhận trạng thái bắt đầu sạc!' });
  } catch (error) {
    console.error('Lỗi xử lý Start trạm sạc:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};


// ==========================================
// 3. API NHẬN LỆNH DỪNG SẠC (ESP32 BẤM STOP)
// ==========================================
exports.handleStationStop = async (req, res) => {
  try {
    const { stationId, totalSeconds } = req.body;
    if (await usesDeviceProtocol(stationId)) {
      return res.status(409).json({ success: false, message: 'Trạm yêu cầu giao thức thiết bị mới.' });
    }
    console.log(`🛑 Trụ ${stationId} ĐÃ DỪNG SẠC. Tổng thời gian sạc: ${totalSeconds} giây`);

    // Cập nhật trạng thái hoàn thành lên Firestore
    await db.collection('Stations').doc(stationId).set({
      status: 'completed',
      last_total_seconds: totalSeconds,
      end_time: new Date()
    }, { merge: true });

    return res.status(200).json({ success: true, message: 'Đã lưu lịch sử phiên sạc thành công!' });
  } catch (error) {
    console.error('Lỗi xử lý Stop trạm sạc:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// API liên kết thẻ RFID vào tài khoản người dùng
exports.bindRfidCard = async (req, res) => {
  const { userId, rfidUid } = req.body || {};
  return bindRfidForUser(res, { userId, rfidUid });
};

async function bindRfidForUser(res, { userId, rfidUid, vehicleName, ownerEmail, captureChargerId, adminId }) {
  const manualUid = typeof rfidUid === 'string' ? rfidUid.trim().toUpperCase() : '';
  if (typeof userId !== 'string' || !userId.trim() || userId.includes('/') ||
      ['.', '..'].includes(userId) || Buffer.byteLength(userId) > 1500 ||
      (!captureChargerId && !/^[A-Z0-9-]{4,64}$/.test(manualUid))) {
    return res.status(400).json({ success: false, message: 'Thông tin tài khoản hoặc UID thẻ không hợp lệ.' });
  }

  const cards = db.collection('Rfids');
  const captureRef = captureChargerId ? db.collection('Chargers').doc(captureChargerId) : null;
  const status = await db.runTransaction(async tx => {
    const user = (await tx.get(db.collection('Users').doc(userId))).data();
    if (!user || (ownerEmail && user.email !== ownerEmail)) return 404;
    let uid = manualUid;
    if (captureRef) {
      const capture = (await tx.get(captureRef)).data()?.rfidCapture;
      if (capture?.adminId !== adminId || !(Date.parse(timestamp(capture.expiresAt)) > Date.now()) ||
          !/^(?:[0-9a-f]{2}){2,10}$/i.test(capture.uid ?? '')) return 422;
      uid = capture.uid.toUpperCase();
    }
    const ref = cards.doc(createHash('sha256').update(uid).digest('hex'));
    const existing = await tx.get(cards.where('rfid_uid', '==', uid));
    if (!existing.empty || (await tx.get(ref)).exists) return 409;
    tx.set(ref, {
      user_id: userId, rfid_uid: uid, locked: false, created_at: new Date(),
      ...(vehicleName ? { vehicle_name: vehicleName } : {}),
      ...(adminId ? { linked_by: adminId, owner_email: ownerEmail, reader: captureRef ? 'charger' : 'usb' } : {}),
    });
    if (captureRef) tx.update(captureRef, { rfidCapture: null });
    return 200;
  });
  const messages = {
    200: 'Liên kết thẻ thành công.',
    404: 'Không tìm thấy tài khoản của thẻ.',
    409: 'UID này đã được liên kết.',
    422: 'Chưa đọc được thẻ hoặc lượt đọc đã hết hạn. Hãy bắt đầu lại.',
  };
  return res.status(status).json({ success: status === 200, message: messages[status] });
}

exports.bindRfidForUser = bindRfidForUser;
