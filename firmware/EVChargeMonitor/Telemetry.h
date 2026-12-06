#pragma once
#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <math.h>
#include "TelemetryConfig.h"

struct TelemetrySample {
  bool relayClosed;
  float voltage;
  float current;
};

static QueueHandle_t telemetryQueue = nullptr;

inline void queueTelemetry(bool relayClosed, float voltage = NAN, float current = NAN) {
  if (telemetryQueue == nullptr) return;
  const TelemetrySample sample{relayClosed, voltage, current};
  xQueueOverwrite(telemetryQueue, &sample);
}

inline void telemetryWorker(void *) {
  WiFi.setAutoReconnect(true);
  WiFi.begin(TELEMETRY_WIFI_SSID, TELEMETRY_WIFI_PASSWORD);
  const String url = String(TELEMETRY_API_BASE) + "/device/chargers/" +
    TELEMETRY_CHARGER_ID + "/heartbeat";
  const String authorization = String("Bearer ") + TELEMETRY_DEVICE_KEY;
  for (;;) {
    TelemetrySample sample;
    if (WiFi.status() == WL_CONNECTED && xQueueReceive(telemetryQueue, &sample, 0) == pdTRUE) {
      WiFiClient client;
      HTTPClient http;
      http.setConnectTimeout(1500);
      http.setTimeout(1500);
      if (http.begin(client, url)) {
        String body = sample.relayClosed ? "{\"relayClosed\":true" : "{\"relayClosed\":false";
        if (isfinite(sample.voltage)) body += String(",\"voltage\":") + String(sample.voltage, 3);
        if (isfinite(sample.current)) body += String(",\"current\":") + String(sample.current, 4);
        body += '}';
        http.addHeader("Content-Type", "application/json");
        http.addHeader("Authorization", authorization);
        const int status = http.POST(body);
        Serial.printf("[telemetry] %s HTTP %d\n", TELEMETRY_CHARGER_ID, status);
        http.end();
      }
    } else if (WiFi.status() != WL_CONNECTED) {
      Serial.println("[telemetry] Dang cho Wi-Fi");
    }
    vTaskDelay(pdMS_TO_TICKS(5000));
  }
}

inline void startTelemetry() {
  telemetryQueue = xQueueCreate(1, sizeof(TelemetrySample));
  if (telemetryQueue == nullptr) return;
  if (xTaskCreate(telemetryWorker, "telemetry", 6144, nullptr, 1, nullptr) != pdPASS) {
    vQueueDelete(telemetryQueue);
    telemetryQueue = nullptr;
  }
}
