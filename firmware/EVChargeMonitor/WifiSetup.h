#pragma once

#include <Arduino.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_system.h>
#include <mbedtls/md.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <atomic>
#include <ctype.h>
#include "TelemetryConfig.h"
#include "SessionLink.h"
#include "LanApi.h"

enum class NetworkUse : uint32_t { Idle, Charging, Setup };
static std::atomic<NetworkUse> networkUse{NetworkUse::Idle};

struct WifiSetupDisplay {
  bool active;
  char ssid[24];
  char password[13];
  char status[32];
  char activationCode[13];
};

class WifiSetup {
 public:
  explicit WifiSetup(QueueHandle_t display) : displayQueue(display) {}

  void begin(bool forceSetup) {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    copySettings(current, TELEMETRY_WIFI_SSID, TELEMETRY_WIFI_PASSWORD, TELEMETRY_API_BASE);
    if (!validApi(current.api)) strlcpy(current.api, "http://ev-charge.local:5000/api", sizeof(current.api));
    strlcpy(current.id, TELEMETRY_CHARGER_ID, sizeof(current.id));
    strlcpy(current.key, TELEMETRY_DEVICE_KEY, sizeof(current.key));
    if (storage.begin("ev_wifi", false)) {
      if (storage.getBool("released", false)) {
        current.id[0] = 0;
        current.key[0] = 0;
      }
      Settings saved{};
      if (storage.getBytesLength("provisioned") == sizeof(saved) &&
          storage.getBytes("provisioned", &saved, sizeof(saved)) == sizeof(saved) &&
          saved.ssid[32] == 0 && saved.password[64] == 0 && saved.api[128] == 0 &&
          saved.id[120] == 0 && saved.key[64] == 0 && saved.id[0] && saved.key[0] &&
          saved.ssid[0] && validApi(saved.api)) {
        current = saved;
      } else {
        NetworkSettings old{};
        if (storage.getBytesLength("settings") == sizeof(old) &&
            storage.getBytes("settings", &old, sizeof(old)) == sizeof(old) &&
            old.ssid[32] == 0 && old.password[64] == 0 && old.api[128] == 0 && old.ssid[0] && validApi(old.api)) {
          copySettings(current, old.ssid, old.password, old.api);
        }
      }
    }
    reconnect();
    if (forceSetup || !current.ssid[0] || strcmp(current.ssid, "CHANGE_ME") == 0) open();
  }

