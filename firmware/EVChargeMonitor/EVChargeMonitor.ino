#include <Wire.h>
#include <SPI.h>
#include <WiFi.h>
#include <Preferences.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
#include <MFRC522.h>
#include <Adafruit_INA219.h>
#include "Telemetry.h"

// --- CHÂN MÀN HÌNH TFT ILI9341 (HSPI) ---
#define TFT_SCK   14
#define TFT_MOSI  13
#define TFT_CS    26
#define TFT_DC    25
#define TFT_RST   27

// --- CHÂN RFID RC522 (VSPI) ---
#define RFID_CS   5
#define RFID_RST  4
#define RFID_SCK  18
#define RFID_MISO 19
#define RFID_MOSI 23

// --- CHÂN I2C INA219, RELAY 1 & NGUỒN PWM RA COM RELAY ---
#define I2C_SDA          21
#define I2C_SCL          22
#define RELAY1_PIN       32
#define RELAY_ACTIVE     HIGH  // Đổi thành LOW nếu Relay của bạn kích mức thấp
#define LOAD_PWM_PIN     2     // Nối trực tiếp vào lỗ COM (giữa) của Relay 1
#define LOCAL_STOP_PIN   16    // SW1 active-low (GPIO16 và GND)

// --- NGƯỠNG BẢO VỆ & THỜI GIAN GIẢ LẬP ---
#define NO_LOAD_THRESHOLD_MA 1.5    // Ngưỡng mất tải (LED chạy 3.3V ăn dòng ~5-8mA)
#ifdef EV_BENCH_TRIP_MA
static_assert(EV_BENCH_TRIP_MA > 0 && EV_BENCH_TRIP_MA < 500, "Bench threshold must be below the normal limit");
constexpr float MAX_CURRENT_MA = EV_BENCH_TRIP_MA;
#else
constexpr float MAX_CURRENT_MA = 500.0f;
#endif
#define STARTUP_GRACE_MS     2000   // Bỏ qua 2s đầu sau khi đóng Relay
#define UNPLUG_TIMEOUT_MS    1500   // Mất tải 1.5s -> Tự ngắt

#define USER_BLOCK 4
const char* VALID_USERS[] = { "USR_01", "USR_02" };
const int VALID_USER_COUNT = sizeof(VALID_USERS) / sizeof(VALID_USERS[0]);

enum StopReason {
  STOP_NORMAL = 0,
  STOP_UNPLUGGED = 1,
  STOP_OVERLOAD = 2,
  STOP_REMOTE = 3,
  STOP_SENSOR_FAULT,
  STOP_LOCAL_SWITCH,
  STOP_WALLET_LIMIT
};

// --- ĐỐI TƯỢNG PHẦN CỨNG & LƯU TRỮ NVS ---
SPIClass hspi(HSPI);
Adafruit_ILI9341 tft(&hspi, TFT_DC, TFT_CS, TFT_RST);
MFRC522 rfid(RFID_CS, RFID_RST);
MFRC522::MIFARE_Key key;
Adafruit_INA219 ina1(0x40);
Preferences prefs;

// --- BIẾN ĐỊNH DANH TRỤ SẠC ---
String stationId = "EV_ST_01";
String deviceMac = "";

// --- BIẾN TRẠNG THÁI SẠC ---
bool inaOk = false;
bool localProtectionLatched = false;
bool isCharging = false;
String activeUser = "";
unsigned long chargeStartMs = 0;
unsigned long lastMeasureMs = 0;
unsigned long lastDisplayMs = 0;
unsigned long lastScanMs = 0;
unsigned long noLoadStartMs = 0;
float totalEnergyMWh = 0.0;
float walletEnergyLimitMWh = 0.0;

// SW1 is also the Wi-Fi setup input when held during boot.
bool ignoreSwitchUntilRelease = false;
bool localStopLatched = false;
bool switchLastRead = HIGH;
bool switchStable = HIGH;
unsigned long switchChangedAt = 0;
uint8_t resetPresses = 0;
unsigned long stopScreenUntil = 0;

float peakCurrentMa = 0.0;

void drawStandbyScreen();
String sessionId;
String requestedUser;
unsigned long requestStartedMs = 0;
constexpr unsigned long ERROR_NOTICE_MS = 4000;
unsigned long errorNoticeAt = 0;
bool errorNoticeVisible = false;
bool waitingAuthorization = false;
bool authorizationTimeoutShown = false;
bool waitingSettlement = false;
WifiSetupDisplay currentSetupPage{};
Receipt displayedReceipt{};
unsigned long receiptShownAt = 0;
float lastMeterVoltage = NAN, lastMeterCurrent = NAN;

bool finalizeBackendSession(const String& id, float energyKwh, const char* reason, unsigned long elapsedSec,
    float voltage, float current) {
  StopJob job{};
  strlcpy(job.sessionId, id.c_str(), sizeof(job.sessionId));
  strlcpy(job.reason, reason, sizeof(job.reason));
  job.energyKwh = energyKwh;
  job.elapsedSec = elapsedSec;
  job.voltage = voltage;
  job.current = current;
  waitingSettlement = true;
  settlementHttpStatus.store(0);
  if (saveStop(job) != sizeof(job)) Serial.println("[session] Khong luu duoc hang doi vao flash");
  return xQueueOverwrite(stopJobs, &job) == pdTRUE;
}


void setRelay(bool on) {
  digitalWrite(RELAY1_PIN, on ? RELAY_ACTIVE : !RELAY_ACTIVE);
}

