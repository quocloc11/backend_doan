# Hợp đồng sạc hiện tại và mô hình chuyển tiếp

Tài liệu ghi nhận hành vi đọc từ mã nguồn. Firmware và hệ thống thanh toán thật chưa được kiểm thử trong đợt này.

## RFID và tín hiệu phần cứng

| Endpoint | Đầu vào | Phản hồi và tác động hiện tại |
| --- | --- | --- |
| `POST /api/station/rfid-scan` | `rfidUid`, `stationId`. Controller chỉ bắt buộc UID. | Tra `Rfids.rfid_uid`, sau đó tra thẻ trong `Users.rfid_cards` hoặc `rfidCards`. Kiểm tra số dư tối thiểu 10.000 VND. HTTP 200 trả `allowed: true`, `userId`, `userName`, `balance`, `message`. HTTP 400 khi thiếu UID hoặc số dư thấp, 404 khi thiếu thẻ hoặc chủ thẻ. Không tạo phiên sạc. |
| `POST /api/payment/rfid/verify` | Cùng payload và yêu cầu Bearer JWT. | Dùng chung controller với `rfid-scan`. |
| `POST /api/station/bind` | `userId`, `rfidUid`. | Kiểm tra trùng trong `Rfids` và lưu UID viết hoa. HTTP 200 trả `success`, `message`. HTTP 400 khi thiếu trường hoặc phát hiện thẻ đã liên kết. |
| `POST /api/station/start` | `stationId`. | Ghi merge vào `Stations/{stationId}` với `status: charging` và `start_time`. HTTP 200 trả `success`, `message`. |
| `POST /api/station/stop` | `stationId`, `totalSeconds`. | Ghi merge vào `Stations/{stationId}` với `status: completed`, `last_total_seconds`, `end_time`. HTTP 200 trả `success`, `message`. Không ghi giao dịch sạc. |

Router `/api/station` hiện không gắn middleware JWT. Start/Stop chưa kiểm tra quan hệ với lần quẹt thẻ, chưa cấp `sessionId` và có thể cập nhật lại thời điểm khi thiết bị gửi lặp. `simulate_esp32.js` gửi đến `/api/telemetry`, nhưng `src/server.js` chưa mount route đó. Trạng thái relay hoặc bảo vệ quá dòng trên phần cứng chưa thể xác nhận từ mã nguồn này.

## Thanh toán phiên và nạp ví

| Endpoint | Đầu vào | Phản hồi và tác động hiện tại |
| --- | --- | --- |
| `POST /api/stop` | `user_id`, `station_id`, `energy_kwh`, `duration_min`, `cost`, `card_id`. | Ghi `Transactions` với `status: completed` và `date`, rồi đọc và cập nhật số dư `Users`. Có dự phòng User `U001`. HTTP 200 trả `success`, `transactionId`, `message`. Route này chưa gắn JWT. Ghi giao dịch và cập nhật ví là hai thao tác riêng. |
| `POST /api/payment/create-topup-url` | Bearer JWT và body `amount`, `userId`, `paymentMethod` (mặc định `bank_qr`). | Lấy User từ body, tạo giao dịch `pending` với `amount`, `created_at` và mã chuyển khoản. HTTP 200 trả `success`, `message`, `transactionId`, `transferContent`, `qrCodeUrl`, `amount`. |
| `POST /api/payment/webhook` | `content`, `transferAmount`. | Tìm giao dịch `pending` theo mã trong nội dung và kiểm tra số tiền nhận so với số yêu cầu. Cập nhật `status: success`, `updated_at` rồi cộng ví bằng số tiền yêu cầu trong giao dịch. Hai lần ghi riêng. HTTP 200 trả `success`, `message`. HTTP 400 khi thiếu trường hoặc thiếu tiền, 404 khi không tìm thấy mã hoặc giao dịch chờ. Router hiện chưa xác minh chữ ký webhook. |

### Các điểm lệch cần giữ trong kiểm thử hồi quy

