# ESP32 · Gửi số đo thật lên Web

Sketch này dựa trên bản Arduino của trụ đồ án. Tác vụ Wi-Fi/HTTP nhận bản sao số đo từ vòng lặp chính. Nó không điều khiển GPIO, không xử lý lệnh Remote Stop và không tạo phiên tính tiền trên backend. Trường relay phản ánh trạng thái do firmware điều khiển; mạch không có phản hồi độc lập từ tiếp điểm.

1. Dùng backend ở nhánh cùng tên, Firestore Emulator đang chạy và một hồ sơ trụ đã tạo bằng Web Admin.
2. Trong document Chargers của trụ, đặt ba trường kiểu chính xác: `deviceManaged` boolean true, `monitoringOnly` boolean true, và `deviceKeyHash` string chứa SHA-256 hex của khóa thiết bị. Giữ nguyên ID và stationId. Chế độ này dùng riêng cho trụ đang chạy logic RFID tại chỗ.
3. Chép TelemetryConfig.example.h thành TelemetryConfig.h trong cùng thư mục. Điền Wi-Fi, IP LAN của máy backend, ID document của đúng trụ và khóa thiết bị gốc. Bản ví dụ đã điền IP và ID TRU_01 của buổi thử. Dùng khóa riêng và ID riêng cho TRU_02. TelemetryConfig.h bị Git bỏ qua.
4. Giữ bản sketch cũ để có thể nạp lại. Mở EVChargeMonitor.ino trong Arduino IDE, dùng đúng board và bộ thư viện của sketch cũ. Dùng Verify trước. Thử trụ không cắm tải, relay ngắt, sau đó nạp khi kiểm tra mạch an toàn. Serial Monitor tốc độ 115200 sẽ báo [telemetry] ... HTTP 200 khi nhận thành công.
5. Mở Admin > Trạm và trụ sạc > Quản lý trụ. Trang hiển thị điện áp V và dòng điện A đọc từ INA219. Nếu INA219 không hoạt động, bản tin chỉ gửi trạng thái relay. HTTP 401 yêu cầu kiểm tra ID, khóa và hash. Nếu không có HTTP 200, kiểm tra ESP32 dùng Wi-Fi 2.4 GHz và truy cập được máy backend. Dùng HTTP này trong LAN thử nghiệm.

Các giá trị có thể hiển thị 0 hoặc gần 0 khi không có nguồn đo tại INA219 hoặc không có tải. Không dùng số đo để kết luận tiếp điểm relay đã ngắt cơ học. Phần này chưa nối ví, doanh thu hay phiên v2.

## Ghép ESP32 mới bằng điện thoại

Để nạp cùng một bản firmware lên các ESP32 mới, chép `TelemetryConfig.unpaired.example.h` thành `TelemetryConfig.h`, với hai mục Wi-Fi là `CHANGE_ME`, API mặc định là `http://ev-charge.local:5000/api`, ID trụ để trống, khóa là `CHANGE_ME` và `ENABLE_BACKEND_SESSIONS 1`. Sau khi bật nguồn, ESP32 chưa ghép tự hiện mạng **EV-Setup** và mật khẩu trên TFT.

Trong Admin, chọn **Trạm và trụ sạc → Quản lý trụ → Thêm trụ → Tạo trụ và cấp cấu hình**. Mã ghép dùng một lần và có hạn 10 phút. Trên điện thoại, kết nối điểm phát của ESP32 rồi quét QR hoặc mở liên kết ghép từ Admin. Trang tự nhận mã; người cài không phải gõ mã. Nhập tên, mật khẩu Wi-Fi rồi lưu. Mã ghép đã kèm cấu hình máy chủ. ESP32 tự tạo khóa riêng; mã ghép không chứa khóa này. Kiểm tra telemetry HTTP 200 để xác nhận board online.

