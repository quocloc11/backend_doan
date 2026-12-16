#pragma once

#include <Arduino.h>
#include <ESPmDNS.h>

inline String resolveLanApi(const String& api, bool refresh = false) {
  const int path = api.indexOf('/', 7);
  if (!api.startsWith("http://") || path < 0) return api;
  const int colon = api.indexOf(':', 7);
  const int hostEnd = colon >= 0 && colon < path ? colon : path;
  const String host = api.substring(7, hostEnd);
  if (!host.endsWith(".local")) return api;

  static bool started = false;
  static String cachedHost;
  static IPAddress cachedAddress;
  static unsigned long resolvedAt = 0;
  static unsigned long lastLookupAt = 0;
  const unsigned long now = millis();
  if (cachedHost != host) {
    cachedHost = host;
    cachedAddress = IPAddress();
  }
  if (refresh || !static_cast<uint32_t>(cachedAddress) || (now - resolvedAt >= 20000 && now - lastLookupAt >= 4000)) {
    if (!started) {
      char deviceName[24];
      snprintf(deviceName, sizeof(deviceName), "ev-esp-%08lX",
        static_cast<unsigned long>(ESP.getEfuseMac() & 0xFFFFFFFF));
      started = MDNS.begin(deviceName);
    }
    if (started) {
      lastLookupAt = millis();
      const IPAddress address = MDNS.queryHost(host.substring(0, host.length() - 6), 1200);
      if (static_cast<uint32_t>(address)) {
        cachedAddress = address;
        resolvedAt = millis();
      } else if (refresh || millis() - resolvedAt >= 60000) {
        cachedAddress = IPAddress();
      }
    }
  }
  if (!static_cast<uint32_t>(cachedAddress)) return "";
  return String("http://") + cachedAddress.toString() + api.substring(hostEnd);
}