- Mobile gọi `POST /api/charging/stop`. Backend hiện mount thanh toán phiên ở `POST /api/stop`. Stop phần cứng ở `POST /api/station/stop`.
- Trạm cũ dùng `Active`, `Maintenance`, `Damaged`, `Overloaded`, trong khi Start/Stop ghi `charging`, `completed` vào cùng trường. Home của app đổi chữ thường, còn chi tiết trạm đọc qua AppContext với giá trị gốc.
- Phiên hoàn tất của app, tín hiệu dừng của thiết bị và giao dịch sạc đã ghi đều có thể dùng chữ `completed`, nhưng ý nghĩa khác nhau. Do ghi giao dịch và ví riêng, `completed` cũ cũng chưa đủ để xác nhận đã trừ ví. Giao dịch nạp ví dùng `pending` và `success` với schema riêng.
- AppContext còn có đường cộng/trừ ví trực tiếp. Luồng nạp qua giao diện hiện gọi AppContext, chưa dùng API tạo QR và webhook. Các khác biệt này được ghi nhận để đối chiếu ở bước tích hợp sau.

## Model bổ sung

- `Chargers/{chargerId}` dùng ID document làm định danh ổn định. `stationId` tham chiếu `Stations`, `code` là nhãn trụ. `status` nhận `available`, `charging`, `maintenance`, `offline`, `faulted`, `unknown`. Có thể lưu `hardwareId` nội bộ và `updatedAt` kiểu Firestore Timestamp.
- `ChargingSessions/{sessionId}` tham chiếu `stationId`, `chargerId` và `userId`. `status` nhận `charging`, `completed`, `interrupted`. Thời điểm `startedAt`, `endedAt`, `updatedAt` dùng Firestore Timestamp. Trạng thái phiên độc lập với trạng thái trụ và thanh toán.
- Firestore tạo collection khi có document được ghi. Đợt này chưa ghi dữ liệu hoặc chuyển dữ liệu cũ. Dữ liệu mới cần được cấp theo ánh xạ thiết bị thực đã xác nhận. Tiếp tục đọc `Stations` và các trường cũ qua API hiện tại. Không suy ra trụ vật lý từ `total_slots` hay `available_slots`.
- Các endpoint cũ tiếp tục dùng đường dẫn, payload và logic cũ. Tín hiệu phần cứng, dữ liệu phiên và giao dịch chưa được nối vào model mới.

## GET /api/chargers

Có thể truyền `stationId`, `status`, cả hai hoặc bỏ cả hai. Route chỉ đọc và công khai như danh sách trạm hiện tại. Mỗi dòng trả `id`, `stationId`, `code`, `status`. Trạng thái lưu thiếu hoặc ngoài danh sách được trả về là `unknown`.

```http
GET /api/chargers?stationId=ST001&status=available
```

```json
{
  "success": true,
  "data": [
    {"id": "CH001", "stationId": "ST001", "code": "01", "status": "available"}
  ],
  "totalCount": 2,
  "filteredCount": 1
}
```

- `totalCount` đếm toàn bộ trụ của trạm được chọn, hoặc toàn bộ collection nếu bỏ `stationId`. `filteredCount` đếm trụ còn lại sau lọc trạng thái, bằng số mục trả về.
- Hai số đếm được đọc từ cùng một snapshot. Khi có `stationId`, Firestore chỉ đọc trụ của trạm đó. Bộ lọc trạng thái áp dụng trên snapshot. Chưa phân trang trong đợt này.
- Trạm chưa có document trụ hoặc chưa có collection nhận HTTP 200 với danh sách rỗng và hai số đếm bằng 0. Số 0 phản ánh dữ liệu trụ đã đăng ký.
- HTTP 400 khi filter trống, lặp hoặc sai định dạng. HTTP 500 khi truy vấn thất bại.

Chạy kiểm thử HTTP với Firestore giả lập trong tiến trình bằng `node --test test/chargerRoutes.test.js`.

## API dùng chung cho Web Admin và App

