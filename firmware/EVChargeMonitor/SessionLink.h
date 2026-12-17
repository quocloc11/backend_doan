#pragma once
#include <ArduinoJson.h>
#include <Preferences.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <atomic>

#ifndef ENABLE_BACKEND_SESSIONS
#define ENABLE_BACKEND_SESSIONS 0
#endif

constexpr unsigned long RFID_AUTH_TIMEOUT_MS = 8000;
constexpr int RFID_WIFI_UNAVAILABLE = -100;
constexpr int RFID_BACKEND_UNREACHABLE = -101;
constexpr int RFID_LAN_NAME_UNRESOLVED = -102;
constexpr int RFID_BACKEND_READ_TIMEOUT = -103;
struct StartJob { char uid[64]; char requestId[17]; unsigned long queuedAt; uint8_t attempts; };
struct StartReply { char sessionId[64]; int status; float energyLimitKwh; bool uncertain; bool orphaned; };
struct StartCancellation { char requestId[17]; };
struct StopJob { char sessionId[64]; float energyKwh; float voltage; float current; unsigned long elapsedSec; char reason[24]; };
constexpr size_t MAX_DEVICE_QR_SIZE = 57;
constexpr size_t MAX_DEVICE_QR_BYTES = (MAX_DEVICE_QR_SIZE * MAX_DEVICE_QR_SIZE + 7) / 8;

struct Receipt {
  char sessionId[64];
  char paymentCode[32];
  char paymentStatus[16];
  int64_t totalVnd, collectedVnd, dueVnd;
  unsigned long elapsedSec;
  float energyKwh;
  float averagePowerW;
  uint8_t qrSize;
  uint8_t qrBits[MAX_DEVICE_QR_BYTES];
  bool valid;
  bool startCancelled;
};
static QueueHandle_t startJobs, startReplies, stopJobs, stopReplies, remoteStops, receiptQueries, receiptUpdates, recoveryQueries;
static QueueHandle_t startCancellations, orphanRecoveryCommands;
static Preferences sessionStore;
static std::atomic<int> settlementHttpStatus{0};

inline bool confirmsClosedSession(const JsonDocument& response, const char* sessionId) {
  const char* confirmedId = response["data"]["sessionId"] | "";
  const char* status = response["data"]["status"] | "";
  return response["success"] == true && strcmp(confirmedId, sessionId) == 0 &&
    (strcmp(status, "completed") == 0 || strcmp(status, "stopped") == 0 ||
     strcmp(status, "faulted") == 0 || strcmp(status, "interrupted") == 0);
}

// All callers run on the network task. Restart an unsuccessful sync at
// intervals so that a failed DNS lookup or a network change can recover.
inline void startDeviceClockSync() {
#ifdef EV_DEVICE_CA_CERT
  static bool started = false;
  static unsigned long lastStart = 0;
  const unsigned long now = millis();
  if (time(nullptr) >= 1704067200 || (started && now - lastStart < 30000)) return;
  configTime(0, 0, "time.google.com", "pool.ntp.org", "time.cloudflare.com");
  started = true;
  lastStart = now;
  Serial.println("[https] Dang dong bo gio NTP");
#endif
}

inline int sendDeviceRequest(const String& url, const String& authorization,
    const String& body, JsonDocument& reply, uint16_t readTimeoutMs = 1500, uint16_t clockWaitMs = 4000) {
  WiFiClient localClient;
  WiFiClientSecure secureClient;
  WiFiClient* client = &localClient;
  const bool usesTls = url.startsWith("https://");
  if (usesTls) {
#ifdef EV_DEVICE_CA_CERT
    startDeviceClockSync();
    struct tm now{};
    if (!getLocalTime(&now, clockWaitMs)) {
      Serial.println("[https] Chua dong bo gio NTP. Kiem tra Internet va UDP 123 cua ESP32.");
      return -1;
    }
    secureClient.setCACert(EV_DEVICE_CA_CERT);
    secureClient.setHandshakeTimeout(5);
    client = &secureClient;
#else
    Serial.println("[https] Chua cau hinh CA trong TelemetryConfig.h");
    return -1;
#endif
  }
  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(readTimeoutMs);
  if (!http.begin(*client, url)) return -1;
  http.addHeader("Content-Type", "application/json");
  if (authorization.length()) http.addHeader("Authorization", authorization);
  const int status = body.length() ? http.POST(body) : http.GET();
  if (status < 0) {
    Serial.printf("[http] %d %s\n", status, HTTPClient::errorToString(status).c_str());
    if (usesTls && status == HTTPC_ERROR_CONNECTION_REFUSED) {
      char detail[160]{};
      const int tlsError = secureClient.lastError(detail, sizeof(detail));
      if (tlsError != 0) {
        Serial.printf("[https] TLS %d: %s\n", tlsError, detail);
      } else {
        int hostEnd = url.indexOf('/', 8);
        if (hostEnd < 0) hostEnd = url.length();
        const int portOffset = url.indexOf(':', 8);
        if (portOffset >= 0 && portOffset < hostEnd) hostEnd = portOffset;
        const String host = url.substring(8, hostEnd);
        IPAddress address;
        if (WiFi.hostByName(host.c_str(), address)) {
          Serial.printf("[https] DNS %s -> %s; khong mo duoc ket noi HTTPS.\n",
            host.c_str(), address.toString().c_str());
        } else {
          Serial.printf("[https] Khong phan giai DNS cho %s.\n", host.c_str());
        }
      }
    }
  }
  if (status >= 200 && status < 500) deserializeJson(reply, http.getString());
  http.end();
  return status;
}

