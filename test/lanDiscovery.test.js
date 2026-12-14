const assert = require('node:assert/strict');
const { test } = require('node:test');
const { addressForPeer } = require('../src/services/lanDiscovery');

test('LAN discovery advertises the interface on the ESP32 subnet and follows IP changes', () => {
  const wifi = { family: 'IPv4', internal: false, address: '192.168.1.9', netmask: '255.255.255.0' };
  const interfaces = {
    virtual: [{ family: 'IPv4', internal: false, address: '172.24.224.1', netmask: '255.255.240.0' }],
    wifi: [wifi],
  };

  assert.equal(addressForPeer('192.168.1.42', interfaces), '192.168.1.9');
  wifi.address = '192.168.1.23';
  assert.equal(addressForPeer('192.168.1.42', interfaces), '192.168.1.23');
  assert.equal(addressForPeer('192.168.2.42', interfaces), undefined);
});
