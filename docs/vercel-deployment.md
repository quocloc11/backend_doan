# Deploy backend Express trên Vercel

Import `quocloc11/backend_doan`, chọn preset **Express** và thư mục gốc `./`.
Giữ Build Command và Output Directory theo preset. Entry point Express là
`src/app.js`. Lệnh `npm start` tiếp tục dùng `src/server.js` trên máy local và Render.

Đặt Production Branch là `feat/admin-operations-settings` trong thiết lập
Production của project. Nếu màn hình import dùng `main`, chỉnh nhánh sau khi
tạo project rồi triển khai commit mới từ nhánh đích. Chỉ cấu hình credentials
cho môi trường Production.

| Biến | Giá trị |
| --- | --- |
| `FIRESTORE_MODE` | `cloud` |
| `GCLOUD_PROJECT` | `book-store-b31a1` |
| `EV_FIREBASE_SERVICE_ACCOUNT_JSON` | Toàn bộ JSON của service account thuộc project Firestore, đánh dấu Sensitive trong Vercel |
| `JWT_SECRET` | Khóa ngẫu nhiên mới của môi trường deploy, đánh dấu Sensitive |
| `EV_PUBLIC_DEPLOY` | `1` |
| `EV_INSTALL_DEVICE_API_URL` | `https://<domain-backend>/api` |
| `EV_WEB_ORIGINS` | `https://<domain-admin>` |
| `EV_REVENUE_DAILY_INDEX` | `0` cho đến khi backfill lịch sử |

Tạo khóa JWT bằng `node -p "require('node:crypto').randomBytes(32).toString('hex')"`.
Nếu domain mặc định khác tên dự kiến, cập nhật `EV_INSTALL_DEVICE_API_URL` bằng domain
production chính xác rồi redeploy. Kiểm tra `/api/health` và `/api/stations` trên
domain backend. Sau đó cập nhật rewrite `/api` trên Admin, hoặc đặt
`VITE_API_URL=https://<domain-backend>/api` và triển khai lại Admin. Giữ rewrite
SPA cho các đường dẫn như `/admin/login`.

Vercel chạy Express theo yêu cầu và có thể khởi động lạnh. Đo thời gian RFID
và kiểm tra heartbeat ổn định trước khi trỏ trụ đang chạy sang backend mới.
Quy trình backfill doanh thu nằm trong [hướng dẫn Render](render-deployment.md#bật-báo-cáo-doanh-thu-theo-ngày).
