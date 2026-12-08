'use strict';

const { spawnSync } = require('node:child_process');

function verifyBinding() {
  try {
    const Database = require('better-sqlite3');
    const database = new Database(':memory:');
    database.pragma('quick_check');
    database.close();
    return true;
  } catch {
    return false;
  }
}

if (verifyBinding()) {
  console.log('[install] better-sqlite3 native binding sudah siap.');
  process.exit(0);
}

console.warn('[install] Binding SQLite belum ada; menjalankan rebuild satu kali...');

const npmExecPath = process.env.npm_execpath;
const command = npmExecPath
  ? process.execPath
  : process.platform === 'win32'
    ? 'npm.cmd'
    : 'npm';
const args = npmExecPath
  ? [npmExecPath, 'rebuild', 'better-sqlite3', '--foreground-scripts']
  : ['rebuild', 'better-sqlite3', '--foreground-scripts'];

const rebuild = spawnSync(command, args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: 'inherit',
});

if (rebuild.error) {
  console.error(`[install] Tidak dapat menjalankan npm rebuild: ${rebuild.error.message}`);
  process.exit(1);
}

if (rebuild.status !== 0 || !verifyBinding()) {
  console.error('[install] Rebuild better-sqlite3 gagal.');
  console.error(
    '[install] Gunakan image Node yang menyediakan compiler C/C++ atau hapus node_modules lalu instal ulang.'
  );
  process.exit(1);
}

console.log('[install] Rebuild selesai; better-sqlite3 native binding siap.');
