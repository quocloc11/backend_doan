const jwt = require('jsonwebtoken');
const { db } = require('../config/firebase');

function verifyToken(req, res, next) {
  const token = /^Bearer (\S+)$/i.exec(req.get('authorization') || '')?.[1];
  if (!token) return res.status(401).json({ success: false, message: 'Cần đăng nhập' });
  if (!process.env.JWT_SECRET) {
    return res.status(503).json({ success: false, message: 'Xác thực chưa được cấu hình' });
  }
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof decoded.userId !== 'string' || !decoded.userId || decoded.userId.includes('/')) {
      return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ' });
    }
    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn' });
  }
}

function verifyAccount(req, res, next) {
  return verifyToken(req, res, async () => {
    try {
      const account = await db.collection('Users').doc(req.user.userId).get();
      if (!account.exists) return res.status(401).json({ success: false, message: 'Tài khoản không tồn tại' });
      req.account = account.data();
      req.user.role = ['admin', 'counter'].includes(req.account.role) ? req.account.role : 'user';
      return next();
    } catch (error) {
      return next(error);
    }
  });
}

function verifyAdmin(req, res, next) {
  return verifyAccount(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Cần quyền quản trị' });
    }
    return next();
  });
}

function verifyRfidOperator(req, res, next) {
  return verifyAccount(req, res, () => {
    if (!['admin', 'counter'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Cần quyền quản lý thẻ RFID' });
    }
    return next();
  });
}

module.exports = { verifyToken, verifyAccount, verifyAdmin, verifyRfidOperator };
