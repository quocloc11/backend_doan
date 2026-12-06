#pragma once
constexpr char TELEMETRY_WIFI_SSID[] = "CHANGE_ME";
constexpr char TELEMETRY_WIFI_PASSWORD[] = "CHANGE_ME";
constexpr char TELEMETRY_API_BASE[] = "http://192.168.1.13:5000/api";
constexpr char TELEMETRY_CHARGER_ID[] = "cc4108fbd134d9fe1cda079c";
constexpr char TELEMETRY_DEVICE_KEY[] = "CHANGE_ME";

// Keep 0 for telemetry. Set 1 only after the charger is configured for v2.
#define ENABLE_BACKEND_SESSIONS 0