Để thay board, dừng sạc, xác nhận tải đã ngắt, rồi chọn **Ghép / Thay ESP32** trên đúng hồ sơ trụ. Sau khi board mới đổi mã thành công, khóa board cũ hết hiệu lực. Nếu board đã cấu hình Wi-Fi, mở **Ghép thiết bị / thay ESP32** trên EV-Setup để hiện ô nhập mã. Phiên đang chờ đóng phải được đối soát trước khi ghép lại. Có thể cấp mã mới khi mã trước hết hạn hoặc bị mất.

## Tìm backend bằng tên trên mạng demo

Trong file `.env` của backend, đặt `EV_LAN_DISCOVERY=1` rồi khởi động lại. Với cổng 5000, firmware chung và Admin mặc định cấp cấu hình `http://ev-charge.local:5000/api`. Firmware mới sẽ hỏi tên này bằng mDNS, nhận IPv4 hiện tại của máy chạy backend và giữ địa chỉ đang dùng và tra lại khi kết nối lỗi hoặc khi đổi mạng. Nếu trụ từng lưu IP số, cấp mã ghép mới để cập nhật cấu hình đã lưu trên đúng hồ sơ trụ.

Laptop và ESP32 cần chung mạng LAN cho phép thiết bị liên lạc với nhau và cho phép mDNS (UDP 5353) cùng HTTP cổng 5000. Thử trước trên mạng riêng hoặc hotspot 2.4 GHz. Nếu mạng của hội trường chặn multicast, dùng hotspot riêng hoặc đặt `VITE_DEVICE_API_URL` trong cấu hình Admin, build lại và cấp mã ghép mới. Bản demo dùng HTTP trong mạng tin cậy. Khi triển khai thực tế, dùng tên miền HTTPS của backend và firmware xác thực chứng chỉ máy chủ.

## Cài Wi-Fi theo chế độ demo

Bản mẫu `TelemetryConfig.unpaired.example.h` bật `EV_SIMPLE_WIFI_SETUP`. Trong chế độ này, trụ hiện mạng `ESP32_Setup` và mật khẩu `12345678` trên TFT. Mỗi lần chỉ bật chế độ cài đặt của một trụ để tránh trùng tên mạng. Với cấu hình trụ cũ, có thể thêm `#define EV_SIMPLE_WIFI_SETUP 1` vào `TelemetryConfig.h` rồi nạp lại. Cấu hình mặc định dùng mật khẩu ngẫu nhiên khi không bật tùy chọn này. Mật khẩu cố định chỉ dùng cho demo.

Trên điện thoại, kết nối điểm phát và chọn giữ kết nối nếu báo không có Internet. Trang có thể tự mở; nếu chưa mở, vào http://192.168.4.1. Chọn **Configure WiFi**, chọn mạng 2.4 GHz hoặc nhập tên bằng tay, điền mật khẩu và bấm **Save**. ESP32 chưa ghép vẫn yêu cầu mã ghép của Admin. ESP32 đã ghép dùng lại ID và khóa đang lưu khi chỉ đổi Wi-Fi.

## Đổi Wi-Fi bằng điện thoại

Sau khi nạp firmware có tính năng cấu hình Wi-Fi, trụ ưu tiên dùng mạng và API đã lưu trong bộ nhớ ESP32. Nếu chưa có cấu hình đã lưu, trụ dùng giá trị trong `TelemetryConfig.h` làm mặc định. Có thể để hai giá trị Wi-Fi mặc định là `CHANGE_ME` khi nạp thiết bị mới. Trụ đã ghép dùng ID và khóa đã lưu. Thiết bị cũ vẫn có thể dùng ID và khóa từ file cấu hình riêng.

Khi trụ đang online và đã ngắt relay, vào **Admin → Trạm và trụ sạc → Quản lý trụ → Kết nối Wi-Fi → Bật điểm phát ESP32**. Đợi TFT hiện mạng cài đặt, rồi làm từ bước 2. Admin gửi lệnh qua heartbeat. Thông tin Wi-Fi được nhập trực tiếp trên ESP32.

