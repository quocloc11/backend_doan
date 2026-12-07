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

struct TelemetrySample {
  bool relayClosed;
  float voltage;
  float current;
  float powerW;
  float energyKwh;
  unsigned long elapsedSec;
};

static QueueHandle_t telemetryQueue = nullptr;

inline void queueTelemetry(bool relayClosed, float voltage = NAN, float current = NAN,
    float powerW = NAN, float energyKwh = NAN, unsigned long elapsedSec = 0) {
  if (telemetryQueue == nullptr) return;
  const TelemetrySample sample{relayClosed, voltage, current, powerW, energyKwh, elapsedSec};
  xQueueOverwrite(telemetryQueue, &sample);
}

inline void telemetryWorker(void *) {
  WiFi.setAutoReconnect(true);
  WiFi.begin(TELEMETRY_WIFI_SSID, TELEMETRY_WIFI_PASSWORD);
  const String url = String(TELEMETRY_API_BASE) + "/device/chargers/" +
    TELEMETRY_CHARGER_ID;
  const String authorization = String("Bearer ") + TELEMETRY_DEVICE_KEY;
  for (;;) {
    TelemetrySample sample;
    if (WiFi.status() == WL_CONNECTED && xQueueReceive(telemetryQueue, &sample, 0) == pdTRUE) {
      JsonDocument payload, response;
      payload["relayClosed"] = sample.relayClosed;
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
      Serial.printf("[telemetry] %s HTTP %d\n", TELEMETRY_CHARGER_ID, status);
      if (ENABLE_BACKEND_SESSIONS && status == 200 && response["data"]["stopRequested"] == true) {
        const char* id = response["data"]["sessionId"] | "";
        StartReply command{};
        if (*id && strlen(id) < sizeof(command.sessionId)) {
          strlcpy(command.sessionId, id, sizeof(command.sessionId));
          xQueueOverwrite(remoteStops, &command);
        }
      }
    } else if (WiFi.status() != WL_CONNECTED) {
      Serial.println("[telemetry] Dang cho Wi-Fi");
    }
    if (ENABLE_BACKEND_SESSIONS && WiFi.status() == WL_CONNECTED) processSessionRequests(url, authorization);
    vTaskDelay(pdMS_TO_TICKS(5000));
  }
}

inline void startTelemetry() {
  if (!initSessionLink()) return;
  telemetryQueue = xQueueCreate(1, sizeof(TelemetrySample));
  if (telemetryQueue == nullptr) return;
  if (xTaskCreate(telemetryWorker, "telemetry", 6144, nullptr, 1, nullptr) != pdPASS) {
    vQueueDelete(telemetryQueue);
    telemetryQueue = nullptr;
  }
}