// --- QUẢN LÝ STATION ID (PREFERENCES / NVS) ---
void initStationIdentity() {
  WiFi.mode(WIFI_STA);
  deviceMac = WiFi.macAddress();

  prefs.begin("ev_config", false);
  stationId = prefs.getString("station_id", "EV_ST_01");
  prefs.end();

  Serial.println("========================================");
  Serial.println("THONG TIN DINH DANH TRU SAC:");
  Serial.println(" - Station ID : " + stationId);
  Serial.println(" - ESP32 MAC  : " + deviceMac);
  Serial.println("Lenh Serial   : SET_ID:EV_ST_02 | GET_ID");
  Serial.println("========================================");
}

void handleStationConfigSerial() {
  if (!Serial.available()) return;

  String cmd = Serial.readStringUntil('\n');
  cmd.trim();

  if (cmd.startsWith("SET_API:")) {
    if (isCharging || waitingAuthorization || waitingSettlement) {
      Serial.println("[api-usb] Cho relay ngat va phien dong xong truoc khi doi API.");
      return;
    }
    const String value = cmd.substring(8);
    ApiChange change{};
    if (!apiChanges || !value.length() || value.length() >= sizeof(change.url)) {
      Serial.println("[api-usb] Nhap SET_API:<URL API da cau hinh>");
      return;
    }
    strlcpy(change.url, value.c_str(), sizeof(change.url));
    if (xQueueSend(apiChanges, &change, 0) != pdTRUE) {
      Serial.println("[api-usb] Dang co yeu cau doi API.");
    }
    return;
  }

  if (cmd.startsWith("SET_ID:")) {
    String newId = cmd.substring(7);
    newId.trim();
    newId.toUpperCase();

    if (newId.length() >= 3 && newId.length() <= 14) {
      prefs.begin("ev_config", false);
      prefs.putString("station_id", newId);
      prefs.end();

      stationId = newId;
      Serial.println("[OK] Da luu Station ID moi vao Flash: " + stationId);
      if (!isCharging) {
        drawStandbyScreen();
      }
    } else {
      Serial.println("[LOI] Station ID phai dai tu 3 den 14 ky tu (VD: EV_ST_01)!");
    }
  }
  else if (cmd.equalsIgnoreCase("GET_ID")) {
    Serial.printf("[INFO] Station ID: %s | MAC: %s\n", stationId.c_str(), deviceMac.c_str());
  }
}

String readUserIdFromBlock4(bool &readSuccess) {
  readSuccess = false;
  byte buffer[18];
  byte size = sizeof(buffer);

  MFRC522::StatusCode status = rfid.PCD_Authenticate(
      MFRC522::PICC_CMD_MF_AUTH_KEY_A, USER_BLOCK, &key, &(rfid.uid));
  if (status != MFRC522::STATUS_OK) return "";

  status = rfid.MIFARE_Read(USER_BLOCK, buffer, &size);
  if (status != MFRC522::STATUS_OK) return "";

  readSuccess = true;
  String userId = "";
  for (byte i = 0; i < 16; i++) {
    if (buffer[i] >= 32 && buffer[i] <= 126) userId += (char)buffer[i];
  }
  userId.trim();
  return userId;
}

bool isRegisteredUser(String userId) {
  for (int i = 0; i < VALID_USER_COUNT; i++) {
    if (userId.equals(VALID_USERS[i])) return true;
  }
  return false;
}

// --- GIAO DIỆN MÀN HÌNH TFT ---
constexpr uint16_t TFT_PANEL = 0x1106;
constexpr uint16_t TFT_MUTED = 0xAD7A;

void screenHeader(const char* title, uint16_t accent) {
  tft.fillRect(0, 0, 320, 43, TFT_PANEL);
  tft.fillRect(0, 0, 5, 43, accent);
  tft.setTextWrap(false);
  tft.setTextSize(2);
  tft.setTextColor(ILI9341_WHITE);
  tft.setCursor(12, 8);
  tft.print(title);
  tft.setTextSize(1);
  tft.setTextColor(TFT_MUTED);
  tft.setCursor(13, 30);
  tft.print(stationId);
}

void drawStandbyScreen() {
  errorNoticeVisible = false;
  tft.fillScreen(ILI9341_BLACK);
  const bool ready = inaOk && !localProtectionLatched;
  screenHeader(ready ? "SAN SANG" : "CAN KIEM TRA", ready ? ILI9341_GREEN : ILI9341_RED);

  tft.fillRoundRect(12, 55, 296, 117, 8, TFT_PANEL);
  tft.setTextColor(ready ? ILI9341_CYAN : ILI9341_ORANGE);
  tft.setTextSize(2);
  tft.setCursor(24, 69);
  tft.print(ready ? "Quet the RFID" : "Khoa bao ve");
  tft.setTextSize(1);
  tft.setTextColor(ILI9341_WHITE);
  tft.setCursor(24, 104);
  tft.print(ready ? "1. Cam dau sac" : "Chua the bat dau sac");
  tft.setCursor(24, 123);
  tft.print(ready ? "2. Ap the vao dau doc" : "Kiem tra cam bien va tai");
  tft.setCursor(24, 147);
  tft.setTextColor(TFT_MUTED);
  tft.printf("INA219: %s  |  Relay: NGAT", inaOk ? "OK" : "LOI");
}

