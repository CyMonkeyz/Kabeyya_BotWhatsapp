'use strict';

const fs = require('fs');
const path = require('path');

function createDatabaseHealth({ db, dbPath, minimumFreeMb = 256 } = {}) {
  let maintenance = false;
  let lastCheck = null;
  let lastError = null;
  let checkpointTimer = null;

  function disk() {
    try {
      const stat = fs.statfsSync(path.dirname(dbPath));
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      return {
        ok: freeBytes >= minimumFreeMb * 1024 * 1024,
        freeBytes,
        minimumFreeBytes: minimumFreeMb * 1024 * 1024,
      };
    } catch (error) {
      return { ok: false, freeBytes: null, minimumFreeBytes: minimumFreeMb * 1024 * 1024, error: error.message };
    }
  }

  function check() {
    try {
      const result = db.pragma('quick_check', { simple: true });
      const diskStatus = disk();
      maintenance = result !== 'ok' || !diskStatus.ok;
      lastError = result !== 'ok' ? String(result) : (diskStatus.ok ? null : 'LOW_DISK_SPACE');
      lastCheck = new Date().toISOString();
      return { ready: !maintenance, integrity: result, disk: diskStatus, lastCheck, error: lastError };
    } catch (error) {
      maintenance = true;
      lastError = error.message;
      lastCheck = new Date().toISOString();
      return { ready: false, integrity: 'error', disk: disk(), lastCheck, error: 'DATABASE_CHECK_FAILED' };
    }
  }

  function start() {
    const initial = check();
    checkpointTimer = setInterval(() => {
      try {
        db.pragma('wal_checkpoint(PASSIVE)');
        check();
      } catch (error) {
        maintenance = true;
        lastError = error.message;
      }
    }, 15 * 60 * 1000);
    checkpointTimer.unref?.();
    return initial;
  }

  function stop() {
    if (checkpointTimer) clearInterval(checkpointTimer);
    checkpointTimer = null;
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
  }

  function status() {
    return { ...check(), maintenance };
  }

  function requireReady() {
    if (maintenance) throw new Error('DATABASE_MAINTENANCE');
  }

  return { start, stop, check, status, disk, requireReady, isMaintenance: () => maintenance };
}

module.exports = { createDatabaseHealth };
