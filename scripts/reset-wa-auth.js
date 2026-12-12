#!/usr/bin/env node
'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const rawAuthDir = String(process.env.WA_AUTH_DIR || './Database/wa_auth').trim();
const authDir = path.isAbsolute(rawAuthDir) ? rawAuthDir : path.resolve(rootDir, rawAuthDir);
const qrImagePath = path.resolve(rootDir, 'Database', 'wa_qr.png');

// Guard keamanan: pastikan kita tidak menghapus direktori yang salah (mis. root atau project dir)
const normalizedAuth = path.resolve(authDir);
if (normalizedAuth === rootDir || normalizedAuth === path.parse(normalizedAuth).root) {
  console.error('[WA Reset] WA_AUTH_DIR tidak valid, operasi dibatalkan:', normalizedAuth);
  process.exit(1);
}

let removedAuth = false;
if (fs.existsSync(normalizedAuth)) {
  fs.rmSync(normalizedAuth, { recursive: true, force: true });
  removedAuth = true;
}

let removedQr = false;
if (fs.existsSync(qrImagePath)) {
  try {
    fs.unlinkSync(qrImagePath);
    removedQr = true;
  } catch {}
}

console.log('==================================================');
if (removedAuth) {
  console.log(`[WA Reset] Sesi WhatsApp dihapus: ${normalizedAuth}`);
} else {
  console.log(`[WA Reset] Folder sesi sudah kosong: ${normalizedAuth}`);
}
if (removedQr) {
  console.log(`[WA Reset] File QR sementara dihapus: ${qrImagePath}`);
}
console.log('[WA Reset] Database SQLite (produk, stok, saldo, transaksi) TIDAK tersentuh.');
console.log('[WA Reset] Jalankan "npm start" untuk login ulang dengan QR atau Pairing Code.');
console.log('==================================================');
