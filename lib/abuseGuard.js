'use strict';

function createTokenBucketGuard({ maxEntries = 10000, cleanupIntervalMs = 60_000 } = {}) {
  const buckets = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, value] of buckets) {
      if (now - value.lastSeen > Math.max(cleanupIntervalMs * 2, value.windowMs * 2)) buckets.delete(key);
    }
    if (buckets.size > maxEntries) {
      const oldest = [...buckets.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen);
      for (let i = 0; i < buckets.size - maxEntries; i += 1) buckets.delete(oldest[i][0]);
    }
  }, cleanupIntervalMs);
  cleanup.unref?.();

  function consume(key, { capacity = 5, windowMs = 1000, cost = 1 } = {}) {
    const now = Date.now();
    const id = String(key);
    const current = buckets.get(id) || { tokens: capacity, lastRefill: now, lastSeen: now, windowMs };
    const refillRate = capacity / windowMs;
    current.tokens = Math.min(capacity, current.tokens + (now - current.lastRefill) * refillRate);
    current.lastRefill = now;
    current.lastSeen = now;
    current.windowMs = windowMs;
    if (current.tokens < cost) {
      buckets.set(id, current);
      return { allowed: false, retryAfterMs: Math.ceil((cost - current.tokens) / refillRate) };
    }
    current.tokens -= cost;
    buckets.set(id, current);
    return { allowed: true, retryAfterMs: 0 };
  }

  function stop() {
    clearInterval(cleanup);
    buckets.clear();
  }

  return { consume, stop, size: () => buckets.size };
}

function createConcurrencyGate(limit = 8, maxQueue = 100) {
  let active = 0;
  const queue = [];
  function drain() {
    while (active < limit && queue.length) {
      const next = queue.shift();
      active += 1;
      Promise.resolve().then(next.task).then(next.resolve, next.reject).finally(() => {
        active -= 1;
        drain();
      });
    }
  }
  function run(task) {
    if (queue.length >= maxQueue) return Promise.reject(new Error('SERVER_BUSY'));
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      drain();
    });
  }
  return { run, stats: () => ({ active, queued: queue.length, limit, maxQueue }) };
}

module.exports = { createTokenBucketGuard, createConcurrencyGate };
