#pragma once

#include <Arduino.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <atomic>
#include "TelemetryConfig.h"

enum class NetworkUse : uint32_t { Idle, Charging, Setup };
static std::atomic<NetworkUse> networkUse{NetworkUse::Idle};

struct WifiSetupDisplay {
  bool active;
  char ssid[24];
  char password[13];
};

class WifiSetup {
 public:
  explicit WifiSetup(QueueHandle_t display) : displayQueue(display) {}

  void begin(bool forceSetup) {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    copySettings(current, TELEMETRY_WIFI_SSID, TELEMETRY_WIFI_PASSWORD, TELEMETRY_API_BASE);
    if (storage.begin("ev_wifi", false)) {
      const size_t read = storage.getBytesLength("settings") == sizeof(saved)
        ? storage.getBytes("settings", &saved, sizeof(saved)) : 0;
      if (read == sizeof(saved) && saved.ssid[32] == '\0' && saved.password[64] == '\0' &&
          saved.api[128] == '\0' && saved.ssid[0] && validApi(saved.api)) current = saved;
    }
    reconnect();
    if (forceSetup || !current.ssid[0] || strcmp(current.ssid, "CHANGE_ME") == 0) open();
  }

  void tick() {
    const unsigned long now = millis();
    if (!portal.active) {
      if (WiFi.status() == WL_CONNECTED) disconnectedAt = now;
      else if (now - disconnectedAt >= 25000) open();
      return;
    }

    server.handleClient();
    if (testing && now - testedAt >= 1000 && WiFi.status() == WL_CONNECTED && WiFi.SSID() == candidate.ssid) {
      if (storage.putBytes("settings", &candidate, sizeof(candidate)) == sizeof(candidate)) {
        current = candidate;
        result = "Da luu. ESP32 da ket noi Wi-Fi. Hay kiem tra trang thai tru tren Admin.";
        closeAt = now;
        closing = true;
      } else {
        result = "Khong ghi duoc bo nho ESP32. Cau hinh cu van duoc giu.";
        reconnect();
      }
      testing = false;
    } else if (testing && now - testedAt >= 25000) {
      testing = false;
      result = "Khong ket noi duoc. Kiem tra ten mang 2.4 GHz va mat khau, roi thu lai.";
      reconnect();
    }

    if ((closing && now - closeAt >= 10000) || (!testing && now - activityAt >= 600000)) close();
  }

  void openFromAdmin() { open(); }

  bool ready() const { return !portal.active && WiFi.status() == WL_CONNECTED; }
  const char* apiBase() const { return current.api; }

 private:
  struct Settings {
    char ssid[33]{};
    char password[65]{};
    char api[129]{};
  };

  QueueHandle_t displayQueue;
  Preferences storage;
  WebServer server{IPAddress(192, 168, 4, 1), 80};
  Settings current{}, saved{}, candidate{};
  WifiSetupDisplay portal{};
  unsigned long disconnectedAt = 0, activityAt = 0, testedAt = 0, closeAt = 0;
  bool testing = false, closing = false;
  char formToken[17]{};
  const char* result = "";

  static void copySettings(Settings& target, const char* ssid, const char* password, const char* api) {
    strlcpy(target.ssid, ssid, sizeof(target.ssid));
    strlcpy(target.password, password, sizeof(target.password));
    strlcpy(target.api, api, sizeof(target.api));
  }

  static bool validApi(const String& api) {
    if (api.length() > 128 || !api.startsWith("http://") || !api.endsWith("/api")) return false;
    const String authority = api.substring(7, api.length() - 4);
    const int colon = authority.indexOf(':');
    const String host = colon < 0 ? authority : authority.substring(0, colon);
    if (!host.length() || host.equalsIgnoreCase("localhost") || host.startsWith("127.") || host == "0.0.0.0") return false;
    for (unsigned int i = 0; i < host.length(); ++i) {
      const char c = host[i];
      if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') || c == '-' || c == '.')) return false;
    }
    if (colon < 0) return true;
    const String port = authority.substring(colon + 1);
    if (!port.length() || port.length() > 5) return false;
    for (unsigned int i = 0; i < port.length(); ++i) if (port[i] < '0' || port[i] > '9') return false;
    return port.toInt() > 0 && port.toInt() <= 65535;
  }

  void reconnect() {
    WiFi.setAutoReconnect(true);
    WiFi.disconnect(false, false);
    if (current.ssid[0] && strcmp(current.ssid, "CHANGE_ME") != 0) WiFi.begin(current.ssid, current.password);
    disconnectedAt = millis();
  }

  bool fromSetupNetwork() {
    return server.client().localIP() == WiFi.softAPIP();
  }