void drawActivationCode(const WifiSetupDisplay& page) {
  tft.fillScreen(ILI9341_BLACK);
  tft.setTextSize(2);
  tft.setTextColor(ILI9341_CYAN);
  tft.setCursor(12, 34);
  tft.print("DANG KY LAP TRU");
  tft.setTextColor(ILI9341_WHITE);
  tft.setTextSize(3);
  tft.setCursor(12, 94);
  tft.printf("%.4s-%.4s-%.4s", page.activationCode, page.activationCode + 4, page.activationCode + 8);
  tft.setTextSize(2);
  tft.setCursor(12, 154);
  tft.print(page.status);
}

void drawWifiSetupScreen(const WifiSetupDisplay& page) {
  errorNoticeVisible = false;
  tft.fillScreen(ILI9341_BLACK);
  tft.setTextSize(2);
  tft.setTextColor(ILI9341_CYAN);
  tft.setCursor(12, 20);
  tft.print("CAU HINH WI-FI");
  tft.setTextColor(ILI9341_WHITE);
  tft.setCursor(12, 62);
  tft.print("Ket noi Wi-Fi:");
  tft.setCursor(12, 90);
  tft.print(page.ssid);
  tft.setCursor(12, 128);
  tft.print("Mat khau: ");
  tft.print(page.password);
  tft.setCursor(12, 166);
  tft.print("Mo 192.168.4.1");
  tft.setTextSize(1);
  tft.setCursor(12, 202);
  tft.setTextColor(ILI9341_YELLOW);
  tft.print(page.status);
}

void drawMetricTile(int x, int y, const char* label, const char* unit) {
  tft.fillRoundRect(x, y, 144, 61, 7, TFT_PANEL);
  tft.setTextSize(1);
  tft.setTextColor(TFT_MUTED);
  tft.setCursor(x + 9, y + 8);
  tft.printf("%s  %s", label, unit);
}

void drawChargingScreen() {
  errorNoticeVisible = false;
  tft.fillScreen(ILI9341_BLACK);
  screenHeader("DANG SAC", ILI9341_GREEN);
  drawMetricTile(12, 50, "DIEN AP", "V");
  drawMetricTile(164, 50, "DONG DIEN", "mA");
  drawMetricTile(12, 118, "CONG SUAT", "mW");
  drawMetricTile(164, 118, "THOI GIAN", "phut:giay");

  tft.setTextColor(TFT_MUTED);
  tft.setTextSize(1);
  tft.setCursor(12, 226);
  tft.print("Quet lai cung the RFID de dung sac");
}

void updateChargingMetrics(float busV, float currentMa, float powerMw, unsigned long sec, bool isWarn) {
  tft.setTextColor(isWarn ? ILI9341_ORANGE : ILI9341_WHITE, TFT_PANEL);
  tft.setTextSize(2);
  tft.setCursor(21, 77);  tft.printf("%9.2f", busV);
  tft.setCursor(173, 77); tft.printf("%9.1f", currentMa);
  tft.setCursor(21, 145); tft.printf("%9.1f", powerMw);
  tft.setCursor(173, 145); tft.printf("%6lu:%02lu", sec / 60, sec % 60);
  tft.setTextSize(1);
  tft.setTextColor(ILI9341_CYAN, ILI9341_BLACK);
  tft.setCursor(12, 184);
  tft.printf("Dien nang do: %.4f mWh      ", totalEnergyMWh);
}

void showNoticeBar(String msg, uint16_t bgColor, bool transient) {
  errorNoticeVisible = transient && (bgColor == ILI9341_RED || bgColor == ILI9341_ORANGE);
  if (errorNoticeVisible) errorNoticeAt = millis();
  tft.fillRoundRect(10, 195, 300, 24, 5, TFT_PANEL);
  tft.fillRect(10, 198, 3, 18, bgColor);
  tft.setTextColor(ILI9341_WHITE);
  tft.setTextSize(msg.length() > 24 ? 1 : 2);
  tft.setCursor(18, msg.length() > 24 ? 203 : 200);
  tft.print(msg.substring(0, 46));
}

void showNoticeBar(String msg, uint16_t bgColor) {
  showNoticeBar(msg, bgColor, true);
}

