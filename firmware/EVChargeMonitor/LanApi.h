#pragma once

#include <Arduino.h>
#include <ESPmDNS.h>
#include <WiFi.h>

inline String resolveLanApi(const String& api, bool refresh = false) {
  const int path = api.indexOf('/', 7);
  if (!api.startsWith("http://") || path < 0) return api;
  const int colon = api.indexOf(':', 7);
  const int hostEnd = colon >= 0 && colon < path ? colon : path;
  const String host = api.substring(7, hostEnd);
  if (!host.endsWith(".local")) return api;

  static bool started = false;
  static String cachedHost;
  static String cachedSsid;
  static IPAddress localAddress;
  static IPAddress gatewayAddress;
  static IPAddress cachedAddress;
  static bool lookupAttempted = false;
  static unsigned long lastLookupAt = 0;
  const IPAddress currentLocal = WiFi.localIP();
  const IPAddress currentGateway = WiFi.gatewayIP();
  const String ssid = WiFi.SSID();
  if (cachedHost != host || cachedSsid != ssid || localAddress != currentLocal || gatewayAddress != currentGateway) {
    cachedHost = host;
    cachedSsid = ssid;
    localAddress = currentLocal;
    gatewayAddress = currentGateway;
    cachedAddress = IPAddress();
    lookupAttempted = false;
  }

  // A missing multicast answer does not invalidate a service reached by unicast.
  const bool needsLookup = refresh || !static_cast<uint32_t>(cachedAddress);
  if (needsLookup && (!lookupAttempted || millis() - lastLookupAt >= 4000)) {
    lookupAttempted = true;
    lastLookupAt = millis();
    if (!started) {
      char deviceName[24];
      snprintf(deviceName, sizeof(deviceName), "ev-esp-%08lX",
        static_cast<unsigned long>(ESP.getEfuseMac() & 0xFFFFFFFF));
      started = MDNS.begin(deviceName);
    }
    if (started) {
      const IPAddress address = MDNS.queryHost(host.substring(0, host.length() - 6), 1200);
      if (static_cast<uint32_t>(address)) cachedAddress = address;
    }
  }
  if (!static_cast<uint32_t>(cachedAddress)) return "";
  return String("http://") + cachedAddress.toString() + api.substring(hostEnd);
}
