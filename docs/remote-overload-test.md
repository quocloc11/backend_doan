# Kiểm thử mô phỏng quá tải từ xa

1. Giữ tải mô hình hoạt động bình thường. Mở một phiên trên trụ đã ghép ESP32 và đang dùng phiên v2.
2. Vào **Web Admin → Giám sát tải → Kiểm thử quá tải từ xa**, chọn đúng trụ, bấm **Chạy kiểm thử** và xác nhận. Backend chỉ nhận yêu cầu cho phiên đang sạc, trụ còn kết nối và đang báo relay đóng.
3. Quan sát **Kết quả gần đây**. Trạng thái ban đầu là **Chờ thiết bị xác nhận**. Khi thiết bị báo kết thúc phiên do lệnh từ xa và relay đã ngắt, kết quả đổi thành **Đã xác nhận relay ngắt**. Sau 30 giây chưa có phản hồi, giao diện hiển thị **Chưa xác nhận**. Kết quả tiếp tục cập nhật nếu thiết bị phản hồi muộn.
4. Mở **Cảnh báo thiết bị** để xem nhật ký mô phỏng. Trên App, mở chi tiết phiên của tài khoản dùng thẻ để xem thông báo kiểm thử và hóa đơn theo số điện đã đo.

Bài thử không tạo dòng điện quá tải. Thiết bị đang chạy luồng dừng từ xa v2 dùng giao thức hiện có. Lỗi quá dòng thật vẫn ghi cảnh báo riêng và khóa trụ theo cơ chế hiện tại. Chỉ thực hiện demo trên phiên thử đã thống nhất với người đang sử dụng trụ.

## Kiểm tra ngắt tại trụ bằng dòng LED

Firmware kiểm tra độ lớn dòng đo ngay tại ESP32, kể cả không có Wi-Fi. Ngưỡng mặc định của sketch mô hình là 500 mA. Trụ ra lệnh ngắt khi chạm ngưỡng hoặc không đọc được INA219. Firmware chặn mở phiên mới trong lần chạy đó. Khi backend nhận sự kiện của phiên v2, trạng thái lỗi cũng được lưu trên backend.

Trong bài thử cô lập với LED khoảng 5 mA, có thể đặt tạm `#define EV_BENCH_TRIP_MA 4.0f` trong `TelemetryConfig.h` của trụ thử rồi Verify và Upload. Giá trị này chỉ hạ ngưỡng để kiểm tra nhánh ngắt bằng dòng LED hiện tại. Quẹt thẻ khi trụ thử đã sẵn sàng; TFT và Serial Monitor sẽ báo quá dòng nếu dòng đo chạm 4 mA. Giữ ngắt tải sau bài thử, bỏ dòng cấu hình ngưỡng thử và nạp lại. Kiểm tra nguyên nhân và trạng thái relay trước khi đưa trụ ra khỏi trạng thái lỗi.

Relay báo ngắt theo trạng thái điều khiển của firmware. Muốn xác nhận tiếp điểm đã mở cần phản hồi độc lập từ mạch. Mạch công suất thật cần bảo vệ quá dòng độc lập bằng phần cứng phù hợp với tải và dây dẫn.