1. Khi trụ chưa có Wi-Fi hoặc không kết nối được khoảng 25 giây, TFT sẽ hiện **CAU HINH WI-FI**. Để mở thủ công khi muốn thay mạng đang hoạt động, ngắt tải, giữ nút test trên **GPIO16**, nhấn và thả **EN/RESET** rồi thả nút GPIO16 khi TFT hiện màn hình cấu hình.
2. Trên điện thoại, vào cài đặt Wi-Fi và kết nối mạng **EV-Setup-…** với mật khẩu đang hiện trên TFT. Nếu điện thoại báo mạng không có Internet, chọn giữ kết nối với mạng đó.
3. Mở trình duyệt tại **http://192.168.4.1**. Nhập tên và mật khẩu mạng Wi-Fi **2.4 GHz**. Đổi Wi-Fi giữ nguyên cấu hình máy chủ của trụ. Khi ghép hoặc thay thiết bị, ESP32 lấy cấu hình từ mã ghép.
4. Bấm **Lưu và kết nối**. ESP32 chỉ lưu cấu hình mới khi vào được mạng. Nếu sai mật khẩu, trang báo lỗi và cho phép thử lại. Sau khi lưu, mạng cài đặt tự tắt. Điện thoại có thể quay lại mạng thường, rồi kiểm tra trụ trên Admin hoặc đối chiếu `HTTP 200` trên Serial.

Khi backend chạy trên laptop, laptop và trụ cần ở mạng mà ESP32 truy cập được cổng 5000. Vào được Wi-Fi chỉ xác nhận kết nối mạng, nên vẫn cần kiểm tra trụ đã gửi dữ liệu lên Admin. Dùng địa chỉ HTTP của mạng thử nghiệm tin cậy.

## Phiên RFID có đo đếm và thanh toán QR

Mặc định ESP32 vẫn chạy giám sát theo các bước trên. Để thử phiên thật, chỉ thử từng trụ với tải DC mô hình, sau khi đã kiểm tra biến thể firmware bằng Arduino IDE. Cài thêm thư viện **ArduinoJson 7**. Chế độ phiên dùng UID vật lý, bỏ danh sách người dùng cứng và không chạy nút mô phỏng quá tải. Số đo và cơ chế ngắt tại chỗ vẫn chạy trong vòng lặp chính. HTTP chạy riêng.

1. Đặt `deviceProtocol: "v2"` trong document Stations của trạm. Trên riêng trụ đã chọn, đặt `monitoringOnly: false`, giữ `deviceManaged: true` và hash đã ghép. Trụ còn lại có thể tiếp tục gửi dữ liệu giám sát.
2. Thêm `#define ENABLE_BACKEND_SESSIONS 1` vào TelemetryConfig.h của trụ đó, Verify rồi Upload. Dùng Serial Monitor 115200. Khi quẹt thẻ, dòng `[rfid-uid]` in UID. Liên kết UID đó với tài khoản qua Hồ sơ App. Chế độ thu từ ví yêu cầu số dư tối thiểu 10.000 đ. Chế độ VietQR trực tiếp cần cấu hình thanh toán hợp lệ.
3. Quẹt thẻ đã liên kết, chờ `[session-start] HTTP 201`. Mở App bằng tài khoản đó và chọn phiên trên Trang chủ hoặc trong chi tiết trạm. Xem thời gian, công suất W và điện năng kWh. Quẹt lại cùng thẻ để dừng rồi đợi `[session-stop] HTTP 200`. Việc gửi lại cùng ID phiên không tạo giao dịch mới. Nếu mất điện giữa phiên khi chưa lưu bản tin Stop, firmware giữ phiên để đối soát và chặn phiên mới. Cần kiểm tra sổ phiên trước khi can thiệp. Không ước tính lại số điện đã mất.
4. Khi cấu hình QR hợp lệ, chế độ mặc định trừ ví rồi tạo QR cho phần còn phải trả. Đặt `EV_SESSION_PAYMENT_MODE=qr` nếu muốn QR cho toàn bộ phí dương. Kết quả bằng 0 đ không tạo QR. Với tải LED vài mW và phiên ngắn thì 0 đ là bình thường.
5. Backend đọc `EV_QR_BANK`, `EV_QR_ACCOUNT` và `EV_QR_WEBHOOK_TOKEN` (ít nhất 32 ký tự). QR VietQR chỉ cung cấp thông tin chuyển khoản. Gateway đáng tin cậy của bạn phải xác thực thông báo ngân hàng và gọi `POST /api/payment/session-webhook` kèm Bearer token và JSON `{ "code": "<nội dung QR>", "amount": 2000, "reference": "<mã giao dịch ngân hàng>" }`. Số tiền phải bằng khoản còn lại. Webhook từ gateway này cần cấu hình/tích hợp riêng, khác webhook nạp ví hiện hành. Dùng môi trường thử nghiệm trước, không ghi token vào Git. Doanh thu chỉ cộng số tiền đã thực thu; khi webhook xác nhận, App tự bỏ QR ở lần cập nhật tiếp theo.

