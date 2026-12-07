# Rà soát vận hành đồ án EV Charge

Phạm vi gồm API, Admin, App và sketch EVChargeMonitor trên nhánh `feat/operations-review`. Dữ liệu led của trụ mô hình có thể tạo hóa đơn 0 ₫ theo đơn giá kWh. Số tiền thật được xác nhận qua callback, còn QR là yêu cầu thanh toán.

| Phần | Hành vi hiện có | Việc còn cần để triển khai thực tế |
| --- | --- | --- |
| Trạm và thiết bị | Danh sách trụ theo trạm, heartbeat, số đo, bảo trì và cảnh báo. Lệnh dừng đợi relay xác nhận. | Cần màn hình ghép trụ, luân chuyển khóa thiết bị, quy trình xử lý lỗi có lưu nhật ký và thử nghiệm mất mạng/mất nguồn trên thiết bị. |
| RFID và tài khoản | RFID gắn tài khoản, thiết bị xác thực riêng, phân quyền Admin/User. | UID RFID có thể bị sao chép. Cần quy trình cấp thẻ, thu hồi và xử lý tài khoản quên mật khẩu có xác minh. |
| Sạc và tính tiền | Relay và INA219 dùng cho mô hình. Backend chốt số tiền từ năng lượng đo và đơn giá đầu phiên. | Triển khai trạm xe thật cần xác nhận xe kết nối, thiết bị đo phù hợp, liên động an toàn và kiểm thử phần cứng. Hiển thị mức pin cần dữ liệu đáng tin cậy từ xe/BMS. |
| Thanh toán | QR phiên và nạp ví, đối soát theo mã/số tiền, kiểm soát callback gửi lại. | Phải cấu hình dịch vụ chuyển tiếp giao dịch và HTTPS. MoMo cần merchant riêng. Còn thiếu hết hạn yêu cầu nạp, hoàn tiền, sổ đối soát và quy trình xử lý lệch tiền. |
| Báo cáo | Tiền đã xác nhận tách khỏi nạp ví. Điện năng và doanh thu có bộ lọc ở Admin. | Cần phân trang, chỉ mục và giới hạn truy vấn cho bộ dữ liệu lớn, xuất báo cáo phục vụ đối soát. |
| Điều phối tải | Admin hiển thị số đo công suất từ các trụ có dữ liệu. | Điều phối tải thật cần ngân sách công suất, cơ chế phân bổ, tín hiệu điều khiển phù hợp và xác nhận thiết bị. |
| Triển khai | Backend dùng Cloud Firestore hiện có. Admin và App dùng cùng API. | Dùng endpoint HTTPS ổn định, sao lưu và thử phục hồi dữ liệu. ESP32 cần hỗ trợ thiết lập và kiểm tra chứng chỉ trước khi dùng HTTPS ngoài LAN. |

## Chạy thử

1. Đăng nhập Admin và mở danh sách trạm. Kiểm tra đơn giá, số trụ và nhãn cấu hình phiên RFID. Mở chi tiết một trạm và xác nhận mục Trạm và trụ sạc vẫn sáng trên thanh điều hướng.
2. Trong App, dùng tài khoản đã gắn RFID. Kết thúc phiên thử và mở Lịch sử. Đối chiếu năng lượng, số tiền và trạng thái thu với hóa đơn của backend. Hóa đơn tải nhỏ giữ số đo mWh kể cả khi tổng phí bằng 0.
3. Trong môi trường thử đã nối callback, tạo một giao dịch nạp ví. Quan sát trạng thái chờ, số dư và trạng thái đã xác nhận sau callback. Gửi lại cùng callback và kiểm tra số dư chỉ tăng một lần.
4. Kiểm tra TFT trên ESP32 sau khi cắm tải mô hình phù hợp. Xác nhận dừng phiên, relay ngắt và hóa đơn đúng trước khi triển khai tiếp.
