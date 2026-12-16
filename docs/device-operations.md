# Chạy thử vận hành EV Charge

## 1. Backend và tài khoản thử

- Dùng Node.js 22 trở lên. Trong `backend_doan`, chạy `npm ci`.
- Cài Java 21 và Firebase CLI tương thích với Node.js. Mở terminal thứ nhất trong repo Backend, khởi chạy emulator cục bộ với ID thử nghiệm và cấu hình riêng:

```sh
npx --yes firebase-tools@15 emulators:start --only firestore --project demo-ev-charge --config firebase.demo.json
```

- Trong terminal backend thứ hai, đặt các biến thử nghiệm trước khi seed và chạy. Các biến này ưu tiên hơn `.env`. Dùng cổng 5000 khi backend Cloud đã dừng.

```sh
export FIRESTORE_MODE=emulator
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export GCLOUD_PROJECT=demo-ev-charge
export PORT=5000
export EV_SESSION_PAYMENT_MODE=wallet
export EV_WALLET_TOPUP_ENABLED=false
export JWT_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
npm run seed:accounts
npm run audit:firestore
npm start
```

Kiểm tra kết quả audit có `mode: "emulator"` và `projectId: "demo-ev-charge"`. Đăng xuất phiên Cloud trên Admin/App rồi đăng nhập bằng tài khoản seed. Tạo trạm, ghép trụ mới và liên kết UID RFID thật bằng Admin. Dùng ESP32 thử nghiệm riêng để tránh thay đổi danh tính thiết bị Cloud. Khi dừng Emulator và khởi động lại bằng lệnh trên, dữ liệu thử bắt đầu trống vì lệnh không dùng tùy chọn nhập/xuất. Dừng backend thử trước khi dừng Emulator.

Seed in thông tin mẫu cho `admin@example.test` và `user@example.test`. User có 50.000 đ và thẻ `DEMO-RFID-01`. Lưu lại mật khẩu trong lần chạy đầu. Khi kiểm tra lại tài khoản đã seed, cung cấp mật khẩu mẫu đúng qua `SEED_ADMIN_PASSWORD` và `SEED_USER_PASSWORD`. Script kiểm tra hash và không ghi đè hồ sơ cũ. Chỉ dùng script với emulator. Để thử trên Firestore thật, cấu hình service account và JWT như triển khai hiện tại, đăng ký tài khoản bằng API, sau đó cấp vai trò Admin từ console tin cậy. Không tải khóa service account lên GitHub.

## 2. Web và điện thoại

1. Trong `admin_EV`, chạy `npm ci`, chép `.env.example` thành `.env.local`, điền `VITE_API_URL`, rồi chạy `npm run dev`. Dùng `http://localhost:5000/api` nếu browser chạy trên máy backend.
2. Mở `/` cho người dùng, `/admin` cho quản trị. Tài khoản User bị từ chối tại `/admin/login`. Web User có danh sách trạm, phiên cá nhân, ví và lịch sử. Dùng môi trường thanh toán thử cho luồng QR vì cấu hình cổng cũ có thể tạo mã chuyển khoản thật.
3. Trong `Do_ap_App`, chạy `npm ci --legacy-peer-deps` và chép `.env.example` thành `.env`. Đặt `EXPO_PUBLIC_API_URL=http://<IPv4-LAN-của-máy-backend>:5000/api`. Điện thoại và máy backend phải cùng mạng hoặc có tuyến truy cập được. Chạy `npx expo start --lan` và mở dự án bằng Expo Go tương thích SDK. Khởi động lại Metro nếu đổi URL.
4. Các URL cũ `VITE_API_BASE_URL` và `EXPO_PUBLIC_API_BASE_URL` vẫn được hỗ trợ khi biến mới chưa đặt. Sử dụng HTTPS khi triển khai qua mạng ngoài môi trường thử.

## 3. Đăng ký một trạm để thử giao thức thiết bị

Tạo document thử `Stations/demo-station` với `name`, `status: "Active"`, `price_per_kwh: 4000` và `deviceProtocol: "v2"`. Tạo `Chargers/demo-charger` với `stationId: "demo-station"`, `code: "01"`, `status: "unknown"`, `deviceManaged: true` và `deviceKeyHash` là SHA-256 hex của khóa ngẫu nhiên riêng của trụ. Sinh khóa ngẫu nhiên 32 byte và lưu trên thiết bị; Firestore chỉ cần hash. Không bật cờ `deviceProtocol: "v2"` trên trạm đang dùng firmware cũ.