Admin > Giám sát tải sạc đọc công suất các trụ có dữ liệu mới. Chức năng này quan sát tải hiện tại; chưa phát lệnh phân tải cho thiết bị.

## Hóa đơn sau khi dừng sạc

Khi phiên RFID v2 dừng, ESP32 ngắt relay tại chỗ rồi gửi kết quả về backend. Trong lúc chưa có phản hồi màn hình báo đang chốt. Khi backend trả hóa đơn, TFT hiện thời gian, kWh, tổng phí, đã thu và số còn phải trả. Nếu còn phải trả, TFT hiện mã đối soát và hướng dẫn mở App để quét QR. Trong thời gian hiển thị hóa đơn, trụ hỏi lại trạng thái xác nhận qua API chỉ dành cho chính trụ đó. Nếu đã xác nhận, TFT hiện đã thanh toán. QR hiển thị trên App, còn TFT hiển thị số tiền và mã.

Xem lại hóa đơn bất cứ lúc nào trong App > Lịch sử sạc. Tiền trừ ví và tiền QR có ngày thực thu riêng trong Firestore. Doanh thu lọc theo giờ Việt Nam và chỉ cộng phần thực thu nằm trong kỳ. Kết quả bằng 0 đồng được hiển thị là không phát sinh phí. Thử thu tiền bằng fixture trên Emulator trước khi kết nối gateway thật.

## Đo thời gian phản hồi và kiểm tra lưu lượng

Lượt quẹt mới được ưu tiên gửi ngay khi tác vụ mạng rảnh. Kiểm tra dòng `[rfid-auth] HTTP ... sau ... ms` trong Serial Monitor để đo từ lúc đọc UID đến lúc firmware nhận kết quả. Đo vài lượt trên cùng mạng và dùng phiên thử riêng. Bao gồm cả thời gian backend/Firestore, nên kết quả thực tế phụ thuộc mạng và máy chủ.

ESP32 gửi heartbeat khoảng 12 giây một lần khi relay ngắt, 5 giây khi đóng. Chuyển trạng thái relay được gửi sớm. Bản tin mở và đóng phiên đi theo hàng riêng, hóa đơn chờ cập nhật khoảng 12 giây một lần. Một trụ rảnh gửi khoảng 7.200 heartbeat/ngày, so với 17.280 khi dùng chu kỳ 5 giây suốt ngày. Đây là số yêu cầu ước tính, không phải tổng lượt đọc Firestore. Giám sát số đọc thực tế trong Firestore Usage. Với môi trường trình diễn có nhiều trụ chạy liên tục, Firestore Emulator cho phép thử riêng với dữ liệu demo.

## Kiểm tra khi TFT báo backend từ chối sạc