- Web dùng `VITE_API_BASE_URL` và mặc định `http://localhost:5000/api`. App dùng `EXPO_PUBLIC_API_BASE_URL` và giữ địa chỉ LAN mặc định trước đây. Cả hai đăng nhập qua `POST /api/auth/login`. Backend phải có `JWT_SECRET` được cấp qua cấu hình. Tài khoản quản trị cần có `Users.role = admin` do quản trị hệ thống cấp.
- `GET /api/me`, `GET /api/me/transactions`, `GET /api/me/sessions?stationId=...` và `GET /api/me/sessions/:sessionId` yêu cầu Bearer JWT. Backend lấy danh tính từ token và đọc vai trò hiện tại từ `Users`. Phiên của người khác trả 404. `POST /api/me/rfid` và lệnh tạo QR nạp ví xác định chủ tài khoản từ token.
- `/api/admin/stations` yêu cầu vai trò Admin. CRUD chỉ chấp nhận các trường danh mục đã khai báo. Relay, trạng thái thiết bị, định danh phần cứng và số chỗ trống không được sửa qua API này. `GET /api/admin/stations/:id/sessions` trả các phiên thuộc trạm cho Admin.
- Các phản hồi trạm, trụ và phiên có `updatedAt` theo ISO 8601 hoặc `null` khi nguồn chưa có thời điểm. Giao diện thăm dò mỗi 10 giây và đánh dấu dữ liệu cũ sau một phút.
- Giám sát phiên đọc các document đã có trong `ChargingSessions`. Các tín hiệu RFID/Start/Stop cũ vẫn dùng hợp đồng trên và chưa tự sinh phiên trong collection mới. Payload Start/Stop cũ thiếu ID trụ, phiên và chủ phiên cần để gắn dữ liệu chắc chắn. Giám sát không gửi lệnh relay hay giới hạn dòng.
- Giao diện ví tạo QR từ cổng hiện tại và đọc số dư từ backend. Webhook vẫn xử lý như trước. Màn hình sạc giả lập cũ vẫn giữ đường dẫn thanh toán cũ của app. Đối chiếu riêng lệch đường dẫn này với bản triển khai thực tế trước khi hợp nhất luồng thanh toán phiên.

## Báo cáo giao dịch và doanh thu sạc

`GET /api/admin/transaction-report` yêu cầu Bearer JWT và quyền Admin. Có thể gửi `minAmount`, `maxAmount` hoặc cả hai, là số nguyên VND không âm và bao gồm hai đầu mút. API lọc từng giao dịch trước khi tính tổng. Nếu đặt ít nhất một đầu mút, dòng thiếu số tiền bị loại. Nếu không đặt bộ lọc, API vẫn hiển thị các dòng thiếu giá trị.

- Giao dịch sạc mới dùng `transaction_type: charging`. Khi backend xác định được số thực tế đã trừ, `settlement_status: confirmed` và `settled_amount` được ghi cùng cập nhật ví trong một Firestore transaction. Nếu ví chỉ đủ một phần, doanh thu phản ánh số thực tế đã trừ. Phiên tính phí có ví rỗng hoặc thiếu tài khoản không tạo doanh thu xác nhận.
- Giao dịch nạp ví mới dùng `transaction_type: topup`. Báo cáo tách riêng giá trị yêu cầu nạp theo mệnh giá, bao gồm các yêu cầu đang chờ. Webhook tiếp tục đối soát theo hợp đồng cũ.
- Dữ liệu cũ được phân loại khi trường nhận diện đủ rõ. Một dòng sạc cũ chỉ có `status: completed` vẫn ở nhóm sạc chưa xác nhận. Dòng không đủ căn cứ hoặc có dấu hiệu mâu thuẫn thuộc nhóm chưa xác định. Báo cáo không tự sửa hoặc xác nhận lại dữ liệu quá khứ.
- API trả `transactions`, tổng theo `categories`, và doanh thu đã xác nhận trong `byStation`, `byCharger`, từ cùng snapshot. Bản ghi thiếu ID được gom vào nhóm trạm/trụ chưa xác định. Endpoint thanh toán cũ vẫn chỉ có ID trạm, nên các giao dịch đi qua payload đó chưa được gán ID trụ.
- Khoảng tiền áp dụng lên số đã trừ ví của giao dịch đã xác nhận, giá gốc của giao dịch sạc chưa xác nhận và mệnh giá yêu cầu nạp ví. Biểu đồ và bảng tổng hợp dùng cùng các nhóm doanh thu từ phản hồi API.
- Báo cáo hiện đọc toàn bộ collection để tương thích dữ liệu cũ. Web tải khi mở báo cáo hoặc khi áp dụng bộ lọc, không thăm dò định kỳ.

Kiểm thử backend bằng `node --test`. Trên Web Admin, mở Thống kê doanh thu, nhập hai đầu mút rồi chọn **Áp dụng**. So sánh các dòng giao dịch, tổng doanh thu và biểu đồ, sau đó chuyển nhóm từ Trạm sang Trụ. Trang Lịch sử giao dịch dùng cùng API và quy tắc lọc.