inline int qrHexDigit(char digit) {
  if (digit >= '0' && digit <= '9') return digit - '0';
  if (digit >= 'a' && digit <= 'f') return digit - 'a' + 10;
  return -1;
}

inline Receipt parseReceipt(const JsonDocument& response, const char* sessionId) {
  Receipt result{};
  strlcpy(result.sessionId, sessionId, sizeof(result.sessionId));
  JsonVariantConst data = response["data"]["receipt"];
  const char* id = data["sessionId"] | "";
  if (strcmp(id, sessionId) != 0 || !data["totalVnd"].is<int64_t>()) return result;
  result.totalVnd = data["totalVnd"].as<int64_t>();
  result.collectedVnd = data["collectedVnd"] | int64_t(0);
  result.dueVnd = data["dueVnd"] | int64_t(0);
  result.elapsedSec = data["elapsedSec"] | 0UL;
  result.energyKwh = data["energyKwh"] | 0.0f;
  result.averagePowerW = data["averagePowerW"] | NAN;
  strlcpy(result.paymentStatus, data["paymentStatus"] | "", sizeof(result.paymentStatus));
  strlcpy(result.paymentCode, data["paymentCode"] | "", sizeof(result.paymentCode));
  JsonVariantConst qr = response["data"]["payment"]["qr"];
  const unsigned int size = qr["size"] | 0U;
  const char* hex = qr["hex"] | "";
  if (result.dueVnd > 0 && size >= 21 && size <= MAX_DEVICE_QR_SIZE && (size - 21) % 4 == 0) {
    const size_t bytes = (size * size + 7) / 8;
    if (strlen(hex) == bytes * 2) {
      result.qrSize = size;
      for (size_t index = 0; index < bytes; index++) {
        const int high = qrHexDigit(hex[index * 2]);
        const int low = qrHexDigit(hex[index * 2 + 1]);
        if (high < 0 || low < 0) {
          result.qrSize = 0;
          break;
        }
        result.qrBits[index] = (high << 4) | low;
      }
    }
  }
  result.valid = true;
  return result;
}

inline void pollReceipt(const String& base, const String& auth) {
  Receipt latest{};
  if (xQueuePeek(receiptQueries, &latest, 0) != pdTRUE) return;
  JsonDocument response;
  if (sendDeviceRequest(base + "/sessions/" + latest.sessionId + "/receipt", auth, "", response) == 200) {
    const Receipt update = parseReceipt(response, latest.sessionId);
    if (update.valid && (strcmp(update.paymentStatus, latest.paymentStatus) != 0 ||
        update.collectedVnd != latest.collectedVnd || update.dueVnd != latest.dueVnd || update.qrSize != latest.qrSize ||
        memcmp(update.qrBits, latest.qrBits, sizeof(update.qrBits)) != 0)) {
      xQueueOverwrite(receiptUpdates, &update);
    }
  }
}

inline size_t saveStop(const StopJob& job) {
  return sessionStore.putBytes("pendingStop", &job, sizeof(job));
}

inline bool queuePendingStartCancellation() {
  const String pending = sessionStore.getString("pendingStart", "");
  if (!startCancellations || pending.length() != 16) return false;
  StartCancellation request{};
  strlcpy(request.requestId, pending.c_str(), sizeof(request.requestId));
  settlementHttpStatus.store(0);
  return xQueueOverwrite(startCancellations, &request) == pdTRUE;
}

