#!/usr/bin/env node
/**
 * Generate rahasia acak yang aman dipakai untuk:
 *  - ADMIN_SESSION_SECRET
 *  - CALLBACK_SECRET
 *
 * Pemakaian:
 *   node scripts/generate-secret.js          # default 64 byte hex
 *   node scripts/generate-secret.js 32       # 32 byte hex
 */
const crypto = require('crypto');

const bytes = Math.max(16, Math.min(256, Number(process.argv[2]) || 64));
const secret = crypto.randomBytes(bytes).toString('hex');
process.stdout.write(`${secret}\n`);