  void tick() {
    if (WiFi.status() == WL_CONNECTED &&
        (strncmp(TELEMETRY_API_BASE, "https://", 8) == 0 || strncmp(current.api, "https://", 8) == 0)) {
      startDeviceClockSync();
    }
    if (!portal.active) {
      const unsigned long now = millis();
      if (WiFi.status() == WL_CONNECTED) {
        disconnectedAt = now;
        if (!paired() && strncmp(current.api, "https://", 8) == 0) pollActivation(now);
      }
      else if (now - disconnectedAt >= 25000) open();
      return;
    }

    pollNetworkScan();
    dns.processNextRequest();
    server.handleClient();
    // GET and POST handlers can advance activityAt or testedAt while serving a request.
    const unsigned long now = millis();
    if (setupNoticeActive && now - setupNoticeAt >= 4000) {
      setupNoticeActive = false;
      updateDisplay("CHO DIEN THOAI KET NOI");
    }
    if (testing && !connectionStarted && now - testedAt >= 750) {
      // Let the browser receive the redirect before STA association can move the AP channel.
      connectionStarted = true;
      testedAt = now;
      WiFi.begin(candidate.ssid, candidate.password);
    }
    if (testing && connectionStarted && now - testedAt >= 1000 && WiFi.status() == WL_CONNECTED && WiFi.SSID() == candidate.ssid) {
      const bool checkingApi = strcmp(candidate.api, current.api) != 0;
      const int pairingStatus = testingPair || checkingApi ? verifyPairing() : 200;
      if (pairingStatus != 200) {
        const bool invalidCode = pairingStatus == 401 || pairingStatus == 403;
        result = !testingPair ? "Da vao Wi-Fi nhung API chua phan hoi hop le. Dia chi cu van duoc giu."
          : invalidCode ? "Ma ghep bi tu choi. Hay lay ma moi trong ung dung."
          : "Da vao Wi-Fi nhung chua ghep duoc. Kiem tra may chu va thu lai.";
        testing = false;
        returnToSetup(!testingPair ? "KIEM TRA DIA CHI MAY CHU"
          : invalidCode ? "MA GHEP BI TU CHOI" : "CHUA GHEP DUOC MAY CHU");
        return;
      }
      const bool wifiOnly = !paired() && !testingPair;
      const bool saved = wifiOnly
        ? storage.putBytes("settings", static_cast<const NetworkSettings*>(&candidate), sizeof(NetworkSettings)) == sizeof(NetworkSettings)
        : storage.putBytes("provisioned", &candidate, sizeof(candidate)) == sizeof(candidate);
      if (saved) {
        current = candidate;
        if (wifiOnly) {
          result = "Đã lưu Wi-Fi. Bạn có thể ghép trụ sau khi có mã kích hoạt.";
          closeAt = millis();
          closing = true;
          updateDisplay("WI-FI OK - CHO GHEP TRU");
        } else {
          result = "Da luu. ESP32 da ket noi Wi-Fi. Quay lai ung dung de kiem tra kich hoat.";
          closeAt = millis();
          closing = true;
          updateDisplay("DA KET NOI WI-FI");
        }
      } else {
        result = "Khong ghi duoc bo nho ESP32. Cau hinh cu van duoc giu.";
        returnToSetup("LOI LUU CAU HINH");
      }
      testing = false;
    } else if (testing && connectionStarted && now - testedAt >= 25000) {
      testing = false;
      result = "Khong ket noi duoc. Kiem tra ten mang 2.4 GHz va mat khau, roi thu lai.";
      returnToSetup("KIEM TRA WI-FI / MAT KHAU");
    }

    const unsigned long afterWork = millis();
    if (closing && afterWork - closeAt >= 20000) {
      Serial.println("[wifi-setup] Dong diem phat sau khi luu cau hinh.");
      close();
    } else if (!closing && !testing && !scanning && afterWork - activityAt >= 600000) {
      Serial.println("[wifi-setup] Dong diem phat do khong thao tac.");
      close();
    }
  }

  void openFromAdmin() { open(); }

  bool ready() const { return paired() && !portal.active && WiFi.status() == WL_CONNECTED; }
  const char* apiBase() const { return current.api; }
  const char* chargerId() const { return current.id; }
  const char* deviceKey() const { return current.key; }

  bool releasePairing() {
    if (sessionStore.getString("activeId", "").length() || sessionStore.getBytesLength("pendingStop") ||
        sessionStore.getString("pendingStart", "").length()) return false;
    if (storage.isKey("activateKey") && !storage.remove("activateKey")) return false;
    if (storage.putBytes("settings", static_cast<const NetworkSettings*>(&current), sizeof(NetworkSettings)) != sizeof(NetworkSettings) ||
        !storage.putBool("released", true) ||
        (storage.isKey("provisioned") && !storage.remove("provisioned"))) return false;
    current.id[0] = 0;
    current.key[0] = 0;
    memset(activationKey, 0, sizeof(activationKey));
    portal.activationCode[0] = 0;
    activationPolled = false;
    Serial.println("[commissioning] Da go ghep tru. Dang tao ma lien ket moi.");
    return true;
  }

