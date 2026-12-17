# Triển khai trên Render

## Backend Web Service

Tạo Web Service từ repo backend nhánh `feat/admin-operations-settings`. Chọn Node 24 và dùng `npm ci` làm Build Command, `npm start` làm Start Command. Đặt Health Check Path là `/api/health`. Port dùng biến `PORT` Render cấp. Dùng dịch vụ chạy liên tục để các yêu cầu heartbeat và RFID không phải chờ máy chủ khởi động.

| Biến môi trường | Giá trị |
| --- | --- |
| `FIRESTORE_MODE` | `cloud` |
| `GCLOUD_PROJECT` | ID của dự án Firestore đã cấu hình cho backend |
| `GOOGLE_APPLICATION_CREDENTIALS` | `/etc/secrets/firebase-service-account.json` sau khi tải service account lên Render Secret Files |
| `JWT_SECRET` | Khóa riêng của môi trường triển khai |
| `EV_PUBLIC_DEPLOY` | `1` |
| `EV_INSTALL_DEVICE_API_URL` | `https://<backend>.onrender.com/api` |
| `EV_WEB_ORIGINS` | `https://<web>.onrender.com`, không kèm đường dẫn |

`EV_PUBLIC_DEPLOY=1` yêu cầu tên miền HTTPS cho ESP32 và tắt quảng bá mDNS. Đặt thông tin thanh toán trên Render khi bật nạp ví. SePay dùng `https://<backend>.onrender.com/api/payment/sepay/webhook`, MoMo dùng `https://<backend>.onrender.com/api/payment/momo/ipn` và trả về `https://<web>.onrender.com/app/`. Đối chiếu đủ quyền Firestore và mở `/api/stations` sau khi health check qua.

## Web Admin và App web

Tạo Render Static Site từ repo Admin nhánh `feat/admin-operations-settings`. Dùng Node 24, Publish Directory `dist`. Clone repo app nhánh `fix/charger-waiting-state` trong bước build và trỏ `EV_APP_DIR` tới thư mục vừa clone. Nếu repo app là private, thiết lập quyền đọc của hệ thống build trước.

```bash
git clone --depth 1 --branch fix/charger-waiting-state https://github.com/quocloc11/Do_ap_App.git /tmp/ev-render-app &&
npm --prefix /tmp/ev-render-app ci --legacy-peer-deps &&
npm ci &&
EV_APP_DIR=/tmp/ev-render-app npm run build:platform
```

Đặt `EV_PUBLIC_DEPLOY=1`, `VITE_API_URL=https://<backend>.onrender.com/api` và `EXPO_PUBLIC_API_URL=https://<backend>.onrender.com/api` trên Static Site. Hai biến API được đưa vào bản build. Tạo rewrite cho `/admin/*` đến `/index.html` và `/app/*` đến `/app/index.html` để tải lại các trang con. Đăng nhập và kiểm tra các URL `/admin/` và `/app/` sau khi xuất bản. App cài trên điện thoại cần build với cùng `EXPO_PUBLIC_API_URL`.

## ESP32

Nạp firmware có chuỗi PEM CA gốc tương ứng với chứng chỉ HTTPS, khai báo `EV_DEVICE_CA_CERT` trong `TelemetryConfig.h`. Trụ cần mạng truy cập được tên miền backend và NTP. Cấp mã ghép mới để cập nhật các trụ từng lưu API LAN. Khi ghép thành công, kiểm tra `[telemetry] ... HTTP 200`, mở một phiên và kết thúc trên tải thử. `192.168.4.1` là trang cài đặt tại chỗ do ESP32 phát khi ghép Wi-Fi.

## Kiểm tra giới hạn trước khi phục vụ thật

- Báo cáo đã phân trang theo kết quả và giữ tổng doanh thu trên cả kỳ lọc. Backend hiện vẫn tổng hợp từ toàn bộ bộ sưu tập giao dịch và tái sử dụng snapshot tối đa 10 giây. Với dữ liệu lớn, cần bảng doanh thu theo ngày có chỉ mục hoặc pipeline tổng hợp riêng để giới hạn lượt đọc.
- Đầu đọc USB tại quầy cần xuất đúng UID HEX và thứ tự byte của trụ. Trình duyệt nhận đầu đọc như bàn phím. Quyền cấp thẻ thuộc tài khoản Admin, vì vậy chỉ mở chức năng này cho nhân viên được giao nhiệm vụ.
- Gỡ trụ là ngừng sử dụng, thu hồi khóa thiết bị và giữ hồ sơ phiên. Trụ đã kích hoạt cần xác nhận relay đang ngắt và còn gửi heartbeat.

## Bật báo cáo doanh thu theo ngày

1. Triển khai backend mới với `EV_REVENUE_DAILY_INDEX=0` để các khoản thu mới tự cập nhật `RevenueDailyEntries` cùng giao dịch gốc. Báo cáo vẫn hoạt động trong thời gian chuyển đổi.
2. Trong backend mới, dùng cấu hình Firestore của đúng môi trường và chạy:
   ```bash
   node scripts/backfill-revenue-daily.js
   node scripts/backfill-revenue-daily.js --apply
   ```
   Lệnh đầu chỉ đọc và đếm. Lệnh thứ hai ghi lại lịch sử và có thể chạy lại khi bị gián đoạn. Mỗi giao dịch có doanh thu dùng một bản ghi cho mỗi ngày thực thu theo giờ Việt Nam. Đợt chạy đầu tiêu tốn lượt đọc lịch sử và lượt ghi chỉ mục.
3. Sau khi lệnh hoàn thành, đặt `EV_REVENUE_DAILY_INDEX=1` trên Render và triển khai lại backend. Khi dùng Firestore với cấu hình mặc định, trường `day` dùng chỉ mục đơn tự động. Trang Doanh thu mặc định mở 30 ngày gần nhất. Dữ liệu trong kỳ vẫn được nhóm theo phiên trước khi lọc khoảng tiền.
4. Đối chiếu một kỳ cũ và một kỳ có phiên mới để xác nhận tổng tiền, số phiên và phân nhóm theo trạm/trụ. Có thể trả biến về `0` để dùng báo cáo cũ khi cần đối chiếu.

## Cấp quyền cho nhân viên quầy

Tạo tài khoản riêng cho từng nhân viên qua màn hình đăng ký. Trong Admin, vào **Thẻ RFID → Quyền nhân viên quầy**, nhập email và chọn **Cấp quyền**. Nhân viên đăng nhập bằng tài khoản đó tại `/admin/login` và dùng đầu đọc USB tại quầy để cấp thẻ. Khu vực quầy cho phép xem danh sách thẻ, cấp thẻ, khóa và mở khóa. Khi thu hồi quyền, backend kiểm tra lại quyền trên mỗi yêu cầu quản lý thẻ.
