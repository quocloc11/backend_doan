// src/server.js
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config();

const app = express();

app.use(express.json());
app.use(cors());

// Gắn các nhóm Routes vào hệ thống tiền tố /api
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api', require('./routes/chargingRoutes')); // /api/stations và /api/stop
app.use('/api', require('./routes/chargerRoutes'));

const paymentRoutes = require('./routes/paymentRoutes');
app.use('/api/payment', paymentRoutes);

// --- ĐÃ SỬA: Đưa rfidRoutes lên ĐÂY (trước app.listen) để Express đăng ký kịp tuyến đường ---
const rfidRoutes = require('./routes/rfidRoutes');
app.use('/api/station', rfidRoutes);
// Đường dẫn hoàn chỉnh ESP32 gọi lên sẽ là: http://192.168.1.15:5000/api/station/rfid-scan

// Khởi động Server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`🚀 Node.js Backend chuẩn doanh nghiệp đang chạy tại cổng http://localhost:${PORT}`);
});
