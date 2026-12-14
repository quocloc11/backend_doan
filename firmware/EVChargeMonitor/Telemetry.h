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
  unsigned long lastSend = millis() - 5000;
  for (;;) {
    wifi.tick();
    const unsigned long now = millis();
    if (now - lastSend < 5000) {
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    lastSend = now;
    const bool connected = wifi.ready();
    const String api = connected ? resolveLanApi(wifi.apiBase(), refreshAddress) : String();
    if (!api.length()) {
      refreshAddress = true;
      Serial.println(connected ? "[telemetry] Dang tim backend trong mang LAN" : "[telemetry] Dang cho Wi-Fi/cau hinh");
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    refreshAddress = false;
    const String url = api + "/device/chargers/" + wifi.chargerId();
    const String authorization = String("Bearer ") + wifi.deviceKey();
    TelemetrySample sample;
    if (xQueueReceive(telemetryQueue, &sample, 0) == pdTRUE) {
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
    if (ENABLE_BACKEND_SESSIONS && wifi.ready()) processSessionRequests(url, authorization);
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
