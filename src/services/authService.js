// src/services/authService.js
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const authService = {
  // 1. Đăng ký tài khoản chuẩn bảo mật
  register: async ({ email, password, full_name, phone }) => {
    if (!email || !password) {
      throw new Error('Vui lòng nhập đầy đủ email và mật khẩu!');
    }

    const userRef = db.collection('Users');
    const snapshot = await userRef.where('email', '==', email).get();

    if (!snapshot.empty) {
      throw new Error('Email này đã được đăng ký trong hệ thống!');
    }

    // Mã hóa mật khẩu (Salt rounds = 10)
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Lưu vào Firestore (🌟 Bổ sung thêm mặc định role: 'user' khi đăng ký mới)
    const newUserRef = await userRef.add({
      email,
      password: hashedPassword,
      full_name: full_name || 'Khách hàng EV',
      phone: phone || '',
      role: 'user', // Mặc định là user thường
      wallet_balance: 500000,
      created_at: FieldValue.serverTimestamp()
    });

    return {
      id: newUserRef.id,
      email,
      full_name: full_name || 'Khách hàng EV',
      role: 'user',
      wallet_balance: 500000
    };
  },

  // 2. Đăng nhập hệ thống & Cấp Token
  login: async ({ email, password }) => {
    if (!email || !password) {
      throw new Error('Vui lòng nhập đầy đủ email và mật khẩu!');
    }

    const userRef = db.collection('Users');
    const snapshot = await userRef.where('email', '==', email).get();

    if (snapshot.empty) {
      throw new Error('Email không tồn tại trong hệ thống!');
    }

    let userData = null;
    let userId = null;
    snapshot.forEach(doc => {
      userId = doc.id;
      userData = doc.data();
    });

    // So sánh mật khẩu nhập vào với mật khẩu đã mã hóa trong DB
    const isMatch = await bcrypt.compare(password, userData.password);
    if (!isMatch) {
      throw new Error('Mật khẩu không chính xác!');
    }

    // Lấy role từ DB (Nếu tài khoản cũ chưa có role thì mặc định là 'user')
    const userRole = userData.role === 'admin' ? 'admin' : 'user';
    if (!process.env.JWT_SECRET) throw new Error('Xác thực chưa được cấu hình');

    // Tạo JWT Token có chứa cả role để tiện xác thực sau này
    const token = jwt.sign(
      { userId: userId, email: userData.email, role: userRole },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    return {
      token,
      user: {
        id: userId,
        email: userData.email,
        full_name: userData.full_name,
        role: userRole, // 🌟 BẮT BUỘC PHẢI TRẢ VỀ TRƯỜNG ROLE NÀY CHO FRONTEND
        wallet_balance: userData.wallet_balance || 0,
        phone: userData.phone
      }
    };
  }
};

module.exports = authService;