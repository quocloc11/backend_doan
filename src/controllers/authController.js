// src/controllers/authController.js
const authService = require('../services/authService');

const authController = {
  register: async (req, res) => {
    try {
      const user = await authService.register(req.body || {});
      res.status(201).json({
        success: true,
        message: 'Đăng ký tài khoản thành công!',
        user
      });
    } catch (error) {
      if (error.code === 8 || error.code === 10) throw error;
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  },

  login: async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập email và mật khẩu.' });
    }
    try {
      const result = await authService.login(req.body || {});
      res.status(200).json({
        success: true,
        message: 'Đăng nhập thành công!',
        token: result.token,
        user: result.user
      });
    } catch (error) {
      if (error.code === 8 || error.code === 10) throw error;
      res.status(401).json({
        success: false,
        message: error.message
      });
    }
  }
};

module.exports = authController;