Trong Git Bash của backend, với cùng cấu hình Firestore và thanh toán đang dùng khi chạy server:

```bash
npm.cmd run check:session-start -- <ID-document-trong-Chargers> <UID-RFID>
```

Thay các tham số bằng giá trị thật, bỏ dấu ngoặc góc. Lệnh chỉ đọc Firestore và in điều kiện đầu tiên đang chặn mở phiên. Lệnh không xác thực khóa ESP32, không tạo phiên và không điều khiển relay. Backend in lý do từ chối tại dòng `[session-start]` trong terminal. Nếu đã nạp sketch mới, Serial Monitor cũng nhận được lý do từ backend.

Nếu backend ghi nhận relay đóng khi chưa có phiên, Admin sẽ có cảnh báo `relay_closed_without_session`. Trạng thái lỗi tiếp tục chặn mở phiên cho đến khi người vận hành kiểm tra thiết bị và xử lý sự cố.

## Dừng tại trụ bằng SW1

Luồng này dùng nút nhấn nhả SW1 kéo GPIO16 xuống GND. Xác nhận chân SW1 theo sơ đồ mạch trước khi nạp. Trên tải LED, khi đang sạc, nhấn SW1 một lần. Relay phải ngắt, TFT tối và đầu đọc RFID tắt anten. Nếu đang có phiên backend, firmware lưu và gửi yêu cầu kết thúc phiên qua luồng thông thường.

Nhả nút rồi nhấn–nhả thêm hai lần, mỗi trạng thái giữ tối thiểu 50 ms. TFT và RFID hoạt động lại khi nút đã nhả. Relay chỉ đóng khi thẻ được xác thực cho phiên mới. Phiên chờ đối soát và khóa do quá dòng hoặc lỗi INA219 tiếp tục được kiểm tra. Thao tác giữ GPIO16 khi khởi động vẫn mở cấu hình Wi-Fi.

Lệnh tắt hiển thị ILI9341 làm màn hình tối. Đèn nền có thể còn sáng mờ nếu chân BL được nối nguồn trực tiếp. Thử trên tải LED điện áp thấp. Chức năng này là dừng bằng firmware, thiết bị dùng điện lưới cần mạch ngắt an toàn độc lập.

## Người lắp gửi yêu cầu từ điện thoại

1. Kỹ thuật viên chuẩn bị ESP32 với firmware hiện tại, chế độ phiên v2 và cấu hình cho thiết bị chưa ghép.
2. Người lắp đăng nhập app, vào **Hồ sơ → Đăng ký lắp trụ**, chọn trạm, nhập mã trên tem và gửi yêu cầu. Admin mở chi tiết trạm, kiểm tra email người gửi cùng mã trên tem trong **Yêu cầu lắp trụ**, rồi duyệt hoặc từ chối.
3. Sau khi được duyệt, người gửi bấm **Kích hoạt ESP32**, kết nối điện thoại với Wi-Fi EV‑Setup hiện trên TFT, quay lại app rồi bấm **Mở trang ESP32**. Chọn Wi-Fi tại trạm, nhập mật khẩu và lưu. Link chuyển mã một lần và địa chỉ máy chủ từ cấu hình của hệ thống. Sau khi ESP32 gửi heartbeat, Admin thấy trạng thái vận hành.

Để dùng ở xa, đơn vị vận hành triển khai web/app và API qua HTTPS có tên miền truy cập được từ Internet. Đặt `EV_INSTALL_DEVICE_API_URL` thành URL API HTTPS của thiết bị trong backend. Trong `TelemetryConfig.h` của bản firmware phân phối, khai báo chuỗi PEM chứng chỉ CA gốc phù hợp với máy chủ rồi định nghĩa `EV_DEVICE_CA_CERT` trỏ đến chuỗi đó. ESP32 đồng bộ giờ qua NTP và xác thực chứng chỉ máy chủ. Khi demo trong LAN, có thể đặt URL API HTTP riêng trong `EV_INSTALL_DEVICE_API_URL`. Chỉ kỹ thuật viên cấu hình URL một lần cho hệ thống. Người lắp chọn Wi-Fi và thao tác trên điện thoại.