| Yêu cầu thiết bị | Body JSON | Kết quả |
| --- | --- | --- |
| `POST /api/device/chargers/demo-charger/heartbeat` | `{"relayClosed":false,"voltage":220,"current":0,"temperature":30}` | Ghi `lastSeenAt` theo giờ server. Phản hồi có `sessionId` và `stopRequested`. Với trụ lỗi, heartbeat không tự xóa trạng thái lỗi. |
| `POST /api/device/chargers/demo-charger/start` | `{"rfidUid":"DEMO-RFID-01"}` | HTTP 201 và `data.sessionId` khi trụ khỏe, relay đang ngắt, thẻ chưa khóa, ví đủ 10.000 đ và tài khoản chưa có phiên. |
| `POST /api/device/chargers/demo-charger/sessions/<sessionId>/stop` | `{"relayClosed":false,"energyKwh":1.5,"reason":"user_stop"}` | Chốt phiên và trừ ví một lần. Mã lý do khác gồm `admin_remote`, `overcurrent`, `overtemperature`, `emergency`. Gửi thêm `voltage/current/temperature` khi có. |
| `POST /api/device/chargers/demo-charger/alerts/<eventId>` | `{"relayClosed":false,"reason":"overtemperature","temperature":80}` | Ghi sự cố ngoài phiên, với mã sự kiện do thiết bị cấp và giữ nguyên khi retry. Sự cố trong phiên đi qua endpoint Stop. |

Gửi `Authorization: Bearer <khóa-thiết-bị>` trên các yêu cầu trên. Dùng dữ liệu mô phỏng hoặc tải thử đã cô lập để kiểm tra giao thức. Bên firmware phải duy trì bảo vệ quá dòng/quá nhiệt cục bộ và xử lý lỗi mạng theo thiết kế phần cứng. Backend chỉ cấp quyền phiên và nhận xác nhận. Heartbeat phản hồi **yêu cầu** dừng, firmware phải ngắt tại chỗ rồi gửi bản tin Stop với kWh của phiên và relay xác nhận đã ngắt. Khi phản hồi Start bị mất, heartbeat trả mã phiên còn mở. Thiết bị cần khôi phục phiên đó hoặc gửi Stop với điện năng đã đo để giải phóng khóa trước khi thử tiếp.

## 4. Các ca kiểm tra

1. Gửi login thiếu email hoặc mật khẩu. Kỳ vọng 400. Thử tài khoản cũ thiếu hash và kiểm tra 401 có thông báo đặt lại mật khẩu.
2. Gửi heartbeat khi relay ngắt, rồi ngừng gửi trên 30 giây. Kiểm tra API và chờ tối đa một chu kỳ polling trên UI. Trụ hiển thị **Mất kết nối thiết bị**, relay **chưa rõ**. Một heartbeat mới sẽ cập nhật lại trạng thái.
3. Đặt ví còn 9.999 đ hoặc khóa thẻ ở `/admin/users`, thử Start và xác nhận bị từ chối. Mở khóa, bật bảo trì ở trang chi tiết trạm và thử lại. Với hai trụ đã sẵn sàng, Start trên trụ thứ hai bằng thẻ cùng chủ khi trụ thứ nhất có phiên phải trả 409.
4. Mở phiên, thử nút Remote Stop rồi hủy hộp thoại. Xác nhận chưa gửi yêu cầu. Bấm lại và đồng ý. Kiểm tra UI hiển thị đang chờ và ví chưa trừ. Gửi heartbeat, kiểm tra `stopRequested: true`, rồi mô phỏng thiết bị xác nhận Stop. Gửi cùng Stop thêm một lần; chỉ có một giao dịch và một lần đổi số dư.
5. Thử Stop với `reason: "overcurrent"` và thông số V/A/°C. Mở cảnh báo ở trang chi tiết trạm hoặc `/admin/errors`. Kiểm tra trụ vẫn báo lỗi sau heartbeat. Reset lỗi phải theo quy trình kiểm tra thiết bị.
6. Đổi đơn giá ở `/admin/stations`. Kiểm tra phiên đã bắt đầu dùng giá đã chốt tại Start còn phiên mới dùng giá mới. Vào `/admin/billing` và thử lọc theo số tiền đã trừ; xác nhận giao dịch nạp ví vẫn ở nhóm riêng.

## 5. Lệnh kiểm thử và phạm vi tương thích

- Backend `node --test`.
- Web `npm run lint` và `npm run build`.
- Mobile `npm run build` xuất bundle Android/iOS, không sinh APK/IPA.