void drawStopScreen(String user, unsigned long totalSec, StopReason reason) {
  errorNoticeVisible = false;
  tft.fillScreen(ILI9341_BLACK);

  if (reason == STOP_OVERLOAD) {
    tft.fillRect(0, 0, 320, 38, ILI9341_RED);
    tft.setTextColor(ILI9341_YELLOW);
    tft.setTextSize(2);
    tft.setCursor(16, 11);
    tft.print("!!! QUA TAI DONG !!!");

    tft.setTextColor(ILI9341_RED);
    tft.setCursor(20, 56);
    tft.printf("Dong dinh: %.1f mA", peakCurrentMa);
    tft.setTextColor(ILI9341_ORANGE);
    tft.setTextSize(1);
    tft.setCursor(20, 82);
    tft.printf("Cham nguong %.0f mA -> Da ngat Relay 1!", MAX_CURRENT_MA);
  }
  else if (reason == STOP_SENSOR_FAULT || reason == STOP_LOCAL_SWITCH) {
    tft.fillRect(0, 0, 320, 38, ILI9341_RED);
    tft.setTextColor(ILI9341_WHITE);
    tft.setTextSize(2);
    tft.setCursor(16, 11);
    tft.print(reason == STOP_SENSOR_FAULT ? "LOI DOC INA219" : "TEST NGAT RELAY");
    tft.setCursor(20, 56);
    tft.print("Relay da ngat");
  }
  else if (reason == STOP_UNPLUGGED) {
    tft.fillRect(0, 0, 320, 38, ILI9341_RED);
    tft.setTextColor(ILI9341_YELLOW);
    tft.setTextSize(2);
    tft.setCursor(18, 11);
    tft.print("MAT TAI - TU DONG NGAT!");

    tft.setTextColor(ILI9341_ORANGE);
    tft.setTextSize(1);
    tft.setCursor(20, 82);
    tft.print("Ly do: Phat hien rut Jack DC dot ngot");
  }
  else {
    tft.fillRect(0, 0, 320, 38, ILI9341_MAROON);
    tft.setTextColor(ILI9341_WHITE);
    tft.setTextSize(2);
    tft.setCursor(20, 11);
    tft.print("DA DUNG SAC");
  }

  tft.setTextColor(ILI9341_YELLOW);
  tft.setTextSize(2);
  tft.setCursor(20, 102);
  tft.print("User: ");
  tft.print(user);

  tft.setTextColor(ILI9341_WHITE);
  tft.setCursor(20, 132);
  tft.printf("Thoi gian: %02lu:%02lu", totalSec / 60, totalSec % 60);
  tft.setCursor(20, 162);
  tft.printf("Dien nang: %.2f mWh", totalEnergyMWh);

  tft.setTextColor(ILI9341_CYAN);
  tft.setTextSize(1);
  tft.setCursor(20, 205);
  tft.print(ENABLE_BACKEND_SESSIONS && waitingSettlement
    ? "Relay da ngat. Dang cho backend chot phien."
    : "Relay da ngat. Quay ve sau 4 giay...");
}

void drawReceiptScreen(const Receipt& receipt) {
  errorNoticeVisible = false;
  tft.fillScreen(ILI9341_BLACK);
  screenHeader("HOA DON PHIEN SAC", receipt.dueVnd > 0 ? ILI9341_ORANGE : ILI9341_GREEN);
  tft.setTextColor(ILI9341_WHITE);
  tft.setTextSize(2);
  if (receipt.qrSize && receipt.dueVnd > 0) {
    tft.setTextSize(1);
    tft.setCursor(12, 52);
    tft.printf("Thoi gian: %lu:%02lu", receipt.elapsedSec / 60, receipt.elapsedSec % 60);
    tft.setCursor(12, 72);
    if (receipt.energyKwh < 0.001f) tft.printf("Dien: %.3f mWh", receipt.energyKwh * 1000000.0f);
    else tft.printf("Dien: %.6f kWh", receipt.energyKwh);
    tft.setCursor(12, 92);
    tft.printf("Tong: %lld d", (long long)receipt.totalVnd);
    tft.setCursor(12, 112);
    tft.printf("Da thu: %lld d", (long long)receipt.collectedVnd);
    tft.setTextColor(ILI9341_YELLOW);
    tft.setCursor(12, 136);
    tft.printf("Con: %lld d", (long long)receipt.dueVnd);
    tft.setCursor(12, 156);
    if (isfinite(receipt.averagePowerW)) tft.printf("CS TB: %.3f W", receipt.averagePowerW);
    tft.setCursor(12, 176);
    tft.print("Quet VietQR de tra phi");
    const int scale = 150 / (receipt.qrSize + 8);
    const int side = (receipt.qrSize + 8) * scale;
    const int x = 166 + (150 - side) / 2;
    const int y = 48;
    tft.fillRect(x, y, side, side, ILI9341_WHITE);
    for (int row = 0; row < receipt.qrSize; row++) {
      for (int col = 0; col < receipt.qrSize; col++) {
        const int index = row * receipt.qrSize + col;
        if (receipt.qrBits[index / 8] & (0x80 >> (index % 8))) {
          tft.fillRect(x + (col + 4) * scale, y + (row + 4) * scale, scale, scale, ILI9341_BLACK);
        }
      }
    }
    tft.setTextColor(ILI9341_WHITE);
    tft.setCursor(12, 201);
    tft.printf("Noi dung: %s", receipt.paymentCode);
    return;
  }
  tft.setCursor(12, 50);
  tft.printf("Thoi gian: %lu:%02lu", receipt.elapsedSec / 60, receipt.elapsedSec % 60);
  tft.setCursor(12, 77);
  if (receipt.energyKwh < 0.001f) tft.printf("Dien: %.3f mWh", receipt.energyKwh * 1000000.0f);
  else tft.printf("Dien: %.6f kWh", receipt.energyKwh);
  tft.setCursor(12, 104);
  tft.printf("Tong phi: %lld d", (long long)receipt.totalVnd);
  tft.setCursor(12, 131);
  tft.printf("Da thu: %lld d", (long long)receipt.collectedVnd);
  tft.setCursor(12, 158);
  tft.setTextColor(receipt.dueVnd > 0 ? ILI9341_YELLOW : ILI9341_GREEN);
  if (receipt.dueVnd > 0) tft.printf("Con lai: %lld d", (long long)receipt.dueVnd);
  else if (receipt.totalVnd == 0) tft.print("Khong phat sinh phi");
  else if (strcmp(receipt.paymentStatus, "paid") == 0) tft.print("DA THANH TOAN");
  else tft.print("Kiem tra trong App");
  tft.setTextSize(1);
  tft.setCursor(12, 184);
  if (isfinite(receipt.averagePowerW)) tft.printf("Cong suat TB: %.3f W", receipt.averagePowerW);
  if (receipt.dueVnd > 0) {
    tft.setCursor(12, 198);
    tft.print("Mo App > Hoa don phien sac de thanh toan");
    if (receipt.paymentCode[0]) {
      tft.setCursor(12, 211);
      tft.printf("Ma: %s", receipt.paymentCode);
    }
  }
}

