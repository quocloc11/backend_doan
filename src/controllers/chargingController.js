const chargingService = require('../services/chargingService');

const chargingController = {
  getStations: async (req, res) => {
    try {
      const stations = await chargingService.getStations();
      res.status(200).json({ success: true, data: stations });
    } catch (error) {
      res.status(500).json({ success: false, message: error.message });
    }
  },

  stopAndPay: async (req, res) => {
    try {
      console.log("📥 [SERVER NHẬN REQUEST THANH TOÁN]:", req.body);
      const result = await chargingService.processPayment(req.body);
      console.log("✅ [THANH TOÁN THÀNH CÔNG TRÊN SERVER]");
      res.status(200).json({ success: true, ...result });
    } catch (error) {
      console.error("❌ [LỖI SERVER CHI TIẾT TẠI /stop]:", error);
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

module.exports = chargingController;