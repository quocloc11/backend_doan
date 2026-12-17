#pragma once

#include "DeviceCaLetsEncrypt.h"
#define EV_DEVICE_CA_CERT DEVICE_CA_LETS_ENCRYPT

#define ENABLE_BACKEND_SESSIONS 1
#define EV_SIMPLE_WIFI_SETUP 1

constexpr char TELEMETRY_WIFI_SSID[] = "CHANGE_ME";
constexpr char TELEMETRY_WIFI_PASSWORD[] = "CHANGE_ME";
constexpr char TELEMETRY_API_BASE[] = "https://backend-doan.vercel.app/api";
constexpr char TELEMETRY_CHARGER_ID[] = "";
constexpr char TELEMETRY_DEVICE_KEY[] = "CHANGE_ME";