Firmware cũ giữ đường dẫn và cách vận hành cũ trên trạm chưa chuyển giao thức. Khóa phiên và idempotency áp dụng cho giao thức v2 có `sessionId`. Trạm v2 không đi qua thanh toán Stop cũ. Màn hình mô phỏng legacy trên App giữ đường dẫn thanh toán hiện tại. Các route legacy còn lệch giữa App và backend trong checkout này, nên tránh dùng phiên mô phỏng để thu tiền thật. Webhook cũ và quy tắc báo cáo doanh thu Bước 5 được giữ lại.

## Danh mục trụ và báo cáo vận hành

- Mỗi dòng trong /admin/stations là một trạm. Số trụ được đếm từ Chargers theo stationId. Mở chi tiết trạm để thêm mã trụ và xem phiên của từng trụ. API tạo một hồ sơ trụ ở trạng thái chưa xác định. Việc cấp khóa và ghép ESP32 vẫn theo quy trình đăng ký thiết bị bên trên.
- Tổng quan đọc GET /api/admin/energy-report với days=7, 30 hoặc 90, tùy chọn stationId và chargerId. Kết quả tính điện năng phiên đã kết thúc có số đo theo ngày kết thúc tại Việt Nam, từ đầu ngày đầu tiên đến hiện tại.
- /admin/billing chỉ hiển thị doanh thu thực thu của giao dịch sạc đã xác nhận. Bộ lọc tối thiểu và tối đa được áp dụng cho từng giao dịch trước khi cộng tổng. /admin/transactions hiển thị lịch sử gồm nạp ví và các giao dịch chưa xác nhận.
- Một bản build Vite phục vụ User ở / và Admin ở /admin. Khi triển khai web tĩnh, cấu hình máy chủ trả index.html cho các đường dẫn giao diện để mở trực tiếp /admin và /admin/stations. Bản Expo vẫn phục vụ người dùng trên Android và iOS, dùng chung backend.

## Trình duyệt dùng API cùng tên miền

Admin và bản Expo web của `build:platform` mặc định gọi `/api` trên cùng tên miền. Vite chuyển tiếp `/api` sang cổng backend 5000 khi chạy dev hoặc preview. Trên môi trường triển khai, reverse proxy HTTPS cần phục vụ thư mục `dist`, chuyển `/api/*` tới backend, và có fallback SPA cho `/admin/*` cùng `/app/*`. Không nhúng localhost vào bản web cho khách truy cập.

Ứng dụng native dùng `EXPO_PUBLIC_API_URL` khi build để chọn điểm vào API công khai. Dùng URL HTTPS cố định cho bản phát hành; mDNS `ev-charge.local` là cấu hình LAN của bản demo. Firmware ESP32 hiện tại dùng HTTP trong mạng thử nghiệm, cần triển khai và kiểm chứng TLS trước khi đưa thiết bị ra mạng ngoài.

## Kiểm tra kết nối ESP32 trước khi triển khai HTTPS

- Khi quẹt RFID, ESP32 gọi trực tiếp API backend. Điện thoại tham gia luồng cấu hình Wi-Fi hoặc xem app.
- Trên máy chạy backend, mở `http://127.0.0.1:5000/api/health` để kiểm tra HTTP, sau đó mở `/api/stations` để kiểm tra đọc Firestore.
- Trên Serial Monitor 115200, dòng `[wifi]` cho biết IP của trụ và API đang lưu. `[lan]` là lỗi tìm tên mDNS. `[http]` in lỗi kết nối của thư viện HTTP. `[telemetry] ... HTTP 200` là backend đã nhận heartbeat. Sau khi quẹt, `[session-start] HTTP 201` là backend đã cho phép bắt đầu phiên.
- Trong môi trường HTTPS, đặt `EV_INSTALL_DEVICE_API_URL=https://<tên-miền-api>/api` trên backend. App web và Admin dùng `/api` khi máy chủ web chuyển tiếp đường dẫn đó đến backend. Khi tách tên miền, dùng `VITE_API_URL` cho Admin và `EXPO_PUBLIC_API_URL` cho app. App điện thoại cần `EXPO_PUBLIC_API_URL` trỏ tới API HTTPS.
- Firmware HTTPS cần CA được cấu hình qua `EV_DEVICE_CA_CERT` và truy cập NTP. Trụ đã lưu API nội bộ cần nhận cấu hình mới khi đổi tên miền. `192.168.4.1` là địa chỉ điểm phát cấu hình của từng ESP32. Các webhook thanh toán dùng địa chỉ HTTPS công khai của backend.
