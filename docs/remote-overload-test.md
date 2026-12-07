# Kiểm thử mô phỏng quá tải từ xa

1. Giữ tải mô hình hoạt động bình thường. Mở một phiên trên trụ đã ghép ESP32 và đang dùng phiên v2.
2. Vào **Web Admin → Giám sát tải → Kiểm thử quá tải từ xa**, chọn đúng trụ, bấm **Chạy kiểm thử** và xác nhận. Backend chỉ nhận yêu cầu cho phiên đang sạc, trụ còn kết nối và đang báo relay đóng.
3. Quan sát **Kết quả gần đây**. Trạng thái ban đầu là **Chờ thiết bị xác nhận**. Khi thiết bị báo kết thúc phiên do lệnh từ xa và relay đã ngắt, kết quả đổi thành **Đã xác nhận relay ngắt**. Sau 30 giây chưa có phản hồi, giao diện hiển thị **Chưa xác nhận**. Kết quả tiếp tục cập nhật nếu thiết bị phản hồi muộn.
4. Mở **Cảnh báo thiết bị** để xem nhật ký mô phỏng. Trên App, mở chi tiết phiên của tài khoản dùng thẻ để xem thông báo kiểm thử và hóa đơn theo số điện đã đo.

Bài thử không tạo dòng điện quá tải. Thiết bị đang chạy luồng dừng từ xa v2 dùng giao thức hiện có. Lỗi quá dòng thật vẫn ghi cảnh báo riêng và khóa trụ theo cơ chế hiện tại. Chỉ thực hiện demo trên phiên thử đã thống nhất với người đang sử dụng trụ.
