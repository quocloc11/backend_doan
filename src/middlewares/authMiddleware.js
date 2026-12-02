// src/middlewares/authMiddleware.js
const jwt = require('jsonwebtoken');

// 1. Middleware xác thực JWT Token chung (Cho cả User và Admin)
const verifyToken = (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Truy cập bị từ chối: Không tìm thấy Token xác thực!'
      });
    }

    const token = authHeader.split(' ')[1];

    // Thay 'YOUR_JWT_SECRET' bằng biến môi trường process.JWT_SECRET của anh
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'YOUR_JWT_SECRET');

    // Gắn thông tin user đã giải mã vào request object để các controller dùng tiếp
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({
      success: false,
      message: 'Token không hợp lệ hoặc đã hết hạn!'
    });
  }
};

// 2. Middleware phân quyền riêng cho Admin (RBAC)
const verifyAdmin = (req, res, next) => {
  // Bắt buộc phải chạy qua verifyToken trước để có req.user
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'admin') {
      next(); // Cho phép đi tiếp vào Controller của Admin
    } else {
      return res.status(403).json({
        success: false,
        message: 'Lỗi phân quyền: Bạn không có quyền truy cập khu vực tối mật này của Admin!'
      });
    }
  });
};

module.exports = {
  verifyToken,
  verifyAdmin,
};