### Kiểm tra Wi-Fi và xác thực RFID

Trong lúc điện thoại mở trang cấu hình, ESP32 giữ điểm phát ở chế độ AP. Khi bấm lưu, ESP32 thử kết nối mạng 2,4 GHz và radio có thể đổi kênh. Nếu điện thoại rời EV-Setup lúc này, xem kết quả trên TFT. Trên điện thoại, chọn giữ kết nối nếu hệ điều hành báo mạng EV-Setup không có Internet. Chọn mạng trong danh sách Wi-Fi 2,4 GHz, rồi nhập mật khẩu. Dùng Quét lại Wi-Fi nếu mạng chưa hiện. Mạng ẩn có thể nhập tên trong ô bên dưới. ESP32 chỉ quét khi mở trang cấu hình hoặc khi người dùng yêu cầu quét lại.

TFT hiển thị trạng thái thử Wi-Fi, Wi-Fi đã kết nối, lỗi mã ghép hoặc lỗi kết nối máy chủ. Nếu quẹt thẻ mà backend chưa trả lời, TFT báo quá hạn sau khoảng 8 giây. Thông báo lỗi ngắn trên TFT tự xóa sau khoảng 4 giây. Trạng thái khóa bảo vệ vẫn theo trạng thái thực của trụ. Chờ trạng thái cuối rồi thử lại. Phản hồi cho phép sạc sau thời hạn sẽ được đóng mà relay không cấp điện.

### Chuyển trụ đã ghép từ LAN sang HTTPS qua USB

Dùng cách này khi trụ đang dùng URL LAN cũ và backend mới dùng cùng cơ sở dữ liệu,
ID trụ và khóa thiết bị vẫn còn hợp lệ. Chờ trụ ngắt relay và chốt xong phiên.
Trong `TelemetryConfig.h` hiện tại của trụ, đổi `TELEMETRY_API_BASE` thành
`https://backend-doan.vercel.app/api`. Khai báo CA khớp với chuỗi chứng chỉ của máy chủ.
Với `backend-doan.vercel.app`, chuỗi WR1 dùng Google Trust Services. Mẫu `TelemetryConfig.vercel.example.h` đã khai báo GTS Root R1:

```cpp
#include "DeviceCaGoogleTrust.h"
#define EV_DEVICE_CA_CERT DEVICE_CA_GOOGLE_TRUST
```

Ví dụ cho endpoint khác dùng Let's Encrypt:

```cpp
#include "DeviceCaLetsEncrypt.h"
#define EV_DEVICE_CA_CERT DEVICE_CA_LETS_ENCRYPT
```

Nếu endpoint dùng CA khác, khai báo CA gốc tương ứng. Verify và Upload firmware.
Cấu hình lưu trong ESP32 vẫn có thể chứa URL LAN. Mở Serial Monitor **115200**,
chọn **New Line**, đợi ESP32 có Wi-Fi rồi gửi:

```text
SET_API:https://backend-doan.vercel.app/api
```

Trụ chỉ chấp nhận URL HTTPS đã khai báo trong firmware và chỉ lưu sau khi nhận
heartbeat hợp lệ từ backend bằng khóa hiện tại. Nếu báo chưa đồng bộ giờ NTP,
kiểm tra mạng 2.4 GHz có Internet và cho phép đồng bộ giờ. Nếu backend trả HTTP
401/403, kiểm tra đúng ID dự án Firestore và dùng luồng ghép lại khi khóa đã đổi.
Khi Serial in `[api-usb] Da kiem tra va luu ...` và `[telemetry] ... HTTP 200`,
quẹt thẻ để thử phiên. URL cũ vẫn được giữ nếu kiểm tra HTTPS thất bại.
