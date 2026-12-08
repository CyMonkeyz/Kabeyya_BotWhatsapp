'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const dist = path.resolve(__dirname, '..', 'admin', 'dist', 'assets');
const limits = {
  '.js': 95 * 1024,
  '.css': 6 * 1024,
};

if (!fs.existsSync(dist)) {
  console.error('Admin bundle belum dibangun. Jalankan npm run build:admin.');
  process.exitCode = 1;
  return;
}

let failed = false;
for (const extension of Object.keys(limits)) {
  const files = fs.readdirSync(dist).filter((name) => name.endsWith(extension));
  const gzipBytes = files.reduce((total, name) => {
    const source = fs.readFileSync(path.join(dist, name));
    return total + zlib.gzipSync(source).length;
  }, 0);
  const limit = limits[extension];
  const label = extension === '.js' ? 'JavaScript' : 'CSS';
  console.log(`${label}: ${(gzipBytes / 1024).toFixed(2)} kB gzip (limit ${(limit / 1024).toFixed(0)} kB)`);
  if (gzipBytes > limit) failed = true;
}

if (failed) {
  console.error('Bundle admin melewati budget ukuran.');
  process.exitCode = 1;
}