  bool setApiFromUsb(const char* value) {
    const bool localChange = localHttpApi(current.api) && localHttpApi(value);
    const bool cloudChange = validApi(value) && String(value).startsWith("https://") &&
      strcmp(value, TELEMETRY_API_BASE) == 0;
    if (!ready() || (!localChange && !cloudChange)) {
      Serial.println("[api-usb] Can Wi-Fi va URL HTTP noi bo hoac HTTPS dung voi TELEMETRY_API_BASE.");
      return false;
    }
    NetworkUse expected = NetworkUse::Idle;
    if (!networkUse.compare_exchange_strong(expected, NetworkUse::Setup)) {
      Serial.println("[api-usb] Tru dang ban. Thu lai khi tru ranh.");
      return false;
    }
    Settings updated = current;
    strlcpy(updated.api, value, sizeof(updated.api));
    JsonDocument reply;
    const String target = resolveLanApi(updated.api, true);
    const int status = target.length() ? sendDeviceRequest(target + "/device/chargers/" + updated.id + "/heartbeat",
      String("Bearer ") + updated.key, "{\"relayClosed\":false,\"supportsWifiSetup\":true}", reply, 5000, 12000) : -1;
    const bool reachable = status == 200 && reply["success"] == true;
    const bool saved = reachable && storage.putBytes("provisioned", &updated, sizeof(updated)) == sizeof(updated);
    if (saved) {
      current = updated;
      Serial.printf("[api-usb] Da kiem tra va luu %s\n", current.api);
    } else {
      Serial.printf("[api-usb] %s (HTTP %d), giu dia chi cu.\n",
        reachable ? "Khong luu duoc cau hinh" : "May chu chua phan hoi hop le", status);
    }
    networkUse.store(NetworkUse::Idle);
    return saved;
  }

 private:
  struct NetworkSettings {
    char ssid[33]{};
    char password[65]{};
    char api[129]{};
  };

  struct Settings : NetworkSettings {
    char id[121]{};
    char key[65]{};
  };

  QueueHandle_t displayQueue;
  Preferences storage;
  WebServer server{IPAddress(192, 168, 4, 1), 80};
  DNSServer dns;
  Settings current{}, candidate{};
  WifiSetupDisplay portal{};
  unsigned long disconnectedAt = 0, activityAt = 0, testedAt = 0, closeAt = 0;
  bool testing = false, closing = false, testingPair = false;
  String enrollmentCode, enrollmentId, generatedKey;
  char formToken[17]{};
  const char* result = "";
  String scannedNetworks;
  bool scanning = false;
  bool connectionStarted = false;
  bool setupNoticeActive = false;
  unsigned long setupNoticeAt = 0;

  unsigned long lastActivationPoll = 0;
  bool activationPolled = false;
  char activationKey[65]{};

