'use strict';

try {
  const Database = require('better-sqlite3');
  const database = new Database(':memory:');
  database.pragma('quick_check');
  database.close();
  console.log('[startup] better-sqlite3 native binding siap.');
} catch (error) {
  const detail = String(error?.message || error).split('\n')[0];
  console.error('[startup] better-sqlite3 belum terpasang dengan benar.');
  console.error(`[startup] ${detail}`);
  console.error(
    '[startup] Hapus folder node_modules lalu jalankan npm install kembali. ' +
      'Pastikan allowScripts di package.json mengizinkan better-sqlite3 versi yang terpasang.'
  );
  process.exitCode = 1;
}
