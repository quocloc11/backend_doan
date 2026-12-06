# ESP32 · Gửi số đo thật lên Web

Sketch này dựa trên bản Arduino của trụ đồ án. Tác vụ Wi-Fi/HTTP nhận bản sao số đo từ vòng lặp chính. Nó không điều khiển GPIO, không xử lý lệnh Remote Stop và không tạo phiên tính tiền trên backend. Trường relay phản ánh trạng thái do firmware điều khiển; mạch không có phản hồi độc lập từ tiếp điểm.

1. Dùng backend ở nhánh cùng tên, Firestore Emulator đang chạy và một hồ sơ trụ đã tạo bằng Web Admin.
2. Trong document Chargers của trụ, đặt ba trường kiểu chính xác: `deviceManaged` boolean true, `monitoringOnly` boolean true, và `deviceKeyHash` string chứa SHA-256 hex của khóa thiết bị. Giữ nguyên ID và stationId. Chế độ này dùng riêng cho trụ đang chạy logic RFID tại chỗ.
3. Chép TelemetryConfig.example.h thành TelemetryConfig.h trong cùng thư mục. Điền Wi-Fi, IP LAN của máy backend, ID document của đúng trụ và khóa thiết bị gốc. Bản ví dụ đã điền IP và ID TRU_01 của buổi thử. Dùng khóa riêng và ID riêng cho TRU_02. TelemetryConfig.h bị Git bỏ qua.
4. Giữ bản sketch cũ để có thể nạp lại. Mở EVChargeMonitor.ino trong Arduino IDE, dùng đúng board và bộ thư viện của sketch cũ. Dùng Verify trước. Thử trụ không cắm tải, relay ngắt, sau đó nạp khi kiểm tra mạch an toàn. Serial Monitor tốc độ 115200 sẽ báo [telemetry] ... HTTP 200 khi nhận thành công.
5. Mở Admin > Trạm và trụ sạc > Quản lý trụ. Trang hiển thị điện áp V và dòng điện A đọc từ INA219. Nếu INA219 không hoạt động, bản tin chỉ gửi trạng thái relay. HTTP 401 yêu cầu kiểm tra ID, khóa và hash. Nếu không có HTTP 200, kiểm tra ESP32 dùng Wi-Fi 2.4 GHz và truy cập được máy backend. Dùng HTTP này trong LAN thử nghiệm.

Các giá trị có thể hiển thị 0 hoặc gần 0 khi không có nguồn đo tại INA219 hoặc không có tải. Không dùng số đo để kết luận tiếp điểm relay đã ngắt cơ học. Phần này chưa nối ví, doanh thu hay phiên v2.
