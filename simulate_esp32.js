// simulate_esp32.js
const BACKEND_URL = 'http://192.168.1.8:5000/api/telemetry';
const HARDWARE_ID = 'ESP32_001';

console.log(`🔌 Đang khởi động giả lập phần cứng ESP32 (${HARDWARE_ID})...`);
console.log(`📡 Thiết bị đang kết nối tới server và chuẩn bị bắn dữ liệu mỗi 2 giây...\n`);

// Hàm tạo thông số cảm biến giả lập thực tế
function generateMockTelemetry() {
  // Điện áp dao động quanh 220V - 225V
  const voltage = 220 + parseFloat((Math.random() * 5).toFixed(1));

  // Dòng điện dao động từ 4A đến 9.5A 
  // (Đặc biệt: Cố tình cho thỉnh thoảng vượt qua 9A để test cơ chế cảnh báo quá dòng trên Server)
  const current = parseFloat((4 + Math.random() * 5.5).toFixed(2));

  // Công suất (kW) = (Điện áp * Dòng điện) / 1000
  const power = parseFloat(((voltage * current) / 1000).toFixed(2));

  // Nhiệt độ mạch sạc dao động từ 35°C đến 42°C
  const temperature = 35 + Math.floor(Math.random() * 8);

  return {
    hardware_id: HARDWARE_ID,
    voltage: voltage,
    current: current,
    power: power,
    temperature: temperature,
    relay_status: current <= 9.0 // Nếu dòng vượt 9A thì rơ-le mở (ngắt)
  };
}

// Bắn dữ liệu lên server liên tục mỗi 2 giây
setInterval(async () => {
  const telemetryData = generateMockTelemetry();

  try {
    // Dùng hàm fetch có sẵn trong Node.js để gửi request POST
    const response = await fetch(BACKEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(telemetryData),
    });

    const result = await response.json();

    if (result.success) {
      const statusText = telemetryData.current > 9.0 ? '⚠️ QUÁ DÒNG (CẢNH BÁO)' : '✅ Đang sạc ổn định';
      console.log(`[IoT SENT] V: ${telemetryData.voltage}V | I: ${telemetryData.current}A | P: ${telemetryData.power}kW | Temp: ${telemetryData.temperature}°C --> ${statusText}`);
    } else {
      console.error('❌ Server từ chối:', result.message);
    }
  } catch (error) {
    console.error('❌ Lỗi kết nối Server (Hãy chắc chắn server Node.js đang chạy):', error.message);
  }
}, 2000);