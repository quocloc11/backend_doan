#pragma once
#include <ArduinoJson.h>
#include <Preferences.h>

#ifndef ENABLE_BACKEND_SESSIONS
#define ENABLE_BACKEND_SESSIONS 0
#endif

struct StartJob { char uid[64]; char requestId[17]; };
struct StartReply { char sessionId[64]; int status; };
struct StopJob { char sessionId[64]; float energyKwh; float voltage; float current; unsigned long elapsedSec; char reason[24]; };
static QueueHandle_t startJobs, startReplies, stopJobs, stopReplies, remoteStops;
static Preferences sessionStore;

inline int sendDeviceRequest(const String& url, const String& authorization,
    const String& body, JsonDocument& reply) {
  WiFiClient client;
  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(1500);
  if (!http.begin(client, url)) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", authorization);
  const int status = http.POST(body);
  if (status >= 200 && status < 300) deserializeJson(reply, http.getString());
  http.end();
  return status;
}

inline size_t saveStop(const StopJob& job) {
  return sessionStore.putBytes("pendingStop", &job, sizeof(job));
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
    int status = sendDeviceRequest(base + "/sessions/" + stop.sessionId + "/stop", auth, body, reply);
    Serial.printf("[session-stop] HTTP %d\n", status);
    if (status == 200) {
      xQueueReceive(stopJobs, &stop, 0);
      xQueueOverwrite(stopReplies, &stop);
    }
    return;
  }

  StartJob start;
  if (xQueueReceive(startJobs, &start, 0) != pdTRUE) return;
  JsonDocument request, response;
  request["rfidUid"] = start.uid;
  request["requestId"] = start.requestId;
  String body;
  serializeJson(request, body);
  const int status = sendDeviceRequest(base + "/start", auth, body, response);
  const char* sessionId = response["data"]["sessionId"] | "";
  StartReply result{};
  result.status = status;
  if (status == 201 && response["data"]["allowed"] == true && strlen(sessionId) < sizeof(result.sessionId)) {
    strlcpy(result.sessionId, sessionId, sizeof(result.sessionId));
  } else if (status < 0 || status >= 500 || status == 201) {
    // Repeat the same request. The main loop can reject late authorization.
    xQueueOverwrite(startJobs, &start);
    return;
  }
  Serial.printf("[session-start] HTTP %d\n", status);
  xQueueOverwrite(startReplies, &result);
}

inline bool initSessionLink() {
  if (!ENABLE_BACKEND_SESSIONS) return true;
  if (!sessionStore.begin("evsession", false)) return false;
  startJobs = xQueueCreate(1, sizeof(StartJob));
  startReplies = xQueueCreate(1, sizeof(StartReply));
  stopJobs = xQueueCreate(1, sizeof(StopJob));
  stopReplies = xQueueCreate(1, sizeof(StopJob));
  remoteStops = xQueueCreate(1, sizeof(StartReply));
  if (!startJobs || !startReplies || !stopJobs || !stopReplies || !remoteStops) return false;
  StopJob pending{};
  if (sessionStore.getBytesLength("pendingStop") == sizeof(pending) &&
      sessionStore.getBytes("pendingStop", &pending, sizeof(pending)) == sizeof(pending)) {
    xQueueOverwrite(stopJobs, &pending);
  }
  return true;
}
