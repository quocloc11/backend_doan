# Dùng Cloud Firestore của đồ án

Web Admin, App và ESP32 gọi API backend. Firebase Admin SDK chạy ở backend và trỏ đến database `(default)` của project `book-store-b31a1`. Các tài khoản emulator thuộc dữ liệu thử cục bộ. Hãy dùng tài khoản trong `Users` của project thật khi chuyển môi trường.

## Khởi động trên Windows bằng Git Bash

Từ thư mục backend, cài gói bằng `npm.cmd ci`. Tạo `.env` từ `.env.example` nếu chưa có. Nếu đã có `.env`, cập nhật từng dòng cấu hình và giữ các giá trị cần thiết khác. Xóa dòng `FIRESTORE_EMULATOR_HOST` trong `.env` và `.env.local` nếu có. Tạo JWT secret một lần trên máy và lưu vào `.env`.

```bash
node.exe -p "require('node:crypto').randomBytes(32).toString('hex')"
```

Backend hỗ trợ Application Default Credentials hoặc tệp service account thuộc đúng project. Với tệp JSON, lưu ngoài repo và chỉ dùng ở backend. Kiểm tra project ID trong Firebase Console → Project settings → General và dùng tài khoản dịch vụ có quyền Firestore phù hợp. Chạy các lệnh sau sau khi thay đường dẫn tệp.

```bash
cd /d/App_Do_An/EVChargaBackEnd
unset FIRESTORE_EMULATOR_HOST
export FIRESTORE_MODE=cloud
export GCLOUD_PROJECT=book-store-b31a1
export GOOGLE_APPLICATION_CREDENTIALS='D:/private/book-store-b31a1-service-account.json'
npm.cmd run audit:firestore && npm.cmd start
```

Lệnh audit chỉ đọc, đếm tài liệu trong từng collection và kiểm tra tối đa 100 tài liệu mỗi collection có quy tắc kiểm tra. `invalidInSample` là số bản ghi thiếu trường hoặc sai kiểu trong mẫu. Kết quả chỉ in số lượng. Số 0 ở một collection có thể nghĩa là collection chưa được tạo. Quét bằng một danh tính chỉ đọc nếu đang đánh giá dữ liệu trước khi cấp quyền ghi cho backend.

## Các trường dữ liệu

| Collection | Trường và kiểu dữ liệu |
| --- | --- |
| `Users/{userId}` | `email`, `full_name`, `phone` là string. `password` là bcrypt hash dạng string. `role` là `user` hoặc `admin`. `wallet_balance` là số nguyên VNĐ. `created_at` là timestamp nếu có. Mảng cũ `rfid_cards` có thể chứa `card_id`, `vehicle_name`, `connector` dạng string và `isDefault` dạng boolean. |
| `Stations/{stationId}` | `name`, `location`, `status` là string. `latitude`, `longitude` là number. `price_per_kwh` là số nguyên VNĐ/kWh. Giữ các trường cũ `total_slots`, `available_slots`, `hardware_id`, `max_power_kw`, `connector_type` nếu có. `deviceProtocol: "v2"` dùng cho trạm đã kiểm thử luồng phiên qua thiết bị. |
| `Chargers/{chargerId}` | `stationId` là ID document thật trong `Stations`. `code` là mã trụ, ví dụ `TRU_01`. `status` là string và `updatedAt` là timestamp. Khi liên kết ESP32 thêm `deviceManaged` và `monitoringOnly` dạng boolean, `deviceKeyHash` là SHA-256 hex dạng string. Backend ghi `lastSeenAt`, `relayClosed`, `voltage` (V), `current` (A), `powerW` (W) và `temperature` (°C nếu có). |
| `Rfids/{id}` | `rfid_uid` là UID đọc thực tế từ ESP32, lưu uppercase và duy nhất. `user_id` là ID document thật trong `Users`. `locked` là boolean. Có thể có `vehicle_name`, `created_at`. |
| `ChargingSessions/{sessionId}` | Backend ghi `stationId`, `chargerId`, `userId`, `status`, `authorizedAt`, `startedAt`, `endedAt`, `updatedAt`, `elapsedSec`, `energyKwh`, `pricePerKwh`, thông tin kết thúc và thanh toán. |
| `Transactions/{id}` | `user_id`, `station_id`, `charger_id`, `session_id` theo loại giao dịch và dữ liệu có sẵn. `transaction_type` là `charging` hoặc `topup`. `cost`, `amount`, `settled_amount` là số nguyên VNĐ theo từng loại. `settlement_status`, `date`, `created_at`, `payment_confirmed_at` dùng cho báo cáo. |
| `LiveTelemetry`, `ErrorLogs` | Dữ liệu cũ được giữ để đối chiếu. Telemetry đời mới lấy từ `Chargers`. Cảnh báo mới đi vào `DeviceAlerts`. |
| `DeviceAlerts`, `ChargingUserLocks`, `PaymentReceipts` | Collection nội bộ do backend ghi theo luồng thực tế. Không tự tạo bản ghi bằng tay. |