inline void processSessionRequests(const String& base, const String& auth) {
  StopJob stop;
  if (xQueuePeek(stopJobs, &stop, 0) == pdTRUE) {
    JsonDocument request, reply;
    request["relayClosed"] = false;
    request["energyKwh"] = stop.energyKwh;
    request["reason"] = stop.reason;
    request["elapsedSec"] = stop.elapsedSec;
    if (isfinite(stop.voltage)) request["voltage"] = stop.voltage;
    if (isfinite(stop.current)) request["current"] = stop.current;
    String body;
    serializeJson(request, body);
    int status = sendDeviceRequest(base + "/sessions/" + stop.sessionId + "/stop", auth, body, reply, 5000);
    const char* message = reply["message"] | "";
    Serial.printf("[session-stop] %s HTTP %d %.180s\n", stop.sessionId, status, message);
    settlementHttpStatus.store(status);
    if (status == 200 && confirmsClosedSession(reply, stop.sessionId)) {
      xQueueReceive(stopJobs, &stop, 0);
      const Receipt receipt = parseReceipt(reply, stop.sessionId);
      xQueueOverwrite(stopReplies, &receipt);
    }
    return;
  }

  StartReply recovery{};
  if (xQueuePeek(recoveryQueries, &recovery, 0) == pdTRUE) {
    JsonDocument reply;
    const int status = sendDeviceRequest(base + "/sessions/" + recovery.sessionId + "/stop", auth,
      recovery.orphaned ? "{\"relayClosed\":false,\"reason\":\"device_recovery\",\"noLocalSession\":true}"
                        : "{\"relayClosed\":false,\"reason\":\"device_recovery\"}", reply, 5000);
    settlementHttpStatus.store(status);
    const char* message = reply["message"] | "";
    Serial.printf("[session-recovery] %s HTTP %d %.180s\n", recovery.sessionId, status, message);
    if (status == 200 && confirmsClosedSession(reply, recovery.sessionId)) {
      xQueueReceive(recoveryQueries, &recovery, 0);
      const Receipt receipt = parseReceipt(reply, recovery.sessionId);
      xQueueOverwrite(stopReplies, &receipt);
    }
    return;
  }

  StartCancellation cancellation{};
  if (xQueuePeek(startCancellations, &cancellation, 0) == pdTRUE) {
    JsonDocument payload, reply;
    payload["requestId"] = cancellation.requestId;
    payload["relayClosed"] = false;
    String body;
    serializeJson(payload, body);
    const int status = sendDeviceRequest(base + "/start/cancel", auth, body, reply, 5000);
    settlementHttpStatus.store(status);
    Serial.printf("[start-cancel] %s HTTP %d\n", cancellation.requestId, status);
    const char* confirmedId = reply["data"]["requestId"] | "";
    if (status == 200 && reply["success"] == true && strcmp(confirmedId, cancellation.requestId) == 0) {
      xQueueReceive(startCancellations, &cancellation, 0);
      Receipt acknowledgement{};
      acknowledgement.startCancelled = true;
      xQueueOverwrite(stopReplies, &acknowledgement);
    }
    return;
  }

  StartJob start;
  if (xQueueReceive(startJobs, &start, 0) != pdTRUE) {
    pollReceipt(base, auth);
    return;
  }
  JsonDocument request, response;
  request["rfidUid"] = start.uid;
  request["requestId"] = start.requestId;
  request["supportsWalletLimit"] = true;
  String body;
  serializeJson(request, body);
  const int status = sendDeviceRequest(base + "/start", auth, body, response, 4000);
  const char* sessionId = response["data"]["sessionId"] | "";
  StartReply result{};
  result.status = status;
  if (status == 201 && response["data"]["allowed"] == true && sessionId[0] && strlen(sessionId) < sizeof(result.sessionId)) {
    strlcpy(result.sessionId, sessionId, sizeof(result.sessionId));
    result.energyLimitKwh = response["data"]["energyLimitKwh"] | 0.0f;
  } else if (status < 0 || status >= 500 || status == 201) {
    // Retry with the same ID to recover an authorization whose response was lost.
    if (++start.attempts < 2 && millis() - start.queuedAt < RFID_AUTH_TIMEOUT_MS) {
      xQueueOverwrite(startJobs, &start);
      return;
    }
    result.uncertain = true;
    if (status == HTTPC_ERROR_READ_TIMEOUT) result.status = RFID_BACKEND_READ_TIMEOUT;
    else if (status < 0) result.status = RFID_BACKEND_UNREACHABLE;
  }
  if (!result.sessionId[0] && start.attempts && status != 202) result.uncertain = true;
  const char* message = response["message"] | "";
  Serial.printf("[session-start] HTTP %d%s%.180s\n", status, message[0] ? " - " : "", message);
  xQueueOverwrite(startReplies, &result);
}

inline bool initSessionLink() {
  if (!ENABLE_BACKEND_SESSIONS) return true;
  if (!sessionStore.begin("evsession", false)) return false;
  startJobs = xQueueCreate(1, sizeof(StartJob));
  startCancellations = xQueueCreate(1, sizeof(StartCancellation));
  orphanRecoveryCommands = xQueueCreate(1, sizeof(StartReply));
  startReplies = xQueueCreate(1, sizeof(StartReply));
  stopJobs = xQueueCreate(1, sizeof(StopJob));
  stopReplies = xQueueCreate(1, sizeof(Receipt));
  receiptQueries = xQueueCreate(1, sizeof(Receipt));
  receiptUpdates = xQueueCreate(1, sizeof(Receipt));
  recoveryQueries = xQueueCreate(1, sizeof(StartReply));
  remoteStops = xQueueCreate(1, sizeof(StartReply));
  if (!startJobs || !startCancellations || !orphanRecoveryCommands || !startReplies || !stopJobs || !stopReplies || !remoteStops || !receiptQueries || !receiptUpdates || !recoveryQueries) return false;
  StopJob pending{};
  if (sessionStore.getBytesLength("pendingStop") == sizeof(pending) &&
      sessionStore.getBytes("pendingStop", &pending, sizeof(pending)) == sizeof(pending)) {
    xQueueOverwrite(stopJobs, &pending);
  }
  return true;
}
