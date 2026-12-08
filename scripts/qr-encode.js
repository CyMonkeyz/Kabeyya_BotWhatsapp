#!/usr/bin/env node
/**
 * Helper kecil untuk men-generate QR PNG dari URL/teks. Tidak dipakai
 * runtime, hanya dev tool. Disimpan dari file `qr.js` lama.
 *
 * Pemakaian:
 *   node scripts/qr-encode.js "https://example.com/halo" qr.png
 */
const QRCode = require('qrcode');

const value = process.argv[2];
const out = process.argv[3] || 'qr.png';
if (!value) {
  console.error('Pemakaian: node scripts/qr-encode.js "<teks-atau-url>" [output.png]');
  process.exit(1);
}
QRCode.toFile(out, value).then(() => console.log(`Saved: ${out}`)).catch((err) => {
  console.error('Gagal generate QR:', err.message || err);
  process.exit(1);
});