void beginLocalCharge(const String& userId, float energyLimitKwh) {
  const unsigned long now = millis();
  displayedReceipt.valid = false;
  if (ENABLE_BACKEND_SESSIONS && receiptQueries) xQueueReset(receiptQueries);
    isCharging = true;
    activeUser = userId;
    chargeStartMs = now;
    lastMeasureMs = now;
    lastDisplayMs = now;
    noLoadStartMs = 0;
    totalEnergyMWh = 0.0;
    walletEnergyLimitMWh = energyLimitKwh * 1000000.0f;
    lastMeterVoltage = lastMeterCurrent = NAN;

    analogWrite(LOAD_PWM_PIN, 255);
    setRelay(true);
    drawChargingScreen();
    updateChargingMetrics(0.0, 0.0, 0.0, 0, false);
    Serial.printf("[%s][BAT] User: %s -> RELAY DONG, BAT DAU SAC\n",
                  stationId.c_str(), activeUser.c_str());
}

void stopChargingSession(StopReason reason) {
  isCharging = false;
  setRelay(false);
  if (reason == STOP_OVERLOAD || reason == STOP_SENSOR_FAULT) localProtectionLatched = true;
  queueTelemetry(false);
  analogWrite(LOAD_PWM_PIN, 0);
  noLoadStartMs = 0;

  unsigned long totalSec = (millis() - chargeStartMs) / 1000;
  if (ENABLE_BACKEND_SESSIONS && sessionId.length()) {
    const char* stopReason = reason == STOP_OVERLOAD ? "overcurrent"
      : reason == STOP_SENSOR_FAULT ? "meter_fault"
      : reason == STOP_REMOTE ? "admin_remote"
      : reason == STOP_WALLET_LIMIT ? "wallet_limit" : "user_stop";
    finalizeBackendSession(sessionId, totalEnergyMWh / 1000000.0f, stopReason, totalSec, lastMeterVoltage, lastMeterCurrent);
    sessionId = "";
  }
  if (reason == STOP_OVERLOAD) {
    Serial.printf("[%s][QUA TAI] User: %s | Dinh: %.1f mA -> NGAT RELAY!\n",
                  stationId.c_str(), activeUser.c_str(), peakCurrentMa);
  } else if (reason == STOP_SENSOR_FAULT) {
    Serial.println("[meter-fault] Loi doc INA219 -> NGAT RELAY");
  } else if (reason == STOP_UNPLUGGED) {
    Serial.printf("[%s][MAT TAI] User: %s | Rut Jack dot ngot -> NGAT RELAY!\n",
                  stationId.c_str(), activeUser.c_str());
  } else {
    Serial.printf("[%s][TAT] User: %s | %lus | %.2f mWh\n",
                  stationId.c_str(), activeUser.c_str(), totalSec, totalEnergyMWh);
  }

  if (!localStopLatched) drawStopScreen(activeUser, totalSec, reason);
  activeUser = "";
  if (!localStopLatched && !(ENABLE_BACKEND_SESSIONS && waitingSettlement)) {
    stopScreenUntil = millis() + 4000;
  }
}