  void showPage(int status = 200) {
    server.sendHeader("Cache-Control", "no-store");
    String html = F("<!doctype html><html lang=vi><meta charset=utf-8>"
      "<meta name=viewport content='width=device-width,initial-scale=1'>"
      "<title>Cấu hình trụ sạc</title><style>body{font:16px system-ui;margin:32px auto;"
      "padding:0 20px;max-width:460px;color:#123}label{display:block;margin:16px 0}"
      "input,button{display:block;box-sizing:border-box;width:100%;padding:12px;"
      "font:inherit;margin-top:6px}button{background:#076653;color:white;border:0;"
      "border-radius:8px}</style><h1>Cấu hình Wi-Fi</h1>");
    if (testing) html += F("<meta http-equiv=refresh content=3><p role=status>Đang thử kết nối…</p>");
    else if (*result) html += String("<p role=status>") + result + "</p>";
    if (!testing && !closing) {
      html += F("<form method=post action=/save><input type=hidden name=token value='");
      html += formToken;
      html += F("'><label>Tên Wi-Fi (2.4 GHz)"
        "<input name=ssid maxlength=32 required></label><label>Mật khẩu Wi-Fi"
        "<input name=password type=password maxlength=64></label><label>Địa chỉ backend"
        "<input name=api maxlength=128 placeholder='http://192.168.1.13:5000/api'>"
        "</label><small>Để trống để dùng địa chỉ đã lưu.</small>"
        "<button>Lưu và kết nối</button></form>");
    }
    server.send(status, "text/html; charset=utf-8", html);
  }

  void save() {
    if (!fromSetupNetwork() || server.arg("token") != formToken) { server.send(403); return; }
    if (testing || closing) { showPage(409); return; }
    const String ssid = server.arg("ssid");
    const String password = server.arg("password");
    String api = server.arg("api");
    api.trim();
    if (!api.length()) api = current.api;
    if (api.endsWith("/")) api.remove(api.length() - 1);
    if (!ssid.length() || ssid.length() > 32 || strlen(ssid.c_str()) != ssid.length() || strlen(password.c_str()) != password.length() ||
        (password.length() && (password.length() < 8 || password.length() > 64)) || !validApi(api)) {
      result = "Ten mang, mat khau hoac dia chi API khong hop le. Dung http://may-chu:5000/api.";
      showPage(400);
      return;
    }

    copySettings(candidate, ssid.c_str(), password.c_str(), api.c_str());
    activityAt = testedAt = millis();
    testing = true;
    result = "";
    server.sendHeader("Location", "/", true);
    server.send(303);
    WiFi.setAutoReconnect(false);
    WiFi.disconnect(false, false);
    WiFi.begin(candidate.ssid, candidate.password);
  }

  void open() {
    NetworkUse expected = NetworkUse::Idle;
    if (!networkUse.compare_exchange_strong(expected, NetworkUse::Setup)) return;
    const uint32_t suffix = static_cast<uint32_t>(ESP.getEfuseMac() >> 24) & 0xFFFFFF;
    snprintf(portal.ssid, sizeof(portal.ssid), "EV-Setup-%06lX", static_cast<unsigned long>(suffix));
    snprintf(portal.password, sizeof(portal.password), "%08lX%04lX",
      static_cast<unsigned long>(esp_random()), static_cast<unsigned long>(esp_random() & 0xFFFF));
    snprintf(formToken, sizeof(formToken), "%08lX%08lX",
      static_cast<unsigned long>(esp_random()), static_cast<unsigned long>(esp_random()));
    WiFi.mode(WIFI_AP_STA);
    if (!WiFi.softAP(portal.ssid, portal.password, 1, false, 1)) {
      WiFi.mode(WIFI_STA);
      networkUse.store(NetworkUse::Idle);
      disconnectedAt = millis();
      Serial.println("[wifi-setup] Khong khoi dong duoc diem phat.");
      return;
    }
    if (!routesRegistered) {
      server.on("/", HTTP_GET, [this]() {
        if (!fromSetupNetwork()) { server.send(403); return; }
        activityAt = millis();
        showPage();
      });
      server.on("/save", HTTP_POST, [this]() { save(); });
      routesRegistered = true;
    }
    server.begin();
    portal.active = true;
    activityAt = millis();
    xQueueOverwrite(displayQueue, &portal);
    Serial.printf("[wifi-setup] %s | 192.168.4.1 | Mat khau tren TFT\n", portal.ssid);
  }

  void close() {
    server.stop();
    WiFi.softAPdisconnect(true);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    portal = {};
    result = "";
    closing = false;
    disconnectedAt = millis();
    xQueueOverwrite(displayQueue, &portal);
    networkUse.store(NetworkUse::Idle);
  }

  bool routesRegistered = false;
};