## Đối chiếu dữ liệu trước khi cho sạc thật

1. Dùng Web Admin mở danh sách trạm và đối chiếu ID trạm đang có với Firestore. Kiểm tra riêng tài khoản cũ thiếu bcrypt hash hợp lệ. Đặt lại mật khẩu trên đúng document bằng quy trình được xác minh, giữ ID và số dư hiện có. `role` thiếu được xử lý như `user`.
2. Tạo hai trụ dưới trạm thật trên Web Admin nếu chưa có. Đọc ID bằng `GET /api/chargers?stationId=<id>`. Với từng trụ, tạo khóa riêng, lưu hash vào document và cấu hình khóa gốc cùng ID Cloud vào `TelemetryConfig.h`. Giữ `monitoringOnly: true` lúc kiểm tra cập nhật và so sánh số đo trên Admin.
3. Đối chiếu UID RFID đọc từ đầu đọc với chủ thẻ trước khi liên kết. `rfid_cards[].card_id` cũ vẫn xuất hiện ở hồ sơ App. Chỉ UID đã xác minh trong `Rfids` được phép xác thực phiên v2. Chỉ bật giao thức v2 và tắt chế độ giám sát sau khi kiểm tra đầy đủ đơn giá, liên kết thẻ, số dư có nguồn gốc tin cậy và an toàn phần cứng.
4. Giao dịch cũ được phân loại trong báo cáo khi đủ thông tin. Chỉ số tiền sạc đã xác nhận được tính doanh thu. Các giao dịch thiếu bằng chứng quyết toán cần đối chiếu trước khi bổ sung trường. Không sao chép số dư, phiên sạc hay lịch sử mẫu từ emulator.
5. Cloud tạm chặn nạp ví cũ cùng webhook cũ chưa xác thực và các API Start/Stop/RFID không có xác thực thiết bị. Phiên v2 dùng cơ chế hiện tại. Tiếp tục cấu hình thanh toán QR sau khi hoàn tất chuyển dữ liệu.

## Web Admin và App trên cùng địa chỉ

Trong Git Bash, dùng bản App có cùng nhánh với backend. Bản Admin ở nhánh `feat/session-receipts-and-revenue` và dùng chung API. Nếu đường dẫn khác, thay bằng thư mục thật. Thay IPv4 Wi-Fi nếu máy đổi mạng.

```bash
cd /d/App_Do_An/EVChargeApp
npm.cmd ci --legacy-peer-deps
cd /d/Web_Admin_doAn/ev-admin-web
npm.cmd ci
export EV_APP_DIR='D:/App_Do_An/EVChargeApp'
export VITE_API_URL='http://192.168.1.13:5000/api'
export EXPO_PUBLIC_API_URL="$VITE_API_URL"
npm.cmd run build:platform &&
  npm.cmd run preview -- --host 0.0.0.0 --port 4173 --strictPort
```

Mở `http://192.168.1.13:4173/admin/` hoặc `http://192.168.1.13:4173/app/` trên máy cùng mạng. Để xác nhận nguồn dữ liệu, đối chiếu ID trả về từ `GET /api/stations` với document trong Cloud Firestore.