void handleLocalStopSwitch() {
  const bool reading = digitalRead(LOCAL_STOP_PIN);
  const unsigned long now = millis();
  if (reading != switchLastRead) {
    switchLastRead = reading;
    switchChangedAt = now;
  }

  // Stop on the first LOW sample. Only reset presses are debounced.
  if (reading == LOW && !ignoreSwitchUntilRelease && !localStopLatched) {
    localStopLatched = true;
    resetPresses = 0;
    switchStable = LOW;
    stopScreenUntil = 0;
    if (isCharging) stopChargingSession(STOP_LOCAL_SWITCH);
    else {
      setRelay(false);
      analogWrite(LOAD_PWM_PIN, 0);
    }
    rfid.PCD_AntennaOff();
    tft.sendCommand(ILI9341_DISPOFF);
    tft.fillScreen(ILI9341_BLACK);
    Serial.println("[local-stop] RELAY OFF, TFT OFF, RFID OFF");
  }

  if (reading != switchStable && now - switchChangedAt >= 50) {
    switchStable = reading;
    if (ignoreSwitchUntilRelease) {
      if (reading == HIGH) ignoreSwitchUntilRelease = false;
    } else if (localStopLatched && reading == LOW && resetPresses < 2) {
      ++resetPresses;
    }
  }

  if (localStopLatched && resetPresses == 2 && reading == HIGH && switchStable == HIGH &&
      !waitingAuthorization) {
    localStopLatched = false;
    lastScanMs = millis();
    rfid.PCD_AntennaOn();
    if (currentSetupPage.active) drawWifiSetupScreen(currentSetupPage);
    else if (currentSetupPage.activationCode[0]) drawActivationCode(currentSetupPage);
    else if (displayedReceipt.valid) drawReceiptScreen(displayedReceipt);
    else {
      drawStandbyScreen();
      if (waitingSettlement) showNoticeBar("DANG CHO DONG PHIEN CU", ILI9341_ORANGE);
    }
    tft.sendCommand(ILI9341_DISPON);
    Serial.println("[local-stop] SW1 da mo khoa");
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setTimeout(10);
  delay(300);

  // 1. Khởi tạo định danh trụ từ Flash (Preferences) & đọc MAC
  initStationIdentity();

  // 2. Cấu hình relay, nguồn PWM và SW1
  pinMode(RELAY1_PIN, OUTPUT);
  setRelay(false);

  pinMode(LOAD_PWM_PIN, OUTPUT);
  analogWrite(LOAD_PWM_PIN, 0);

  pinMode(LOCAL_STOP_PIN, INPUT_PULLUP);
  const bool setupRequested = digitalRead(LOCAL_STOP_PIN) == LOW;
  ignoreSwitchUntilRelease = setupRequested;
  switchLastRead = switchStable = setupRequested ? LOW : HIGH;

  // 3. Khởi tạo TFT (HSPI)
  hspi.begin(TFT_SCK, -1, TFT_MOSI, TFT_CS);
  tft.begin();
  tft.setRotation(1);

  // 4. Khởi tạo RFID (VSPI)
  for (byte i = 0; i < 6; i++) key.keyByte[i] = 0xFF;
  SPI.begin(RFID_SCK, RFID_MISO, RFID_MOSI, RFID_CS);
  rfid.PCD_Init();

  // 5. Khởi tạo I2C và cảm biến INA219 (0x40)
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setTimeOut(25);
  inaOk = ina1.begin(&Wire);
  Serial.printf("[%s] INA219 (0x40): %s\n", stationId.c_str(), inaOk ? "OK" : "KHONG TIM THAY!");

  drawStandbyScreen();
  startTelemetry(setupRequested);
  if (ENABLE_BACKEND_SESSIONS && stopJobs && recoveryQueries) {
    StopJob pending{};
    waitingSettlement = xQueuePeek(stopJobs, &pending, 0) == pdTRUE;
    const String unfinishedId = sessionStore.getString("activeId", "");
    if (!waitingSettlement && unfinishedId.length()) {
      // The backend recovers from the last measurement it has stored.
      waitingSettlement = true;
      StartReply recovery{};
      if (unfinishedId.length() < sizeof(recovery.sessionId)) {
        strlcpy(recovery.sessionId, unfinishedId.c_str(), sizeof(recovery.sessionId));
        xQueueOverwrite(recoveryQueries, &recovery);
      }
      showNoticeBar("DANG KHOI PHUC PHIEN CU", ILI9341_ORANGE);
      Serial.println("[session] Phien bi gian doan sau khi khoi dong; can doi soat.");
    } else if (!waitingSettlement && sessionStore.getString("pendingStart", "").length()) {
      waitingSettlement = true;
      queuePendingStartCancellation();
      showNoticeBar("DANG DOI SOAT LAN QUET TRUOC", ILI9341_ORANGE);
    }
  }
}

void loop() {
  handleLocalStopSwitch();
  // 0. Lắng nghe lệnh SET_ID / GET_ID từ Serial Monitor
  handleStationConfigSerial();

  unsigned long now = millis();
  static unsigned long lastIdleTelemetry = 0;
  if (!isCharging && now - lastIdleTelemetry >= 1000) {
    lastIdleTelemetry = now;
    const bool idleWithoutSession = !waitingAuthorization && !waitingSettlement && sessionId.isEmpty();
    if (inaOk) {
      float voltage = ina1.getBusVoltage_V();
      float currentMa = ina1.getCurrent_mA();
      queueTelemetry(false, voltage, currentMa / 1000.0f, NAN, NAN, 0, idleWithoutSession);
    } else {
      queueTelemetry(false, NAN, NAN, NAN, NAN, 0, idleWithoutSession);
    }
  }

  // 3. ĐỌC INA219 BÌNH THƯỜNG (BẢO VỆ RÚT JACK & QUÁ DÒNG THẬT)
  if (isCharging && (now - lastMeasureMs >= 250)) {
    float dtHours = (now - lastMeasureMs) / 3600000.0;
    lastMeasureMs = now;

    const float currentMa = inaOk ? ina1.getCurrent_mA() : NAN;
    if (!inaOk || !ina1.success() || !isfinite(currentMa)) {
      stopChargingSession(STOP_SENSOR_FAULT);
      return;
    }
    if (fabsf(currentMa) >= MAX_CURRENT_MA) {
      peakCurrentMa = fabsf(currentMa);
      lastMeterCurrent = currentMa / 1000.0f;
      stopChargingSession(STOP_OVERLOAD);
      return;
    }
    const float busV = ina1.getBusVoltage_V();
    if (!ina1.success() || !isfinite(busV)) {
      stopChargingSession(STOP_SENSOR_FAULT);
      return;
    }
    const float powerMw = ina1.getPower_mW();
    if (!ina1.success() || !isfinite(powerMw)) {
      stopChargingSession(STOP_SENSOR_FAULT);
      return;
    }
    lastMeterVoltage = busV;
    lastMeterCurrent = currentMa / 1000.0f;
    if (powerMw > 0.0) totalEnergyMWh += powerMw * dtHours;
    if (walletEnergyLimitMWh > 0 && totalEnergyMWh >= walletEnergyLimitMWh) {
      Serial.println("[wallet] Dat gioi han so du");
      stopChargingSession(STOP_WALLET_LIMIT);
      return;
    }

    if (now - chargeStartMs >= STARTUP_GRACE_MS) {
      if (currentMa < NO_LOAD_THRESHOLD_MA) {
        if (noLoadStartMs == 0) {
          noLoadStartMs = now;
          showNoticeBar("MAT TAI! DANG NGAT...", ILI9341_RED, false);
        } else if (now - noLoadStartMs >= UNPLUG_TIMEOUT_MS) {
          stopChargingSession(STOP_UNPLUGGED);
          return;
        }
      } else if (noLoadStartMs != 0) {
        noLoadStartMs = 0;
        tft.fillRect(10, 195, 300, 24, ILI9341_BLACK);
      }
    }

    queueTelemetry(true, busV, currentMa / 1000.0f, powerMw / 1000.0f,
      totalEnergyMWh / 1000000.0f, (now - chargeStartMs) / 1000);

    if (now - lastDisplayMs >= 500) {
      lastDisplayMs = now;
      unsigned long elapsedSec = (now - chargeStartMs) / 1000;
      updateChargingMetrics(busV, currentMa, powerMw, elapsedSec, false);
    }
  }

  if (ENABLE_BACKEND_SESSIONS && startReplies) {
    Receipt completed{};
    if (xQueueReceive(stopReplies, &completed, 0) == pdTRUE) {
      sessionStore.remove("activeId");
      sessionStore.remove("pendingStop");
      sessionStore.remove("pendingStart");
      waitingSettlement = false;
      if (completed.valid) {
        displayedReceipt = completed;
        receiptShownAt = millis();
        drawReceiptScreen(displayedReceipt);
        if (completed.dueVnd > 0) xQueueOverwrite(receiptQueries, &completed);
      } else {
        drawStandbyScreen();
        showNoticeBar(completed.startCancelled ? "DA HUY YEU CAU - QUET LAI" : "XEM HOA DON TREN APP", ILI9341_CYAN);
      }
    }
    Receipt updated{};
    if (xQueueReceive(receiptUpdates, &updated, 0) == pdTRUE && displayedReceipt.valid && !isCharging &&
        strcmp(updated.sessionId, displayedReceipt.sessionId) == 0) {
      displayedReceipt = updated;
      receiptShownAt = millis();
      drawReceiptScreen(displayedReceipt);
      if (updated.dueVnd == 0) xQueueReset(receiptQueries);
      else xQueueOverwrite(receiptQueries, &updated);
    }
    const unsigned long receiptPeriod = displayedReceipt.dueVnd > 0 ? 60000UL : 20000UL;
    if (displayedReceipt.valid && millis() - receiptShownAt >= receiptPeriod) {
      displayedReceipt.valid = false;
      xQueueReset(receiptQueries);
      drawStandbyScreen();
    }
    StartReply orphan{};
    if (xQueueReceive(orphanRecoveryCommands, &orphan, 0) == pdTRUE &&
        !isCharging && !waitingAuthorization && !waitingSettlement && sessionId.isEmpty() &&
        networkUse.load() == NetworkUse::Idle) {
      waitingSettlement = xQueueOverwrite(recoveryQueries, &orphan) == pdTRUE;
      Serial.printf("[session-recovery] Doi soat phien cu %s\n", orphan.sessionId);
      if (!localStopLatched) showNoticeBar("DANG DOI SOAT PHIEN CU", ILI9341_ORANGE);
    }
    StartReply command{};
    if (xQueueReceive(remoteStops, &command, 0) == pdTRUE && sessionId == command.sessionId && isCharging) {
      stopChargingSession(STOP_REMOTE);
      return;
    }
    StartReply reply{};
    if (xQueueReceive(startReplies, &reply, 0) == pdTRUE) {
      handleLocalStopSwitch();
      waitingAuthorization = false;
      Serial.printf("[rfid-auth] HTTP %d sau %lu ms\n", reply.status, millis() - requestStartedMs);
      if (reply.sessionId[0]) {
        if (!localStopLatched && millis() - requestStartedMs < RFID_AUTH_TIMEOUT_MS && inaOk && !localProtectionLatched && !isCharging &&
            sessionStore.putString("activeId", reply.sessionId) == strlen(reply.sessionId)) {
          sessionId = reply.sessionId;
          beginLocalCharge(requestedUser, reply.energyLimitKwh);
        } else {
          if (!localStopLatched) showNoticeBar("QUA HAN - DANG DONG PHIEN", ILI9341_RED);
          // A late authorization must not energize the relay.
          finalizeBackendSession(reply.sessionId, 0, "user_stop", 0, NAN, NAN);
        }
      } else {
        if (reply.uncertain) {
          waitingSettlement = true;
          queuePendingStartCancellation();
        } else {
          sessionStore.remove("pendingStart");
        }
        if (reply.status == 202) {
          showNoticeBar("DA DOC THE - XAC NHAN TREN ADMIN", ILI9341_GREEN);
        } else {
          const char* message = reply.status == RFID_WIFI_UNAVAILABLE ? "ESP32 CHUA CO WI-FI" :
            reply.status == RFID_LAN_NAME_UNRESOLVED ? "KHONG TIM THAY MAY CHU LAN" :
            reply.status == RFID_BACKEND_READ_TIMEOUT ? "MAY CHU PHAN HOI CHAM" :
            reply.status == RFID_BACKEND_UNREACHABLE ? "KHONG KET NOI MAY CHU" :
            reply.status >= 500 ? "MAY CHU BAN - THU LAI" :
            reply.status == 201 ? "PHAN HOI KHONG HOP LE" :
            reply.status == 402 ? "NAP VI TOI THIEU 10.000 D" :
            reply.status == 403 ? "KIEM TRA LIEN KET THE" :
            reply.status == 404 ? "KIEM TRA DUONG DAN API" :
            reply.status == 409 ? "TRU HOAC TAI KHOAN BAN" :
            reply.status == 401 ? "KIEM TRA KHOA THIET BI" : "BACKEND TU CHOI SAC";
          showNoticeBar(message, ILI9341_RED);
        }
      }
    }
  }

  if (waitingAuthorization && !authorizationTimeoutShown && now - requestStartedMs >= RFID_AUTH_TIMEOUT_MS) {
    authorizationTimeoutShown = true;
    if (!localStopLatched) showNoticeBar("QUA HAN XAC THUC THE", ILI9341_RED);
  }
  if (!isCharging && !waitingAuthorization) {
    NetworkUse expected = NetworkUse::Charging;
    networkUse.compare_exchange_strong(expected, NetworkUse::Idle);
  }
  if (wifiSetupDisplay && xQueueReceive(wifiSetupDisplay, &currentSetupPage, 0) == pdTRUE) {
    if (currentSetupPage.active) drawWifiSetupScreen(currentSetupPage);
    else if (currentSetupPage.activationCode[0]) drawActivationCode(currentSetupPage);
    else if (!isCharging) {
      drawStandbyScreen();
      if (currentSetupPage.status[0]) showNoticeBar(currentSetupPage.status, ILI9341_RED);
      else if (waitingSettlement) showNoticeBar("DANG CHO DONG PHIEN CU", ILI9341_ORANGE);
    }
  }
  if (networkUse.load() == NetworkUse::Setup || localStopLatched || ignoreSwitchUntilRelease) return;
  if (errorNoticeVisible && millis() - errorNoticeAt >= ERROR_NOTICE_MS) {
    errorNoticeVisible = false;
    if (isCharging) tft.fillRect(10, 195, 300, 24, ILI9341_BLACK);
    else if (displayedReceipt.valid) drawReceiptScreen(displayedReceipt);
    else drawStandbyScreen();
  }
  if (stopScreenUntil) {
    if (static_cast<int32_t>(now - stopScreenUntil) < 0) return;
    stopScreenUntil = 0;
    drawStandbyScreen();
  }

  // 4. ĐỌC THẺ RFID (CHỐNG ĐỌC LẶP 1.5 GIÂY)
  if (now - lastScanMs < 1500) return;
  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial()) return;

  lastScanMs = now;
  bool readOk = false;
  String userId;
  if (ENABLE_BACKEND_SESSIONS) {
    char uid[21]{};
    for (byte i = 0; i < rfid.uid.size && i < 10; i++) {
      snprintf(uid + i * 2, 3, "%02X", rfid.uid.uidByte[i]);
    }
    userId = uid;
    readOk = userId.length() >= 4;
    Serial.println("[rfid-uid] " + userId);
  } else {
    userId = readUserIdFromBlock4(readOk);
  }

  if (!readOk || (!ENABLE_BACKEND_SESSIONS && !isRegisteredUser(userId))) {
    showNoticeBar("THE KHONG HOP LE!", ILI9341_RED);
  }
  else if (!isCharging) {
    handleLocalStopSwitch();
    if (localStopLatched) return;
    if (localProtectionLatched || !inaOk) {
      showNoticeBar("KHOA BAO VE - KIEM TRA", ILI9341_RED);
    } else if (!ENABLE_BACKEND_SESSIONS) {
      NetworkUse expected = NetworkUse::Idle;
      if (networkUse.compare_exchange_strong(expected, NetworkUse::Charging)) beginLocalCharge(userId, 0.0f);
    } else if (waitingSettlement) {
      const int status = settlementHttpStatus.load();
      const char* message = status == 409 || status == 404 ? "PHIEN CU CAN ADMIN DOI SOAT"
        : status == 401 ? "KIEM TRA KHOA THIET BI"
        : status < 0 || status >= 500 ? "CHUA DONG PHIEN CU - KIEM TRA MANG"
        : "DANG CHO DONG PHIEN CU";
      showNoticeBar(message, ILI9341_ORANGE);
    } else if (!waitingAuthorization && startJobs) {
      StartJob job{};
      strlcpy(job.uid, userId.c_str(), sizeof(job.uid));
      snprintf(job.requestId, sizeof(job.requestId), "%08lX%08lX",
        (unsigned long)esp_random(), (unsigned long)esp_random());
      requestedUser = userId;
      requestStartedMs = job.queuedAt = millis();
      authorizationTimeoutShown = false;
      NetworkUse expected = NetworkUse::Idle;
      if (networkUse.compare_exchange_strong(expected, NetworkUse::Charging)) {
        if (sessionStore.putString("pendingStart", job.requestId) == strlen(job.requestId)) {
          waitingAuthorization = xQueueSend(startJobs, &job, 0) == pdTRUE;
          if (!waitingAuthorization) sessionStore.remove("pendingStart");
        } else {
          showNoticeBar("KHONG LUU DUOC YEU CAU THE", ILI9341_RED);
        }
      }
      if (waitingAuthorization) showNoticeBar("DANG XAC THUC...", ILI9341_CYAN);
    }

  }
  else {
    if (userId.equals(activeUser)) {
      stopChargingSession(STOP_NORMAL);
    } else {
      showNoticeBar("DUNG THE DA MO PHIEN DE DUNG", ILI9341_ORANGE);
    }
  }

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
}