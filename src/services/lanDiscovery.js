const { networkInterfaces } = require('node:os');
const multicastDns = require('multicast-dns');

const name = 'ev-charge.local';

function ipv4Number(address) {
  return address.split('.').reduce((value, octet) => (value << 8) | Number(octet), 0);
}

function addressForPeer(peer, interfaces) {
  const peerAddress = ipv4Number(peer);
  const matches = Object.values(interfaces).flat().filter(entry =>
    entry.family === 'IPv4' && !entry.internal &&
    (ipv4Number(entry.address) & ipv4Number(entry.netmask)) ===
    (peerAddress & ipv4Number(entry.netmask)));
  matches.sort((a, b) => (ipv4Number(b.netmask) >>> 0) - (ipv4Number(a.netmask) >>> 0));
  return matches[0]?.address;
}

function advertiseBackend() {
  const dns = multicastDns();
  dns.on('error', error => console.warn('[lan-discovery]', error.message));
  dns.on('warning', error => console.warn('[lan-discovery]', error.message));
  dns.on('query', (query, peer) => {
    if (!query.questions.some(question =>
      question.name.replace(/\.$/, '').toLowerCase() === name &&
      (question.type === 'A' || question.type === 'ANY'))) return;
    const address = addressForPeer(peer.address, networkInterfaces());
    if (!address) return;
    dns.respond([{ name, type: 'A', ttl: 20, flush: true, data: address }]);
  });
  return () => dns.destroy();
}

module.exports = { advertiseBackend, addressForPeer };
