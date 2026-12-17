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
  bool noLocalSession;
};

static QueueHandle_t telemetryQueue = nullptr;
static QueueHandle_t wifiSetupDisplay = nullptr;
struct ApiChange { char url[129]; };
static QueueHandle_t apiChanges = nullptr;
static bool forceWifiSetup = false;

inline void queueTelemetry(bool relayClosed, float voltage = NAN, float current = NAN,
    float powerW = NAN, float energyKwh = NAN, unsigned long elapsedSec = 0, bool noLocalSession = false) {
  if (telemetryQueue == nullptr) return;
  const TelemetrySample sample{relayClosed, voltage, current, powerW, energyKwh, elapsedSec, noLocalSession};
  xQueueOverwrite(telemetryQueue, &sample);
}

inline void telemetryWorker(void *) {
  WifiSetup wifi(wifiSetupDisplay);
  wifi.begin(forceWifiSetup);
  bool refreshAddress = true;
  constexpr unsigned long activeInterval = 5000;
  constexpr unsigned long idleInterval = 12000;
  constexpr unsigned long sessionRetryInterval = 5000;
  constexpr unsigned long startRetryInterval = 350;
  constexpr unsigned long backgroundSessionInterval = 12000;
  unsigned long lastSend = millis() - idleInterval;
  unsigned long lastSessionRequest = millis() - backgroundSessionInterval;
  bool sessionJobWasPending = false;
  bool lastRelayClosed = false;
  bool wasReady = false;
  bool heartbeatConfirmed = false;
  uint8_t transportFailures = 0;
  unsigned long lastHeartbeatOk = 0;
  for (;;) {
    wifi.tick();
    ApiChange apiChange{};
    if (apiChanges && xQueueReceive(apiChanges, &apiChange, 0) == pdTRUE &&
        wifi.setApiFromUsb(apiChange.url)) {
      wasReady = false;
      refreshAddress = true;
    }
    const unsigned long now = millis();
    const bool connected = wifi.ready();
    const bool justConnected = connected && !wasReady;
    wasReady = connected;
    if (justConnected) {
      lastSend = now - idleInterval;
      heartbeatConfirmed = false;
      transportFailures = 0;
      refreshAddress = true;
      Serial.printf("[wifi] IP %s | API da luu %s\n", WiFi.localIP().toString().c_str(), wifi.apiBase());
    }
    TelemetrySample sample{};
    const bool hasSample = xQueuePeek(telemetryQueue, &sample, 0) == pdTRUE;
    const bool relayChanged = hasSample && sample.relayClosed != lastRelayClosed;
    const unsigned long heartbeatInterval = hasSample && sample.relayClosed ? activeInterval : idleInterval;
    const bool heartbeatDue = now - lastSend >= heartbeatInterval ||
      (relayChanged && now - lastSend >= sessionRetryInterval);
    const bool hasStartJob = ENABLE_BACKEND_SESSIONS && uxQueueMessagesWaiting(startJobs);
    const bool hasStopJob = ENABLE_BACKEND_SESSIONS &&
      (uxQueueMessagesWaiting(stopJobs) || uxQueueMessagesWaiting(recoveryQueries) || uxQueueMessagesWaiting(startCancellations));
    const bool hasSessionJob = hasStartJob || hasStopJob;
    const unsigned long jobInterval = hasStopJob ? sessionRetryInterval
      : hasStartJob ? startRetryInterval : backgroundSessionInterval;
    const bool sessionDue = ENABLE_BACKEND_SESSIONS &&
      ((hasSessionJob && !sessionJobWasPending) || now - lastSessionRequest >= jobInterval);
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
          reply.status = connected ? RFID_LAN_NAME_UNRESOLVED : RFID_WIFI_UNAVAILABLE;
          reply.uncertain = start.attempts > 0;
          xQueueOverwrite(startReplies, &reply);
        }
      }
      if (heartbeatDue && connected) Serial.printf("[lan] Khong tim thay %s qua mDNS\n", wifi.apiBase());
      else if (heartbeatDue) Serial.println("[telemetry] Dang cho Wi-Fi/cau hinh");
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    refreshAddress = false;
    const String url = api + "/device/chargers/" + wifi.chargerId();
    const String authorization = String("Bearer ") + wifi.deviceKey();
    const bool sessionFirst = sessionDue && (hasStopJob ||
      (hasStartJob && heartbeatConfirmed && now - lastHeartbeatOk < 20000));
    if (sessionFirst) {
      lastSessionRequest = millis();
      processSessionRequests(url, authorization);
    }
    if (heartbeatDue && xQueueReceive(telemetryQueue, &sample, 0) == pdTRUE) {
      lastSend = millis();
      JsonDocument payload, response;
      payload["relayClosed"] = sample.relayClosed;
      payload["supportsWifiSetup"] = true;
      if (sample.noLocalSession && networkUse.load() == NetworkUse::Idle) payload["noLocalSession"] = true;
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
      if (status < 0) {
        if (transportFailures < 2) ++transportFailures;
        refreshAddress = status == HTTPC_ERROR_CONNECTION_REFUSED || transportFailures >= 2;
      } else {
        transportFailures = 0;
      }
      if (status == 410 && url.startsWith("https://") &&
          response["code"] == "CHARGER_RELEASED" && !sample.relayClosed && sample.noLocalSession &&
          wifi.releasePairing()) {
        heartbeatConfirmed = false;
        wasReady = false;
        continue;
      }
      if (status == 200) {
        lastRelayClosed = sample.relayClosed;
        lastHeartbeatOk = millis();
        heartbeatConfirmed = true;
      }
      if (ENABLE_BACKEND_SESSIONS && status == 200) {
        const char* recoverId = response["data"]["recoverSessionId"] | "";
        StartReply recovery{};
        if (*recoverId && strlen(recoverId) < sizeof(recovery.sessionId)) {
          strlcpy(recovery.sessionId, recoverId, sizeof(recovery.sessionId));
          recovery.orphaned = true;
          xQueueOverwrite(orphanRecoveryCommands, &recovery);
        }
      }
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
    if (sessionDue && !sessionFirst && wifi.ready()) {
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
  apiChanges = xQueueCreate(1, sizeof(ApiChange));
  if (!telemetryQueue || !wifiSetupDisplay ||
      xTaskCreate(telemetryWorker, "telemetry", 10240, nullptr, 1, nullptr) != pdPASS) {
    if (wifiSetupDisplay) vQueueDelete(wifiSetupDisplay);
    wifiSetupDisplay = nullptr;
    if (telemetryQueue) vQueueDelete(telemetryQueue);
    telemetryQueue = nullptr;
  }
}
