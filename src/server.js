// src/server.js
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config();

if (process.env.EV_PUBLIC_DEPLOY === '1') {
  const { deviceApiUrl } = require('./services/chargerRequests');
  deviceApiUrl();
}

const app = express();

app.use(express.json());
const webOrigins = process.env.EV_WEB_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean);
app.use(cors(webOrigins?.length ? { origin: webOrigins } : undefined));
app.get('/api/health', (req, res) => res.set('Cache-Control', 'no-store').json({ success: true }));

// Gắn các nhóm Routes vào hệ thống tiền tố /api
app.use('/api/device', require('./routes/deviceRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));
app.use('/api/me', require('./routes/accountRoutes'));
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api', require('./routes/chargingRoutes')); // /api/stations và /api/stop
app.use('/api', require('./routes/chargerRoutes'));

const paymentRoutes = require('./routes/paymentRoutes');
app.use('/api/payment', paymentRoutes);

// --- ĐÃ SỬA: Đưa rfidRoutes lên ĐÂY (trước app.listen) để Express đăng ký kịp tuyến đường ---
const rfidRoutes = require('./routes/rfidRoutes');
app.use('/api/station', rfidRoutes);


app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if ([400, 401, 402, 403, 404, 409, 503].includes(error.status)) {
    return res.status(error.status).json({ success: false, message: error.type === 'entity.parse.failed' ? 'JSON không hợp lệ' : error.message });
  }
  const endpoint = req.route?.path || req.path;
  if (error.code === 8) {
    console.warn(`[${req.method} ${endpoint}] Firestore resource limit (RESOURCE_EXHAUSTED)`);
    return res.set('Retry-After', '60').status(503).json({
      success: false, code: 'FIRESTORE_RESOURCE_EXHAUSTED',
      message: 'Firestore đã chạm giới hạn tài nguyên. Vui lòng thử lại sau.',
    });
  }
  if (error.code === 10) {
    console.warn(`[${req.method} ${endpoint}] Firestore transaction contention (ABORTED)`);
    return res.set('Retry-After', '1').status(503).json({
      success: false, message: 'Dữ liệu đang được cập nhật đồng thời. Vui lòng thử lại.',
    });
  }
  console.error(`[${req.method} ${endpoint}] API request failed:`, error);
  res.status(500).json({ success: false, message: 'Không thể xử lý yêu cầu' });
});

// Khởi động Server
const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`🚀 Node.js Backend chuẩn doanh nghiệp đang chạy tại cổng http://localhost:${PORT}`);
  if (process.env.EV_LAN_DISCOVERY === '1' && process.env.EV_PUBLIC_DEPLOY !== '1') {
    const stopDiscovery = require('./services/lanDiscovery').advertiseBackend();
    server.once('close', stopDiscovery);
    console.log(`[lan-discovery] http://ev-charge.local:${PORT}/api`);
  }
});
