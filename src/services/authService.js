// src/services/authService.js
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const authService = {
  // 1. Đăng ký tài khoản chuẩn bảo mật
  register: async ({ email, password, full_name, fullName, phone }) => {
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      throw new Error('Vui lòng nhập đầy đủ email và mật khẩu!');
    }

    const requestedName = full_name ?? fullName;
    const name = typeof requestedName === 'string' ? requestedName.trim() : '';
    if (!name || name.length > 100) throw new Error('Nhập họ và tên, tối đa 100 ký tự.');
    const userRef = db.collection('Users');
    const snapshot = await userRef.where('email', '==', email.trim()).get();

    if (!snapshot.empty) {
      throw new Error('Email này đã được đăng ký trong hệ thống!');
    }

    // Mã hóa mật khẩu (Salt rounds = 10)
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Lưu vào Firestore (🌟 Bổ sung thêm mặc định role: 'user' khi đăng ký mới)
    const initialBalance = process.env.FIRESTORE_MODE === 'cloud' ? 0 : 500000;
    const newUserRef = await userRef.add({
      email: email.trim(),
      password: hashedPassword,
      full_name: name,
      phone: phone || '',
      role: 'user', // Mặc định là user thường
      wallet_balance: initialBalance,
      created_at: FieldValue.serverTimestamp()
    });

    return {
      id: newUserRef.id,
      email: email.trim(),
      full_name: name,
      role: 'user',
      wallet_balance: initialBalance
    };
  },

  // 2. Đăng nhập hệ thống & Cấp Token
  login: async ({ email, password }) => {
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      throw new Error('Vui lòng nhập đầy đủ email và mật khẩu!');
    }

    const userRef = db.collection('Users');
    const snapshot = await userRef.where('email', '==', email.trim()).get();

    if (snapshot.empty) {
      throw new Error('Email không tồn tại trong hệ thống!');
    }

    if (snapshot.size > 1) throw new Error('Email trùng trong hệ thống. Vui lòng liên hệ quản trị viên.');
    const userId = snapshot.docs[0].id;
    const userData = snapshot.docs[0].data();

    // So sánh mật khẩu nhập vào với mật khẩu đã mã hóa trong DB
    if (typeof userData.password !== 'string' ||
        !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(userData.password)) {
      throw new Error('Tài khoản chưa có mật khẩu hợp lệ. Vui lòng đặt lại mật khẩu.');
    }
    const isMatch = await bcrypt.compare(password, userData.password);
    if (!isMatch) {
      throw new Error('Mật khẩu không chính xác!');
    }

    // Lấy role từ DB (Nếu tài khoản cũ chưa có role thì mặc định là 'user')
    const userRole = ['admin', 'counter'].includes(userData.role) ? userData.role : 'user';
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