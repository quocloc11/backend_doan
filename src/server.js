const app = require('./app');

const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`🚀 Node.js Backend chuẩn doanh nghiệp đang chạy tại cổng http://localhost:${PORT}`);
  if (process.env.EV_LAN_DISCOVERY === '1' && process.env.EV_PUBLIC_DEPLOY !== '1') {
    const stopDiscovery = require('./services/lanDiscovery').advertiseBackend();
    server.once('close', stopDiscovery);
    console.log(`[lan-discovery] http://ev-charge.local:${PORT}/api`);
  }
});