  void pollActivation(unsigned long now) {
    if (activationPolled && now - lastActivationPoll < 20000) return;
    activationPolled = true;
    lastActivationPoll = now;
    if (sessionStore.getString("activeId", "").length() || sessionStore.getBytesLength("pendingStop") ||
        sessionStore.getString("pendingStart", "").length()) return;
    const bool firstDisplay = !activationKey[0];
    if (firstDisplay) {
      String savedKey = storage.getString("activateKey", "");
      if (savedKey.length() != 64) {
        char key[65]{};
        for (size_t i = 0; i < 64; i += 8) {
          snprintf(key + i, 9, "%08lx", static_cast<unsigned long>(esp_random()));
        }
        if (storage.putString("activateKey", key) != 64) {
          updateDisplay("LOI LUU MA LIEN KET");
          return;
        }
        savedKey = key;
      }
      strlcpy(activationKey, savedKey.c_str(), sizeof(activationKey));
    }
    if (!portal.activationCode[0]) {
      unsigned char digest[32];
      if (mbedtls_md(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256),
          reinterpret_cast<const unsigned char*>(activationKey), 64, digest) != 0) return;
      for (size_t i = 0; i < 6; ++i) snprintf(portal.activationCode + 2 * i, 3, "%02X", static_cast<unsigned>(digest[i]));
      updateDisplay("NHAP MA TREN UNG DUNG");
    }
    JsonDocument response;
    const int status = sendDeviceRequest(String(current.api) + "/device/commissioning/status",
      String("Bearer ") + activationKey, "{}", response, 5000);
    if (status != 200 || response["success"] != true) return;
    const String state = response["data"]["status"] | "";
    if (state == "activated") {
      const String id = response["data"]["chargerId"] | "";
      if (!validPair(id, activationKey)) return;
      candidate = current;
      strlcpy(candidate.id, id.c_str(), sizeof(candidate.id));
      strlcpy(candidate.key, activationKey, sizeof(candidate.key));
      if (storage.putBytes("provisioned", &candidate, sizeof(candidate)) != sizeof(candidate)) return;
      current = candidate;
      storage.remove("activateKey");
      memset(activationKey, 0, sizeof(activationKey));
      portal.activationCode[0] = 0;
      updateDisplay("");
      Serial.println("[commissioning] Da kich hoat tru.");
    } else if (state == "rejected") {
      if (storage.remove("activateKey")) {
        memset(activationKey, 0, sizeof(activationKey));
        portal.activationCode[0] = 0;
      }
      updateDisplay("TU CHOI - DOI MA MOI");
    } else if (state == "pending" && strcmp(portal.status, "CHO ADMIN DUYET") != 0) {
      updateDisplay("CHO ADMIN DUYET");
    }
  }

  void updateDisplay(const char* status) {
    strlcpy(portal.status, status, sizeof(portal.status));
    if (displayQueue) xQueueOverwrite(displayQueue, &portal);
  }

  void returnToSetup(const char* status) {
    WiFi.disconnect(false, false);
    updateDisplay(status);
    setupNoticeAt = millis();
    setupNoticeActive = true;
  }

  void pollNetworkScan() {
    if (!scanning) return;
    const int count = WiFi.scanComplete();
    if (count == WIFI_SCAN_RUNNING) return;
    JsonDocument list;
    JsonArray names = list.to<JsonArray>();
    for (int i = 0; i < count && names.size() < 24; ++i) {
      const String ssid = WiFi.SSID(i);
      if (!ssid.length()) continue;
      bool duplicate = false;
      for (JsonVariantConst name : names) {
        if (ssid == name.as<const char*>()) { duplicate = true; break; }
      }
      if (!duplicate) names.add(ssid);
    }
    scannedNetworks = "";
    serializeJson(list, scannedNetworks);
    WiFi.scanDelete();
    scanning = false;
  }

  void serveNetworks() {
    if (!fromSetupNetwork()) { server.send(403); return; }
    activityAt = millis();
    server.sendHeader("Cache-Control", "no-store");
    if (testing || closing) { server.send(409); return; }
    if (!scanning && (!scannedNetworks.length() || server.hasArg("refresh"))) {
      if (WiFi.scanNetworks(true, false, false, 120) != WIFI_SCAN_RUNNING) {
        server.send(503);
        return;
      }
      scanning = true;
    }
    if (scanning) server.send(202, "application/json", "[]");
    else server.send(200, "application/json", scannedNetworks);
  }

  static void copySettings(Settings& target, const char* ssid, const char* password, const char* api) {
    strlcpy(target.ssid, ssid, sizeof(target.ssid));
    strlcpy(target.password, password, sizeof(target.password));
    strlcpy(target.api, api, sizeof(target.api));
  }

  bool paired() const {
    return current.id[0] && current.key[0] && strcmp(current.key, "CHANGE_ME") != 0;
  }

  static bool validPair(const String& id, const String& key) {
    if (!id.length() || id.length() > 120 || (key.length() != 64 && key.length() != 48)) return false;
    for (unsigned int i = 0; i < id.length(); ++i) {
      const char c = id[i];
      if (!isalnum(static_cast<unsigned char>(c)) && c != '_' && c != '-') return false;
    }
    for (unsigned int i = 0; i < key.length(); ++i) {
      if (!isxdigit(static_cast<unsigned char>(key[i]))) return false;
    }
    return true;
  }

  int verifyPairing() {
    JsonDocument reply;
    const String api = resolveLanApi(candidate.api, true);
    if (!api.length()) return -1;
    const String endpoint = api + "/device/chargers/" + candidate.id;
    if (testingPair && enrollmentCode.length() == 48) {
      JsonDocument request;
      request["code"] = enrollmentCode;
      request["deviceKey"] = candidate.key;
      String body;
      serializeJson(request, body);
      const int status = sendDeviceRequest(endpoint + "/enrollment", "", body, reply, 5000, 12000);
      return status == 200 && reply["success"] != true ? 502 : status;
    }
    const int status = sendDeviceRequest(endpoint + "/heartbeat", String("Bearer ") + candidate.key,
      "{\"relayClosed\":false,\"supportsWifiSetup\":true}", reply);
    return status == 200 && reply["success"] != true ? 502 : status;
  }

  static bool validApi(const String& api) {
    const bool secure = api.startsWith("https://");
    if (api.length() > 128 || (!secure && !api.startsWith("http://")) || !api.endsWith("/api")) return false;
    const String authority = api.substring(secure ? 8 : 7, api.length() - 4);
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

  static bool localHttpApi(const String& api) {
    if (!validApi(api) || !api.startsWith("http://")) return false;
    const int port = api.indexOf(':', 7);
    const String host = api.substring(7, port < 0 ? api.length() - 4 : port);
    if (host.endsWith(".local")) return true;
    IPAddress address;
    if (!address.fromString(host.c_str())) return false;
    return address[0] == 10 || (address[0] == 192 && address[1] == 168) ||
      (address[0] == 172 && address[1] >= 16 && address[1] <= 31);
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

  static String escapeHtml(String value) {
    value.replace("&", "&amp;");
    value.replace("<", "&lt;");
    value.replace(">", "&gt;");
    value.replace("\"", "&quot;");
    value.replace("'", "&#39;");
    return value;
  }

  void showHome() {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "text/html; charset=utf-8",
      "<!doctype html><html lang=vi><meta charset=utf-8>"
      "<meta name=viewport content='width=device-width,initial-scale=1'>"
      "<title>ESP32 Setup</title><body style='font:17px system-ui;padding:24px;color:#123'>"
      "<h1>ESP32 Setup</h1><p>Kết nối trụ với Wi-Fi của bạn.</p>"
      "<p><a style='display:inline-block;background:#076653;color:white;padding:12px;border-radius:8px' "
      "href='/?mode=wifi'>Kết nối Wi-Fi</a></p>"
      "<p><a href='/?mode=pair'>Ghép trụ bằng mã kích hoạt</a></p>");
  }

  void showPage(int status = 200, bool pairMode = false) {
    server.sendHeader("Cache-Control", "no-store");
    String html = F("<!doctype html><html lang=vi><meta charset=utf-8>"
      "<meta name=viewport content='width=device-width,initial-scale=1'>"
      "<title>Cấu hình trụ sạc</title><style>body{font:16px system-ui;margin:32px auto;"
      "padding:0 20px;max-width:460px;color:#123}label{display:block;margin:16px 0}"
      "input,select,button{display:block;box-sizing:border-box;width:100%;padding:12px;"
      "font:inherit;margin-top:6px}button{background:#076653;color:white;border:0;"
      "border-radius:8px}</style>");
    const bool showPair = pairMode;
    html += showPair ? F("<h1>Ghép ESP32</h1>") : F("<h1>Kết nối Wi-Fi</h1>");
    if (testing) html += F("<meta http-equiv=refresh content=3><p role=status>Đang thử kết nối…</p>");
    else if (*result) html += String("<p role=status>") + result + "</p>";
    if (closing && testingPair) {
      html += F("<script>try{sessionStorage.removeItem('ev.setup.pair');}catch(e){}</script>");
    }
    if (!testing && !closing) {
      html += F("<form method=post action=/save><input type=hidden name=token value='");
      html += formToken;
      html += F("'>");
      if (showPair) html += F("<input type=hidden name=mode value=pair>");
      html += F("<label>Mạng Wi-Fi 2.4 GHz<select id=networks><option value=''>Bấm Quét Wi-Fi để xem danh sách</option></select></label>"
        "<button type=button id=rescan>Quét Wi-Fi</button><p id=scan-status role=status></p>"
        "<label>Tên mạng (nếu mạng bị ẩn)<input id=ssid name=ssid maxlength=32 required value='");
      if (strcmp(current.ssid, "CHANGE_ME") != 0) html += escapeHtml(current.ssid);
      html += F("'></label><label>Mật khẩu Wi-Fi<input name=password type=password maxlength=64></label>");
      if (showPair && current.ssid[0] && strcmp(current.ssid, "CHANGE_ME") != 0) {
        html += F("<p>Nếu dùng lại mạng đã lưu, để trống mật khẩu.</p>");
      }
      if (!showPair && paired() && localHttpApi(current.api)) {
        html += F("<details><summary>Cài đặt máy chủ nội bộ</summary>"
          "<label>Địa chỉ API<input name=localApi maxlength=128 value='");
        html += escapeHtml(current.api);
        html += F("'></label><p>Chỉ đổi khi máy chủ trong cùng Wi-Fi đã đổi địa chỉ.</p></details>");
      }
      if (showPair) {
        html += F("<p id=pair-status role=status>Cần mã kích hoạt đã được duyệt để đăng ký trụ.</p>"
          "<details id=pair-entry><summary>Nhập mã kích hoạt</summary>"
          "<label>Mã kích hoạt<input id=pair name=pair maxlength=314 autocomplete=off spellcheck=false></label>"
          "<p>Sao chép mã từ mục Yêu cầu của tôi trong ứng dụng.</p></details>");
      }
      if (showPair) html += F("<p><a href='/?mode=wifi'>Chỉ kết nối Wi-Fi</a></p>");
      else html += F("<p><a href='/?mode=pair'>Ghép trụ bằng mã kích hoạt</a></p>");
      html += showPair ? F("<button id=save disabled>Lưu và kết nối</button></form>") : F("<button>Lưu và kết nối</button></form>");
      html += F("<script>"
        "const nets=document.getElementById('networks'),scan=document.getElementById('rescan'),"
        "ssid=document.getElementById('ssid'),note=document.getElementById('scan-status');"
        "nets.onchange=()=>{if(nets.value)ssid.value=nets.value};"
        "ssid.form.addEventListener('submit',event=>{"
          "if(scan.disabled){event.preventDefault();note.textContent='Đợi quét Wi-Fi xong rồi bấm lưu.';}"
        "});"
        "async function loadNetworks(refresh=false){"
          "scan.disabled=true;note.textContent='Đang quét Wi-Fi...';"
          "try{"
            "let response=await fetch('/networks'+(refresh?'?refresh=1':''));"
            "for(let i=0;response.status===202&&i<15;i++){"
              "await new Promise(resolve=>setTimeout(resolve,500));response=await fetch('/networks');"
            "}"
            "if(response.status!==200)throw Error();"
            "const names=await response.json();nets.replaceChildren(new Option('Chọn mạng Wi-Fi',''));"
            "for(const name of names)nets.add(new Option(name,name));"
            "nets.value=ssid.value;note.textContent=names.length?'':'Không tìm thấy mạng. Thử quét lại.';"
          "}catch(e){note.textContent='Chưa tải được danh sách. Hãy quét lại.';}"
          "finally{scan.disabled=false;}"
        "}scan.onclick=()=>loadNetworks(true);</script>");
      if (showPair) {
        html += F("<script>"
          "const pair=document.getElementById('pair'),entry=document.getElementById('pair-entry'),"
          "pairStatus=document.getElementById('pair-status'),save=document.getElementById('save');"
          "function updatePair(){"
            "const valid=/^[A-Za-z0-9_-]+:(?:[A-Fa-f0-9]{64}|[A-Fa-f0-9]{48}\\|https?:\\/\\/[^ ]+\\/api)$/.test(pair.value.trim());"
            "save.disabled=!valid;"
            "pairStatus.textContent=valid?'Đã nhận mã kích hoạt. Chọn Wi-Fi rồi bấm Lưu và kết nối.':'Cần mã kích hoạt đã được duyệt để đăng ký trụ.';"
          "}"
          "let p=new URLSearchParams(location.hash.slice(1)).get('pair');"
          "if(!p){try{p=sessionStorage.getItem('ev.setup.pair');}catch(e){}}"
          "if(p&&p.length<=314){"
            "pair.value=p;"
            "if(location.hash){"
              "try{sessionStorage.setItem('ev.setup.pair',p);history.replaceState(null,'',location.pathname+location.search);}catch(e){}"
            "}"
          "}"
          "pair.oninput=updatePair;updatePair();entry.open=save.disabled;"
          "</script>");
      }
    }
    server.send(status, "text/html; charset=utf-8", html);
  }

  void save() {
    if (!fromSetupNetwork() || server.arg("token") != formToken) { server.send(403); return; }
    if (testing || closing) { showPage(409); return; }
    if (scanning) { server.send(409, "text/plain", "Dang quet Wi-Fi. Quay lai va thu luu sau vai giay."); return; }
    const String ssid = server.arg("ssid");
    const bool pairMode = server.arg("mode") == "pair";
    String password = server.arg("password");
    if (pairMode && !password.length() && ssid == current.ssid) password = current.password;
    if (!ssid.length() || ssid.length() > 32 || strlen(ssid.c_str()) != ssid.length() || strlen(password.c_str()) != password.length() ||
        (password.length() && (password.length() < 8 || password.length() > 64))) {
      result = "Kiem tra lai ten va mat khau Wi-Fi.";
      showPage(400, server.hasArg("pair"));
      return;
    }

    candidate = current;
    String pair = server.arg("pair");
    pair.trim();
    String api = current.api;
    const int apiSeparator = pair.indexOf('|');
    if (apiSeparator >= 0) {
      api = pair.substring(apiSeparator + 1);
      pair.remove(apiSeparator);
      if (!validApi(api)) {
        result = "Cau hinh trong ma ghep khong hop le. Lay ma moi tu Admin.";
        showPage(400, true);
        return;
      }
    }
    testingPair = pairMode || pair.length() > 0;
    if (!testingPair && paired() && server.hasArg("localApi")) {
      api = server.arg("localApi");
      api.trim();
      if (!localHttpApi(current.api) || !localHttpApi(api)) {
        result = "Chi chap nhan dia chi HTTP noi bo, co duoi /api.";
        showPage(400);
        return;
      }
    }
    if (testingPair) {
      if (sessionStore.getString("activeId", "").length() || sessionStore.getBytesLength("pendingStop")) {
        result = "Thiet bi con phien chua dong. Doi soat truoc khi ghep lai.";
        showPage(409, true);
        return;
      }
      const int separator = pair.indexOf(':');
      const String id = pair.substring(0, separator < 0 ? 0 : separator);
      const String code = separator < 0 ? String() : pair.substring(separator + 1);
      if (!validPair(id, code) || ((paired() || apiSeparator >= 0) && code.length() != 48)) {
        result = "Ma ghep khong hop le. Lay ma moi tu Admin.";
        showPage(400, true);
        return;
      }
      if (code.length() == 48 && (enrollmentCode != code || enrollmentId != id)) {
        char key[65]{};
        for (size_t i = 0; i < 64; i += 8) {
          snprintf(key + i, 9, "%08lx", static_cast<unsigned long>(esp_random()));
        }
        generatedKey = key;
      }
      enrollmentCode = code;
      enrollmentId = id;
      strlcpy(candidate.id, id.c_str(), sizeof(candidate.id));
      strlcpy(candidate.key, (code.length() == 48 ? generatedKey : code).c_str(), sizeof(candidate.key));
    }
    copySettings(candidate, ssid.c_str(), password.c_str(), api.c_str());
    activityAt = testedAt = millis();
    testing = true;
    connectionStarted = false;
    result = "";
    server.sendHeader("Location", testingPair ? "/?mode=pair" : "/?mode=wifi", true);
    server.send(303);
    setupNoticeActive = false;
    updateDisplay("DANG THU KET NOI WI-FI");
    WiFi.disconnect(false, false);
  }

  void open() {
    NetworkUse expected = NetworkUse::Idle;
    if (!networkUse.compare_exchange_strong(expected, NetworkUse::Setup)) return;
#if defined(EV_SIMPLE_WIFI_SETUP) && EV_SIMPLE_WIFI_SETUP
    strlcpy(portal.ssid, "ESP32_Setup", sizeof(portal.ssid));
    strlcpy(portal.password, "12345678", sizeof(portal.password));
#else
    const uint32_t suffix = static_cast<uint32_t>(ESP.getEfuseMac() >> 24) & 0xFFFFFF;
    snprintf(portal.ssid, sizeof(portal.ssid), "EV-Setup-%06lX", static_cast<unsigned long>(suffix));
    snprintf(portal.password, sizeof(portal.password), "%08lX%04lX",
      static_cast<unsigned long>(esp_random()), static_cast<unsigned long>(esp_random() & 0xFFFF));
#endif
    snprintf(formToken, sizeof(formToken), "%08lX%08lX",
      static_cast<unsigned long>(esp_random()), static_cast<unsigned long>(esp_random()));
    WiFi.setAutoReconnect(false);
    WiFi.disconnect(false, false);
    WiFi.mode(WIFI_AP_STA);
    const IPAddress setupIp(192, 168, 4, 1);
    if (!WiFi.softAPConfig(setupIp, setupIp, IPAddress(255, 255, 255, 0)) ||
        !WiFi.softAP(portal.ssid, portal.password, 1, false, 4)) {
      WiFi.mode(WIFI_STA);
      reconnect();
      networkUse.store(NetworkUse::Idle);
      disconnectedAt = millis();
      updateDisplay("LOI KHOI DONG EV-SETUP");
      Serial.println("[wifi-setup] Khong khoi dong duoc diem phat.");
      return;
    }
    if (!routesRegistered) {
      server.on("/", HTTP_GET, [this]() {
        if (!fromSetupNetwork()) { server.send(403); return; }
        activityAt = millis();
        const String mode = server.arg("mode");
        if (mode == "pair" || mode == "wifi" || testing || closing) showPage(200, mode == "pair");
        else showHome();
      });
      server.on("/networks", HTTP_GET, [this]() { serveNetworks(); });
      server.on("/save", HTTP_POST, [this]() { save(); });
      server.onNotFound([this]() {
        if (!fromSetupNetwork()) { server.send(403); return; }
        server.sendHeader("Location", "http://192.168.4.1/", true);
        server.send(302);
      });
      routesRegistered = true;
    }
    dns.start(53, "*", WiFi.softAPIP());
    server.begin();
    portal.active = true;
    activityAt = millis();
    updateDisplay("CHO DIEN THOAI KET NOI");
    Serial.printf("[wifi-setup] %s | 192.168.4.1 | Mat khau tren TFT\n", portal.ssid);
  }

  void close() {
    dns.stop();
    server.stop();
    WiFi.mode(WIFI_STA);
    if (closing) WiFi.setAutoReconnect(true);
    else reconnect();
    scannedNetworks = "";
    setupNoticeActive = false;
    portal = {};
    result = "";
    closing = false;
    disconnectedAt = millis();
    xQueueOverwrite(displayQueue, &portal);
    networkUse.store(NetworkUse::Idle);
  }

  bool routesRegistered = false;
};
