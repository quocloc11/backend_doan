const { toQR } = require('toqr');

function vietQrUrl(config, amount, code) {
  const query = new URLSearchParams({ amount: String(amount), addInfo: code });
  return `https://img.vietqr.io/image/${config.bank}-${config.account}-compact2.png?${query}`;
}

function deviceQr(config, amount, code) {
  if (!config.bin) return null;
  const tlv = (id, value) => id + String(value.length).padStart(2, '0') + value;
  const beneficiary = tlv('00', config.bin) + tlv('01', config.account);
  const merchant = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');
  const payload = tlv('00', '01') + tlv('01', '12') + tlv('38', merchant) +
    tlv('53', '704') + tlv('54', String(amount)) + tlv('58', 'VN') + tlv('62', tlv('08', code)) + '6304';
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, 'ascii')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
  }
  const modules = toQR(payload + crc.toString(16).toUpperCase().padStart(4, '0'));
  const size = Math.sqrt(modules.length);
  if (size > 57) return null;
  const packed = Buffer.alloc(Math.ceil(modules.length / 8));
  for (const [index, module] of modules.entries()) {
    packed[index >> 3] |= module << (7 - (index & 7));
  }
  return { size, hex: packed.toString('hex') };
}

module.exports = { deviceQr, vietQrUrl };
