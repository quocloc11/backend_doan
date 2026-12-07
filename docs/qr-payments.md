# Thanh toán VietQR cho phiên sạc và nạp ví trên Cloud

Backend chốt tiền từ số kWh do thiết bị báo khi đã xác nhận relay ngắt. Với chế độ `qr`, App và TFT hiển thị cùng số tiền, tài khoản nhận và mã chuyển khoản của phiên, lấy từ backend. Phiên có tổng phí 0 VNĐ hoặc đã thanh toán sẽ không hiện QR. Chế độ `wallet` tiếp tục thu từ ví và chỉ cung cấp QR cho phần còn thiếu khi đã cấu hình VietQR.

## Cấu hình

1. Cập nhật backend và App lên nhánh `feat/live-charge-checkout` và chạy `npm.cmd ci` trong backend. Build lại bản web chung nếu đang dùng App trên web.
2. Trong `.env` của backend, đặt `EV_QR_BANK` là BIN NAPAS sáu chữ số của ngân hàng nhận (ví dụ MB là `970422`), `EV_QR_ACCOUNT` là số tài khoản nhận và `EV_QR_WEBHOOK_TOKEN` là bí mật ngẫu nhiên ít nhất 32 ký tự. Nếu cần tạo token, chạy `node.exe -p "require('node:crypto').randomBytes(32).toString('hex')"` và lưu kết quả ở backend và hệ thống chuyển tiếp callback. Khởi động lại backend sau khi đổi `.env`.
3. Đặt `EV_SESSION_PAYMENT_MODE=qr` để thu qua QR khi kết thúc phiên. Chế độ này không yêu cầu nạp số dư trước, nhưng vẫn yêu cầu thẻ RFID hợp lệ và tài khoản không có phiên chưa thanh toán.
4. Đặt `EV_WALLET_TOPUP_ENABLED=true` để bật form VietQR nạp ví trên Cloud Firestore khi callback nạp ví đã được cấu hình. Nạp ví trên Cloud dùng chuyển khoản vào tài khoản nhận đã cấu hình.
5. Nạp sketch `EVChargeMonitor` mới cho từng ESP32, dùng ID Cloud và khóa riêng. Xác nhận heartbeat hoạt động và trạm đã được thử nghiệm luồng thiết bị v2. Sau đó mới sử dụng `deviceProtocol: "v2"` trên trạm, `monitoringOnly: false` trên trụ và `#define ENABLE_BACKEND_SESSIONS 1` trong `TelemetryConfig.h` để tạo phiên từ RFID.

## Callback xác nhận tiền

Cấu hình cổng chuyển tiếp phía máy chủ để xác minh giao dịch vào đúng tài khoản, bảo toàn mã giao dịch duy nhất từ ngân hàng và gọi API qua HTTPS. Cả hai endpoint dùng header `Authorization: Bearer <EV_QR_WEBHOOK_TOKEN>` và JSON `{ "code": "...", "amount": 2000, "reference": "ma-giao-dich-ngan-hang" }`. Không đưa token vào App hoặc ESP32.

| Khoản thu | Endpoint | Giá trị `code` |
| --- | --- | --- |
| Phí phiên sạc | `POST /api/payment/session-webhook` | Mã chuyển khoản nguyên vẹn bắt đầu bằng `EV` |
| Nạp ví | `POST /api/payment/topup-webhook` | Mã chuyển khoản nguyên vẹn bắt đầu bằng `NAP` |

Hệ thống chuyển tiếp cần gửi đúng số tiền VND nguyên và dùng cùng `reference` khi gửi lại cùng một giao dịch. Hai callback dùng chung kho mã giao dịch đã xử lý. Webhook nạp ví cũ vẫn dành cho Emulator. Khi chưa nối callback xác thực, việc quét QR hoặc chuyển khoản không làm App tự báo đã thu tiền.

## Kiểm tra

- Đăng nhập App bằng tài khoản đã liên kết RFID và mở chi tiết trạm. Quẹt thẻ hợp lệ tại trụ v2 để bắt đầu. Khi tìm thấy phiên của tài khoản đang đăng nhập, App mở màn hình phiên để hiển thị điện áp, dòng điện, công suất, điện năng và phí tạm tính. Phần cứng hiện dùng INA219, chưa có dữ liệu mức pin từ xe hoặc BMS.
- Giữ màn hình phiên mở và quẹt lại cùng thẻ để dừng. Backend chốt phiên sau khi relay ngắt. App tự chuyển sang hóa đơn và TFT hiển thị hóa đơn. So sánh thời gian, kWh, công suất trung bình, tổng tiền và nội dung VietQR. Tải mô hình có thể tiêu thụ quá ít để phát sinh phí nguyên VNĐ, trường hợp đó hiển thị hóa đơn 0 đồng.
- VietQR dùng tài khoản ngân hàng nhận. Muốn cung cấp lựa chọn MoMo riêng, cần tích hợp tài khoản merchant và callback của MoMo.
- Trong App → Ví, tạo yêu cầu từ 10.000 VNĐ. Kiểm tra QR, số tiền và nội dung chuyển khoản. Với dữ liệu thử, kiểm tra callback hợp lệ cộng số dư một lần và thử lại cùng callback để đối chiếu.
