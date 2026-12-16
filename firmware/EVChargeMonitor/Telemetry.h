#pragma once
#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <math.h>
#include "TelemetryConfig.h"
#include "SessionLink.h"
#include "WifiSetup.h"

struct TelemetrySample {
  bool relayClosed;
  float voltage;
  float current;
  float powerW;
  float energyKwh;
  unsigned long elapsedSec;
};

static QueueHandle_t telemetryQueue = nullptr;
static QueueHandle_t wifiSetupDisplay = nullptr;
static bool forceWifiSetup = false;

inline void queueTelemetry(bool relayClosed, float voltage = NAN, float current = NAN,
    float powerW = NAN, float energyKwh = NAN, unsigned long elapsedSec = 0) {
  if (telemetryQueue == nullptr) return;
  const TelemetrySample sample{relayClosed, voltage, current, powerW, energyKwh, elapsedSec};
  xQueueOverwrite(telemetryQueue, &sample);
}

inline void telemetryWorker(void *) {
  WifiSetup wifi(wifiSetupDisplay);
  wifi.begin(forceWifiSetup);
  bool refreshAddress = true;
  constexpr unsigned long activeInterval = 5000;
  constexpr unsigned long idleInterval = 12000;
  constexpr unsigned long sessionRetryInterval = 5000;
  constexpr unsigned long backgroundSessionInterval = 12000;
  unsigned long lastSend = millis() - idleInterval;
  unsigned long lastSessionRequest = millis() - backgroundSessionInterval;
  bool sessionJobWasPending = false;
  bool lastRelayClosed = false;
  bool wasReady = false;
  for (;;) {
    wifi.tick();
    const unsigned long now = millis();
    const bool connected = wifi.ready();
    const bool justConnected = connected && !wasReady;
    wasReady = connected;
    if (justConnected) lastSend = now - idleInterval;
    TelemetrySample sample{};
    const bool hasSample = xQueuePeek(telemetryQueue, &sample, 0) == pdTRUE;
    const bool relayChanged = hasSample && sample.relayClosed != lastRelayClosed;
    const unsigned long heartbeatInterval = hasSample && sample.relayClosed ? activeInterval : idleInterval;
    const bool heartbeatDue = now - lastSend >= heartbeatInterval ||
      (relayChanged && now - lastSend >= sessionRetryInterval);
    const bool hasSessionJob = ENABLE_BACKEND_SESSIONS &&
      (uxQueueMessagesWaiting(startJobs) || uxQueueMessagesWaiting(stopJobs));
    const bool sessionDue = ENABLE_BACKEND_SESSIONS &&
      ((hasSessionJob && !sessionJobWasPending) || now - lastSessionRequest >=
      (hasSessionJob ? sessionRetryInterval : backgroundSessionInterval));
    sessionJobWasPending = hasSessionJob;
    if (!heartbeatDue && !sessionDue) {
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    const String api = connected ? resolveLanApi(wifi.apiBase(), refreshAddress) : String();
    if (!api.length()) {
      refreshAddress = true;
      if (heartbeatDue) lastSend = now;
      if (sessionDue) {
        lastSessionRequest = now;
        StartJob start{};
        if (ENABLE_BACKEND_SESSIONS && uxQueueMessagesWaiting(stopJobs) == 0 && xQueueReceive(startJobs, &start, 0) == pdTRUE) {
          StartReply reply{};
          reply.status = connected ? RFID_BACKEND_UNREACHABLE : RFID_WIFI_UNAVAILABLE;
          xQueueOverwrite(startReplies, &reply);
        }
      }
      if (heartbeatDue) Serial.println(connected ? "[telemetry] Dang tim backend trong mang LAN" : "[telemetry] Dang cho Wi-Fi/cau hinh");
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    refreshAddress = false;
    const String url = api + "/device/chargers/" + wifi.chargerId();
    const String authorization = String("Bearer ") + wifi.deviceKey();
    if (heartbeatDue && xQueueReceive(telemetryQueue, &sample, 0) == pdTRUE) {
      lastSend = millis();
      JsonDocument payload, response;
      payload["relayClosed"] = sample.relayClosed;
      payload["supportsWifiSetup"] = true;
      if (isfinite(sample.voltage)) {
        payload["voltage"] = sample.voltage;
        payload["simulatedVoltage"] = sample.voltage * 70.6f;
      }
      if (isfinite(sample.current)) payload["current"] = sample.current;
      if (isfinite(sample.powerW)) payload["powerW"] = sample.powerW;
      if (isfinite(sample.energyKwh)) payload["energyKwh"] = sample.energyKwh;
      if (sample.relayClosed) payload["elapsedSec"] = sample.elapsedSec;
      String body;
      serializeJson(payload, body);
      const int status = sendDeviceRequest(url + "/heartbeat", authorization, body, response);
      Serial.printf("[telemetry] %s HTTP %d\n", wifi.chargerId(), status);
      refreshAddress = status < 0;
      if (status == 200) lastRelayClosed = sample.relayClosed;
      if (status == 200 && response["data"]["openWifiSetup"] == true) wifi.openFromAdmin();
      if (ENABLE_BACKEND_SESSIONS && status == 200 && response["data"]["stopRequested"] == true) {
        const char* id = response["data"]["sessionId"] | "";
        StartReply command{};
        if (*id && strlen(id) < sizeof(command.sessionId)) {
          strlcpy(command.sessionId, id, sizeof(command.sessionId));
          xQueueOverwrite(remoteStops, &command);
        }
      }
    }
    if (sessionDue && hasSessionJob && wifi.ready()) {
      lastSessionRequest = millis();
      processSessionRequests(url, authorization);
    }
    if (sessionDue && !hasSessionJob && wifi.ready()) {
      lastSessionRequest = millis();
      processSessionRequests(url, authorization);
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

inline void startTelemetry(bool setupRequested) {
  forceWifiSetup = setupRequested;
  if (!initSessionLink()) return;
  telemetryQueue = xQueueCreate(1, sizeof(TelemetrySample));
  wifiSetupDisplay = xQueueCreate(1, sizeof(WifiSetupDisplay));
  if (!telemetryQueue || !wifiSetupDisplay ||
      xTaskCreate(telemetryWorker, "telemetry", 10240, nullptr, 1, nullptr) != pdPASS) {
    if (wifiSetupDisplay) vQueueDelete(wifiSetupDisplay);
    wifiSetupDisplay = nullptr;
    if (telemetryQueue) vQueueDelete(telemetryQueue);
    telemetryQueue = nullptr;
  }
}
