'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const { createPendingFlowRepository } = require('./pendingFlows');
const { normalizeWhatsappId } = require('./waJid');

function normWaId(value) {
  return normalizeWhatsappId(value) || String(value || '').trim();
}
const {
  validateOrderQuantity,
  validateBulkTiers,
  analyzeBulkTiers,
} = require('./pricing');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'Database');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(ROOT, process.env.DB_PATH)
  : path.join(DATA_DIR, 'app.sqlite');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readJsonFile(file, fallback = []) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

ensureDir(DATA_DIR);

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');
db.pragma('temp_store = MEMORY');
db.pragma('foreign_keys = ON');

function migrateSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      credential_requirement TEXT NOT NULL DEFAULT 'none',
      caption TEXT NOT NULL DEFAULT '',
      banner_path TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nama TEXT NOT NULL,
      kode TEXT NOT NULL UNIQUE COLLATE NOCASE,
      category TEXT NOT NULL DEFAULT 'Lainnya',
      harga INTEGER NOT NULL DEFAULT 0,
      deskripsi TEXT NOT NULL DEFAULT '',
      snk TEXT NOT NULL DEFAULT '',
      terjual INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      value TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available',
      sold_at TEXT,
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      whatsapp_id TEXT NOT NULL UNIQUE,
      jid TEXT,
      username TEXT,
      first_name TEXT,
      saldo INTEGER NOT NULL DEFAULT 0,
      jumlahtransaksi INTEGER NOT NULL DEFAULT 0,
      pengeluaran INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      whatsapp_id TEXT NOT NULL,
      nama TEXT NOT NULL,
      kode TEXT NOT NULL,
      jumlah INTEGER NOT NULL DEFAULT 1,
      harga INTEGER NOT NULL DEFAULT 0,
      tanggal TEXT NOT NULL,
      payment TEXT NOT NULL DEFAULT 'unknown',
      status TEXT NOT NULL DEFAULT 'success',
      trxid TEXT,
      customer_email TEXT,
      customer_password TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS flash_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      banner_path TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS flash_sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES flash_sales(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      sale_price INTEGER NOT NULL DEFAULT 0,
      quota_total INTEGER NOT NULL DEFAULT 0,
      quota_sold INTEGER NOT NULL DEFAULT 0,
      quota_reserved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (sale_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS flash_sale_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_item_id INTEGER NOT NULL REFERENCES flash_sale_items(id) ON DELETE CASCADE,
      whatsapp_id TEXT NOT NULL,
      trxid TEXT NOT NULL,
      qty INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (trxid, sale_item_id)
    );

    CREATE TABLE IF NOT EXISTS flash_sale_stock_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_item_id INTEGER NOT NULL REFERENCES flash_sale_items(id) ON DELETE CASCADE,
      stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'allocated',
      reservation_id INTEGER REFERENCES flash_sale_reservations(id) ON DELETE SET NULL,
      reserved_at TEXT,
      sold_at TEXT,
      released_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (stock_item_id)
    );

    CREATE TABLE IF NOT EXISTS vouchers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kode TEXT NOT NULL UNIQUE COLLATE NOCASE,
      potongan INTEGER NOT NULL DEFAULT 0,
      limit_remaining INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS voucher_products (
      voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
      product_code TEXT NOT NULL,
      PRIMARY KEY (voucher_id, product_code)
    );

    CREATE TABLE IF NOT EXISTS voucher_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
      whatsapp_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (voucher_id, whatsapp_id)
    );

    CREATE TABLE IF NOT EXISTS mutasi_used (
      key TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS payment_idempotency (
      payment_key TEXT PRIMARY KEY,
      whatsapp_id TEXT NOT NULL,
      flow_type TEXT NOT NULL,
      transaction_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_jid TEXT NOT NULL,
      member_token TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (group_jid, member_token)
    );
    CREATE INDEX IF NOT EXISTS idx_group_members_token ON group_members(member_token);

    CREATE TABLE IF NOT EXISTS payment_amount_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flow_type TEXT NOT NULL CHECK(flow_type IN ('order', 'topup')),
      whatsapp_id TEXT NOT NULL,
      trxid TEXT NOT NULL,
      base_amount INTEGER NOT NULL,
      fee INTEGER NOT NULL,
      total_amount INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'released', 'consumed', 'review')),
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(flow_type, trxid)
    );

    CREATE TABLE IF NOT EXISTS pending_orders (
      whatsapp_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pending_topups (
      whatsapp_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      sid TEXT PRIMARY KEY,
      sess TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER,
      action TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS stock_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      whatsapp_id TEXT NOT NULL,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (whatsapp_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS order_ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
      whatsapp_id TEXT NOT NULL,
      trxid TEXT,
      product_name TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL DEFAULT 5,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS voucher_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
      whatsapp_id TEXT NOT NULL,
      trxid TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pending_credentials (
      whatsapp_id TEXT PRIMARY KEY,
      transaction_id INTEGER NOT NULL,
      payload TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS closed_payment_flows (
      trxid TEXT PRIMARY KEY,
      flow_type TEXT NOT NULL,
      whatsapp_id TEXT NOT NULL,
      expected_amount INTEGER NOT NULL,
      payload TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'closed',
      provider_ref TEXT,
      closed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manual_payment_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trxid TEXT UNIQUE NOT NULL,
      flow_type TEXT NOT NULL,
      whatsapp_id TEXT NOT NULL,
      provider_ref TEXT,
      amount INTEGER NOT NULL,
      reason TEXT NOT NULL,
      detail_json TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS processed_webhook_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT,
      ref_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_stock_product_status ON stock_items(product_id, status);
    CREATE INDEX IF NOT EXISTS idx_stock_product_status_id ON stock_items(product_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_transactions_whatsapp_id ON transactions(whatsapp_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_tanggal ON transactions(tanggal);
    CREATE INDEX IF NOT EXISTS idx_transactions_filters ON transactions(tanggal, whatsapp_id, kode, payment, status);
    CREATE INDEX IF NOT EXISTS idx_voucher_redemptions_created_at ON voucher_redemptions(created_at);
    CREATE INDEX IF NOT EXISTS idx_voucher_resv_voucher ON voucher_reservations(voucher_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_voucher_resv_user ON voucher_reservations(voucher_id, whatsapp_id, status);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_entity ON audit_logs(created_at, entity);
    CREATE INDEX IF NOT EXISTS idx_categories_active_sort ON categories(active, sort_order, name);
    CREATE INDEX IF NOT EXISTS idx_flash_sales_active_time ON flash_sales(active, start_at, end_at);
    CREATE INDEX IF NOT EXISTS idx_flash_sale_items_product ON flash_sale_items(product_id, sale_id);
    CREATE INDEX IF NOT EXISTS idx_flash_sale_reservations_status ON flash_sale_reservations(status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_payment_amount_expiry
      ON payment_amount_reservations(status, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_amount_active_total
      ON payment_amount_reservations(total_amount)
      WHERE status = 'active';
    CREATE INDEX IF NOT EXISTS idx_flash_sale_stock_item_status ON flash_sale_stock_items(sale_item_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_flash_sale_stock_reservation ON flash_sale_stock_items(reservation_id, status);
    CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_stock_alerts_product ON stock_alerts(product_id);
    CREATE INDEX IF NOT EXISTS idx_order_ratings_whatsapp ON order_ratings(whatsapp_id);
    CREATE INDEX IF NOT EXISTS idx_closed_flows_expires ON closed_payment_flows(expires_at, status);
    CREATE INDEX IF NOT EXISTS idx_manual_reviews_status ON manual_payment_reviews(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_webhook_events_created ON processed_webhook_events(created_at);

    CREATE TABLE IF NOT EXISTS user_verifications (
      whatsapp_id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      answer INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      failed_cycles INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  ensureColumn('products', 'category', "TEXT NOT NULL DEFAULT 'Lainnya'");
  ensureColumn('products', 'has_tmail', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('products', 'tmail_access', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('stock_items', 'updated_at', 'TEXT');
  ensureColumn('stock_items', 'reserved_trxid', 'TEXT');
  ensureColumn('stock_items', 'reserved_until', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_stock_reserved_trxid ON stock_items(reserved_trxid);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_stock_reserved_until ON stock_items(status, reserved_until);');
  db.prepare("UPDATE stock_items SET updated_at = COALESCE(updated_at, CURRENT_TIMESTAMP)").run();
  ensureColumn('users', 'lid', 'TEXT');
  ensureColumn('users', 'verified', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'verified_at', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_lid ON users(lid);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_verified ON users(verified);');
  const verifiedMigrated = db.prepare("SELECT value FROM settings WHERE key = 'users_verified_migrated'").get();
  if (!verifiedMigrated) {
    db.prepare(`
      UPDATE users
      SET verified = 1, verified_at = COALESCE(verified_at, CURRENT_TIMESTAMP)
      WHERE (jumlahtransaksi > 0 OR saldo > 0) AND verified = 0
    `).run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('users_verified_migrated', ?, CURRENT_TIMESTAMP)").run(new Date().toISOString());
  }
  ensureColumn('transactions', 'flash_sale_id', 'INTEGER');
  ensureColumn('transactions', 'flash_sale_item_id', 'INTEGER');
  ensureColumn('transactions', 'normal_price', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('transactions', 'customer_email', 'TEXT');
  ensureColumn('transactions', 'customer_password', 'TEXT');
  ensureColumn('categories', 'credential_requirement', "TEXT NOT NULL DEFAULT 'none'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_category_active ON products(category, active);');
  const categoryDone = db.prepare("SELECT value FROM settings WHERE key = 'product_category_migrated'").get();
  if (!categoryDone) {
    const rows = db.prepare("SELECT id, nama FROM products WHERE category IS NULL OR TRIM(category) = '' OR category = 'Lainnya'").all();
    const updateCategory = db.prepare('UPDATE products SET category = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    for (const row of rows) updateCategory.run(guessCategory(row.nama), row.id);
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('product_category_migrated', ?, CURRENT_TIMESTAMP)").run(new Date().toISOString());
  }
  db.prepare("UPDATE products SET category = 'Lainnya' WHERE category IS NULL OR TRIM(category) = ''").run();
  backfillCategories();
}

function ensureColumn(table, column, definition) {
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function audit(action, entity, entityId, details, adminId = null) {
  db.prepare(`
    INSERT INTO audit_logs (admin_id, action, entity, entity_id, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(adminId, action, entity, entityId == null ? null : String(entityId), details == null ? null : JSON.stringify(details));
}

function normalizeCode(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 64);
}

function guessCategory(value) {
  const first = String(value || '').trim().split(/\s+/)[0] || 'Lainnya';
  return normalizeCategory(first);
}

function normalizeCategory(value) {
  const clean = String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[<>]/g, '')
    .slice(0, 40);
  return clean || 'Lainnya';
}

function normalizeDateTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)
    ? `${raw}:00+07:00`
    : raw;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function slugifyCategory(value) {
  const base = normalizeCategory(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'lainnya';
}

function uniqueCategorySlug(name, ignoreId = null) {
  const base = slugifyCategory(name);
  let slug = base;
  let i = 2;
  while (true) {
    const row = db.prepare('SELECT id FROM categories WHERE slug = ? COLLATE NOCASE').get(slug);
    if (!row || Number(row.id) === Number(ignoreId)) return slug;
    slug = `${base}-${i}`;
    i += 1;
  }
}

function categoryRow(row) {
  if (!row) return null;
  return {
    ...row,
    active: !!row.active,
    credential_requirement: normalizeCredentialRequirement(row.credential_requirement),
    category: row.name,
    productCount: Number(row.productCount || 0),
    stockCount: Number(row.stockCount || 0),
  };
}

function normalizeCredentialRequirement(value) {
  const clean = String(value || 'none').trim().toLowerCase();
  return ['none', 'email', 'email_password'].includes(clean) ? clean : 'none';
}

function ensureCategory(name, adminId = null) {
  const normalized = normalizeCategory(name);
  const existing = db.prepare('SELECT id FROM categories WHERE name = ? COLLATE NOCASE').get(normalized);
  if (existing) return existing.id;
  const sort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 10 AS nextSort FROM categories').get().nextSort;
  const info = db.prepare(`
    INSERT INTO categories (name, slug, active, sort_order, credential_requirement)
    VALUES (?, ?, 1, ?, 'none')
  `).run(normalized, uniqueCategorySlug(normalized), Number(sort || 10));
  audit('create_from_product', 'category', info.lastInsertRowid, { name: normalized }, adminId);
  return Number(info.lastInsertRowid);
}

function backfillCategories() {
  ensureCategory('Lainnya');
  const rows = db.prepare("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND TRIM(category) <> ''").all();
  for (const row of rows) ensureCategory(row.category);
}

function paginationOptions(filters = {}, defaultLimit = 25) {
  const page = Math.max(1, Number.parseInt(filters.page || 1, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(filters.limit || defaultLimit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

function paginatedResult({ sql, countSql, params = [], page, limit, offset, map = (row) => row }) {
  const total = Number(db.prepare(countSql).get(...params).total || 0);
  const items = db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit, offset).map(map);
  return {
    items,
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

function parseStockLines(input) {
  const raw = Array.isArray(input) ? input.join('\n') : String(input || '');
  const lines = raw
    .split(/\r?\n|,/)
    .map((line) => String(line || '').trim());
  const seen = new Set();
  const valid = [];
  let empty = 0;
  let duplicate = 0;

  for (const line of lines) {
    if (!line) {
      empty += 1;
      continue;
    }
    if (seen.has(line)) {
      duplicate += 1;
      continue;
    }
    seen.add(line);
    valid.push(line);
  }

  return {
    total: lines.length,
    empty,
    duplicate,
    valid,
  };
}

function upsertProductLegacy(item) {
  const kode = String(item?.kode || '').trim();
  const nama = String(item?.nama || kode || 'Produk').trim();
  const category = normalizeCategory(item?.category || item?.kategori || guessCategory(nama));
  if (!kode) return null;
  ensureCategory(category);

  const existing = db.prepare('SELECT id FROM products WHERE kode = ? COLLATE NOCASE').get(kode);
  if (existing) {
    db.prepare(`
      UPDATE products
      SET nama = ?, category = ?, harga = ?, deskripsi = ?, snk = ?, terjual = ?, active = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      nama,
      category,
      Number(item?.harga || 0),
      String(item?.deskripsi || ''),
      String(item?.snk || ''),
      Number(item?.terjual || 0),
      item?.active === false || item?.active === 0 ? 0 : 1,
      existing.id
    );
    return existing.id;
  }

  const info = db.prepare(`
    INSERT INTO products (nama, kode, category, harga, deskripsi, snk, terjual, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    nama,
    kode,
    category,
    Number(item?.harga || 0),
    String(item?.deskripsi || ''),
    String(item?.snk || ''),
    Number(item?.terjual || 0),
    item?.active === false || item?.active === 0 ? 0 : 1
  );
  return Number(info.lastInsertRowid);
}

function replaceStock(productId, data) {
  db.prepare('DELETE FROM stock_items WHERE product_id = ? AND status = ?').run(productId, 'available');
  const insert = db.prepare('INSERT INTO stock_items (product_id, value, status) VALUES (?, ?, ?)');
  for (const line of Array.isArray(data) ? data : []) {
    const value = String(line || '').trim();
    if (value) insert.run(productId, value, 'available');
  }
}

const writeProductsLegacyTx = db.transaction((items) => {
  const keep = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const productId = upsertProductLegacy(item);
    if (!productId) continue;
    keep.add(productId);
    replaceStock(productId, item?.data || []);
  }
  if (keep.size) {
    const placeholders = Array.from(keep).map(() => '?').join(',');
    db.prepare(`DELETE FROM products WHERE id NOT IN (${placeholders})`).run(...keep);
  } else {
    db.prepare('DELETE FROM products').run();
  }
});

function productRow(row) {
  const bulkTiers = listBulkTiers(row.id);
  const validTiers = bulkTiers.filter((tier) => tier.valid);
  const hasTmail = Boolean(Number(row.has_tmail || 0));
  const tmailAccess = hasTmail ? String(row.tmail_access || '').trim() : '';
  return {
    ...row,
    active: !!row.active,
    has_tmail: hasTmail,
    tmail_access: tmailAccess,
    category: normalizeCategory(row.category),
    bulkTiers,
    bulkPriceFrom: validTiers.length ? validTiers[validTiers.length - 1].price_per_unit : null,
    bulkTierCount: validTiers.length,
    bulkTierInvalidCount: bulkTiers.length - validTiers.length,
  };
}

function listProducts({ includeInactive = false, q = '', category = '', page, limit, paginated = false } = {}) {
  cleanupExpiredOrderReservations();
  const params = [includeInactive ? 1 : 0];
  const where = ['(? = 1 OR p.active = 1)'];
  const needle = String(q || '').trim();
  if (needle) {
    where.push('(p.nama LIKE ? OR p.kode LIKE ? OR p.category LIKE ?)');
    params.push(`%${needle}%`, `%${needle}%`, `%${needle}%`);
  }
  if (category) {
    where.push('p.category = ? COLLATE NOCASE');
    params.push(normalizeCategory(category));
  }
  const whereSql = where.join(' AND ');
  const sql = `
    SELECT
      p.*,
      COUNT(CASE WHEN s.status = 'available' THEN 1 END) AS stok
    FROM products p
    LEFT JOIN stock_items s ON s.product_id = p.id
    WHERE ${whereSql}
    GROUP BY p.id
    ORDER BY p.nama COLLATE NOCASE ASC
  `;
  if (paginated || page || limit) {
    const opts = paginationOptions({ page, limit }, 25);
    return paginatedResult({
      sql,
      countSql: `SELECT COUNT(*) AS total FROM products p WHERE ${whereSql}`,
      params,
      ...opts,
      map: productRow,
    });
  }
  return db.prepare(sql).all(...params).map(productRow);
}

function listProductsLegacy({ includeInactive = false } = {}) {
  const products = listProducts({ includeInactive });
  const stockStmt = db.prepare('SELECT value FROM stock_items WHERE product_id = ? AND status = ? ORDER BY id ASC');
  return products.map((p) => ({
    nama: p.nama,
    kode: p.kode,
    category: p.category || 'Lainnya',
    harga: Number(p.harga || 0),
    deskripsi: p.deskripsi || '',
    snk: p.snk || '',
    has_tmail: Boolean(p.has_tmail),
    tmail_access: p.has_tmail ? String(p.tmail_access || '') : '',
    data: stockStmt.all(p.id, 'available').map((s) => s.value),
    terjual: Number(p.terjual || 0),
    active: !!p.active,
  }));
}

function createProduct(input, adminId = null) {
  const kode = normalizeCode(input.kode);
  const category = normalizeCategory(input.category || input.kategori || guessCategory(input.nama));
  const hasTmail = input.has_tmail === true || input.has_tmail === 1 || input.has_tmail === '1' || input.has_tmail === 'true';
  const tmailAccess = hasTmail ? String(input.tmail_access || '').trim().slice(0, 1000) : '';
  ensureCategory(category, adminId);
  const info = db.prepare(`
    INSERT INTO products (nama, kode, category, harga, deskripsi, snk, has_tmail, tmail_access, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(input.nama || '').trim(),
    kode,
    category,
    Number(input.harga || 0),
    String(input.deskripsi || ''),
    String(input.snk || ''),
    hasTmail ? 1 : 0,
    tmailAccess,
    input.active === false ? 0 : 1
  );
  audit('create', 'product', kode, { ...input, kode, category, has_tmail: hasTmail }, adminId);
  return getProductById(Number(info.lastInsertRowid), true);
}

function updateProduct(id, input, adminId = null) {
  const current = getProductById(id, true);
  if (!current) return null;
  const kode = input.kode === undefined ? current.kode : normalizeCode(input.kode);
  const category = input.category === undefined && input.kategori === undefined
    ? current.category
    : normalizeCategory(input.category || input.kategori);
  const hasTmail = input.has_tmail === undefined
    ? Boolean(current.has_tmail)
    : (input.has_tmail === true || input.has_tmail === 1 || input.has_tmail === '1' || input.has_tmail === 'true');
  const tmailAccess = hasTmail
    ? String(input.tmail_access === undefined ? (current.tmail_access || '') : (input.tmail_access || '')).trim().slice(0, 1000)
    : '';
  ensureCategory(category, adminId);
  db.prepare(`
    UPDATE products
    SET nama = ?, kode = ?, category = ?, harga = ?, deskripsi = ?, snk = ?, has_tmail = ?, tmail_access = ?, active = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    String(input.nama ?? current.nama).trim(),
    kode,
    category,
    Number(input.harga ?? current.harga),
    String(input.deskripsi ?? current.deskripsi ?? ''),
    String(input.snk ?? current.snk ?? ''),
    hasTmail ? 1 : 0,
    tmailAccess,
    input.active === undefined ? (current.active ? 1 : 0) : (input.active ? 1 : 0),
    id
  );
  audit('update', 'product', id, { ...input, category, has_tmail: hasTmail }, adminId);
  return getProductById(id, true);
}

const createProductWithBulkTiers = db.transaction((input, adminId = null) => {
  const tiers = input.bulkTiers ?? input.bulk_tiers ?? [];
  validateBulkTiers(tiers, Number(input.harga || 0));
  const product = createProduct(input, adminId);
  setBulkTiers(product.id, tiers, adminId);
  return getProductById(product.id, true);
});

const updateProductWithBulkTiers = db.transaction((id, input, adminId = null) => {
  const current = getProductById(Number(id), true);
  if (!current) return null;
  const nextPrice = Number(input.harga ?? current.harga);
  const hasBulkTiers = input.bulkTiers !== undefined || input.bulk_tiers !== undefined;
  const tiers = hasBulkTiers
    ? (input.bulkTiers ?? input.bulk_tiers)
    : listBulkTiers(current.id).map(({ min_qty, price_per_unit }) => ({ min_qty, price_per_unit }));
  validateBulkTiers(tiers, nextPrice);
  updateProduct(current.id, input, adminId);
  if (hasBulkTiers) setBulkTiers(current.id, tiers, adminId);
  return getProductById(current.id, true);
});

function deleteProduct(id, adminId = null) {
  cleanupExpiredOrderReservations();
  cleanupExpiredFlashSaleReservations();
  const product = getProductById(id, true);
  if (!product) return false;
  const activeOrderResv = db.prepare(`
    SELECT COUNT(*) AS total FROM stock_items
    WHERE product_id = ? AND status = 'order_reserved'
  `).get(Number(id))?.total || 0;
  const activeFlashResv = db.prepare(`
    SELECT COUNT(*) AS total
    FROM flash_sale_reservations fsr
    JOIN flash_sale_items fsi ON fsi.id = fsr.sale_item_id
    WHERE fsi.product_id = ? AND fsr.status = 'pending'
  `).get(Number(id))?.total || 0;
  if (Number(activeOrderResv) > 0 || Number(activeFlashResv) > 0) {
    throw new Error('PRODUCT_HAS_ACTIVE_RESERVATION');
  }
  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  audit('delete', 'product', id, product, adminId);
  return true;
}

function bulkDeleteProducts(ids, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  const deleted = [];
  for (const id of clean) {
    if (deleteProduct(id, adminId)) deleted.push(id);
  }
  audit('bulk_delete', 'product', 'bulk', { requested: clean.length, deleted }, adminId);
  return { requested: clean.length, deleted: deleted.length, ids: deleted };
}

function bulkSetProductActive(ids, active, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  if (!clean.length) return { updated: 0, ids: [] };
  const placeholders = clean.map(() => '?').join(',');
  db.prepare(`UPDATE products SET active = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`)
    .run(active ? 1 : 0, ...clean);
  audit(active ? 'bulk_activate' : 'bulk_deactivate', 'product', 'bulk', { ids: clean }, adminId);
  return { updated: db.prepare(`SELECT COUNT(*) AS total FROM products WHERE id IN (${placeholders})`).get(...clean).total, ids: clean };
}

function getProductById(id, includeInactive = false) {
  return listProducts({ includeInactive }).find((p) => Number(p.id) === Number(id)) || null;
}

function getProductByCode(kode, includeInactive = false) {
  cleanupExpiredOrderReservations();
  const product = db.prepare(`
    SELECT * FROM products WHERE kode = ? COLLATE NOCASE AND (? = 1 OR active = 1)
  `).get(String(kode || ''), includeInactive ? 1 : 0);
  if (!product) return null;
  const stok = db.prepare('SELECT COUNT(*) AS total FROM stock_items WHERE product_id = ? AND status = ?').get(product.id, 'available').total;
  return productRow({ ...product, stok });
}

function listProductCategories({ includeInactive = false, includeFallback = false, q = '' } = {}) {
  cleanupExpiredOrderReservations();
  const params = [includeInactive ? 1 : 0];
  const where = ['(? = 1 OR c.active = 1)'];
  if (!includeFallback) where.push("c.name <> 'Lainnya' COLLATE NOCASE");
  const needle = String(q || '').trim();
  if (needle) {
    where.push('c.name LIKE ?');
    params.push(`%${needle}%`);
  }
  const whereSql = where.join(' AND ');
  return db.prepare(`
    SELECT
      c.*,
      COUNT(DISTINCT p.id) AS productCount,
      COALESCE(SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END), 0) AS stockCount
    FROM categories c
    LEFT JOIN products p ON p.category = c.name COLLATE NOCASE AND (? = 1 OR p.active = 1)
    LEFT JOIN stock_items s ON s.product_id = p.id
    WHERE ${whereSql}
    GROUP BY c.id
    ORDER BY c.sort_order ASC, c.name COLLATE NOCASE ASC
  `).all(includeInactive ? 1 : 0, ...params).map(categoryRow);
}

function listCategories(filters = {}) {
  return listProductCategories(filters);
}

function createCategory(input, adminId = null) {
  const name = normalizeCategory(input.name || input.category);
  const nextSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 10 AS nextSort FROM categories').get().nextSort;
  const sortOrder = input.sort_order === undefined ? Number(nextSort || 10) : Number(input.sort_order || 0);
  const caption = String(input.caption || '').slice(0, 600);
  const bannerPath = String(input.banner_path || '').slice(0, 500);
  const credentialRequirement = normalizeCredentialRequirement(input.credential_requirement);
  const info = db.prepare(`
    INSERT INTO categories (name, slug, active, sort_order, credential_requirement, caption, banner_path)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    uniqueCategorySlug(name),
    input.active === false ? 0 : 1,
    sortOrder,
    credentialRequirement,
    caption,
    bannerPath
  );
  audit('create', 'category', info.lastInsertRowid, { name, sortOrder, credentialRequirement }, adminId);
  return listCategories({ includeInactive: true }).find((cat) => Number(cat.id) === Number(info.lastInsertRowid));
}

function updateCategory(id, input, adminId = null) {
  const current = db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(id));
  if (!current) return null;
  const nextName = input.name === undefined && input.category === undefined
    ? current.name
    : normalizeCategory(input.name || input.category);
  const nextSlug = nextName === current.name ? current.slug : uniqueCategorySlug(nextName, current.id);
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE categories
      SET name = ?, slug = ?, active = ?, sort_order = ?, credential_requirement = ?, caption = ?, banner_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      nextName,
      nextSlug,
      input.active === undefined ? current.active : (input.active ? 1 : 0),
      input.sort_order === undefined ? current.sort_order : Number(input.sort_order || 0),
      input.credential_requirement === undefined ? normalizeCredentialRequirement(current.credential_requirement) : normalizeCredentialRequirement(input.credential_requirement),
      input.caption === undefined ? current.caption : String(input.caption || '').slice(0, 600),
      input.banner_path === undefined ? current.banner_path : String(input.banner_path || '').slice(0, 500),
      current.id
    );
    if (nextName !== current.name) {
      db.prepare('UPDATE products SET category = ?, updated_at = CURRENT_TIMESTAMP WHERE category = ? COLLATE NOCASE')
        .run(nextName, current.name);
    }
    audit('update', 'category', current.id, { before: current.name, after: nextName, input }, adminId);
  });
  tx();
  return listCategories({ includeInactive: true }).find((cat) => Number(cat.id) === Number(id));
}

function deleteCategory(id, options = {}, adminId = null) {
  const current = db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(id));
  if (!current) return { deleted: false, reason: 'not_found' };
  if (current.name.toLowerCase() === 'lainnya') return { deleted: false, reason: 'default_category' };
  const productCount = db.prepare('SELECT COUNT(*) AS total FROM products WHERE category = ? COLLATE NOCASE').get(current.name).total;
  const reassignTo = options.reassignTo ? normalizeCategory(options.reassignTo) : '';
  if (productCount > 0 && !reassignTo) return { deleted: false, reason: 'category_in_use', productCount };
  const tx = db.transaction(() => {
    if (productCount > 0) {
      ensureCategory(reassignTo, adminId);
      db.prepare('UPDATE products SET category = ?, updated_at = CURRENT_TIMESTAMP WHERE category = ? COLLATE NOCASE')
        .run(reassignTo, current.name);
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(current.id);
    audit('delete', 'category', current.id, { name: current.name, productCount, reassignTo }, adminId);
  });
  tx();
  return { deleted: true, productCount, reassignTo };
}

function reorderCategories(ids, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  if (!clean.length) return { updated: 0, ids: [] };
  const rows = db.prepare(`SELECT id, name FROM categories WHERE id IN (${clean.map(() => '?').join(',')})`).all(...clean);
  const allowed = clean.filter((id) => {
    const row = rows.find((item) => normWaId(item.id) === Number(id));
    return row && String(row.name || '').toLowerCase() !== 'lainnya';
  });
  const update = db.prepare('UPDATE categories SET sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const tx = db.transaction(() => {
    allowed.forEach((id, index) => update.run((index + 1) * 10, id));
    audit('reorder', 'category', 'bulk', { ids: allowed }, adminId);
  });
  tx();
  return { updated: allowed.length, ids: allowed };
}

function listStock(productId, filters = {}) {
  const params = [Number(productId)];
  const where = ['product_id = ?'];
  if (filters.status && filters.status !== 'all') {
    where.push('status = ?');
    params.push(String(filters.status));
  }
  if (filters.q) {
    where.push('value LIKE ?');
    params.push(`%${String(filters.q).trim()}%`);
  }
  const whereSql = where.join(' AND ');
  const sql = `
    SELECT id, value, status, sold_at, created_at
    FROM stock_items
    WHERE ${whereSql}
    ORDER BY status ASC, id ASC
  `;
  if (filters.paginated || filters.page || filters.limit) {
    const opts = paginationOptions(filters, 50);
    return paginatedResult({
      sql,
      countSql: `SELECT COUNT(*) AS total FROM stock_items WHERE ${whereSql}`,
      params,
      ...opts,
    });
  }
  return db.prepare(sql).all(...params);
}

function addStock(productId, lines, adminId = null) {
  const product = getProductById(productId, true);
  if (!product) return { added: 0, skipped: 0 };
  const existing = new Set(db.prepare('SELECT value FROM stock_items WHERE product_id = ? AND status = ?').all(productId, 'available').map((r) => r.value));
  const parsed = parseStockLines(lines);
  const clean = parsed.valid;
  const insert = db.prepare('INSERT INTO stock_items (product_id, value, status) VALUES (?, ?, ?)');
  let added = 0;
  for (const line of clean) {
    if (existing.has(line)) continue;
    insert.run(productId, line, 'available');
    existing.add(line);
    added += 1;
  }
  audit('add_stock', 'product', productId, { added, skipped: clean.length - added }, adminId);
  return { added, skipped: clean.length - added, empty: parsed.empty, duplicate: parsed.duplicate };
}

function previewStockImport(productId, lines) {
  const product = getProductById(productId, true);
  if (!product) return null;
  const parsed = parseStockLines(lines);
  const existing = new Set(db.prepare('SELECT value FROM stock_items WHERE product_id = ? AND status = ?').all(productId, 'available').map((r) => r.value));
  const alreadyExists = parsed.valid.filter((line) => existing.has(line));
  const valid = parsed.valid.filter((line) => !existing.has(line));
  return {
    total: parsed.total,
    empty: parsed.empty,
    duplicate: parsed.duplicate,
    alreadyExists: alreadyExists.length,
    validCount: valid.length,
    valid,
    sample: valid.slice(0, 10),
  };
}

function bulkAddStock(productId, lines, adminId = null) {
  const product = getProductById(productId, true);
  if (!product) return null;
  const parsed = parseStockLines(lines);
  const existing = new Set(db.prepare('SELECT value FROM stock_items WHERE product_id = ? AND status = ?').all(productId, 'available').map((r) => r.value));
  const insert = db.prepare('INSERT INTO stock_items (product_id, value, status) VALUES (?, ?, ?)');
  const addedIds = [];
  let alreadyExists = 0;

  const tx = db.transaction(() => {
    for (const line of parsed.valid) {
      if (existing.has(line)) {
        alreadyExists += 1;
        continue;
      }
      const info = insert.run(productId, line, 'available');
      addedIds.push(Number(info.lastInsertRowid));
      existing.add(line);
    }
  });
  tx();

  audit('bulk_add_stock', 'product', productId, {
    total: parsed.total,
    added: addedIds.length,
    empty: parsed.empty,
    duplicate: parsed.duplicate,
    alreadyExists,
  }, adminId);

  return {
    added: addedIds.length,
    addedIds,
    empty: parsed.empty,
    duplicate: parsed.duplicate,
    alreadyExists,
  };
}

function bulkDeleteStockItems(ids, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  if (!clean.length) return { deleted: 0, ids: [] };
  const placeholders = clean.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, product_id, value FROM stock_items WHERE id IN (${placeholders}) AND status = 'available'`).all(...clean);
  const allowed = rows.map((row) => Number(row.id));
  if (allowed.length) {
    db.prepare(`DELETE FROM stock_items WHERE id IN (${allowed.map(() => '?').join(',')}) AND status = 'available'`).run(...allowed);
  }
  audit('bulk_delete_stock', 'stock_item', 'bulk', { requested: clean.length, deleted: allowed }, adminId);
  return {
    deleted: allowed.length,
    ids: allowed,
    deletedItems: rows.map((row) => ({ id: Number(row.id), product_id: Number(row.product_id), value: row.value })),
    skipped: clean.length - allowed.length,
  };
}

function bulkDeleteStockByText(productId, lines, adminId = null) {
  const product = getProductById(productId, true);
  if (!product) return null;
  const parsed = parseStockLines(lines);
  if (!parsed.valid.length) return { deleted: 0, ids: [], skipped: 0 };
  const placeholders = parsed.valid.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id FROM stock_items
    WHERE product_id = ? AND status = 'available' AND value IN (${placeholders})
  `).all(productId, ...parsed.valid);
  return bulkDeleteStockItems(rows.map((row) => row.id), adminId);
}

function updateStockItem(stockId, value, adminId = null) {
  cleanupExpiredOrderReservations();
  const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(stockId);
  if (!item) return null;
  if (item.status !== 'available') {
    throw new Error('STOCK_ITEM_LOCKED');
  }
  db.prepare('UPDATE stock_items SET value = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?')
    .run(String(value || '').trim(), stockId, 'available');
  audit('update_stock', 'stock_item', stockId, { value }, adminId);
  return db.prepare('SELECT * FROM stock_items WHERE id = ?').get(stockId);
}

function deleteStockItem(stockId, adminId = null) {
  cleanupExpiredOrderReservations();
  const item = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(stockId);
  if (!item) return false;
  if (item.status !== 'available') {
    throw new Error('STOCK_ITEM_LOCKED');
  }
  db.prepare('DELETE FROM stock_items WHERE id = ? AND status = ?').run(stockId, 'available');
  audit('delete_stock', 'stock_item', stockId, item, adminId);
  return true;
}

const replaceUsersLegacyTx = db.transaction((users) => {
  db.prepare('DELETE FROM users').run();
  const insert = db.prepare(`
    INSERT INTO users (whatsapp_id, saldo, jumlahtransaksi, pengeluaran)
    VALUES (?, ?, ?, ?)
  `);
  for (const user of Array.isArray(users) ? users : []) {
    insert.run(normWaId(user.id), Number(user.saldo || 0), Number(user.jumlahtransaksi || 0), Number(user.pengeluaran || 0));
  }
});

function listUsers(filters = {}) {
  const params = [];
  const where = [];
  if (filters.q) {
    where.push('(CAST(u.whatsapp_id AS TEXT) LIKE ? OR u.username LIKE ? OR u.first_name LIKE ?)');
    const needle = `%${String(filters.q).trim()}%`;
    params.push(needle, needle, needle);
  }
  if (filters.verified === '1' || filters.verified === 1 || filters.verified === true) {
    where.push('u.verified = 1');
  } else if (filters.verified === '0' || filters.verified === 0 || filters.verified === false) {
    where.push('u.verified = 0');
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const orderMap = {
    saldo_desc: 'u.saldo DESC, total_spend DESC, u.id DESC',
    spend_desc: 'total_spend DESC, u.saldo DESC, u.id DESC',
    newest: 'u.created_at DESC, u.id DESC',
  };
  const orderBy = orderMap[String(filters.sort || 'newest')] || orderMap.newest;
  const sql = `
    SELECT
      u.*,
      COUNT(t.id) AS trx_count,
      COALESCE(SUM(t.harga), 0) AS total_spend
    FROM users u
    LEFT JOIN transactions t ON t.whatsapp_id = u.whatsapp_id
    ${whereSql}
    GROUP BY u.id
    ORDER BY ${orderBy}
  `;
  if (filters.paginated || filters.page || filters.limit) {
    const opts = paginationOptions(filters, 25);
    const paged = paginatedResult({
      sql,
      countSql: `SELECT COUNT(*) AS total FROM users u ${whereSql}`,
      params,
      ...opts,
    });
    const agg = db.prepare(`
      SELECT
        COUNT(*) AS totalUsers,
        COALESCE(SUM(CASE WHEN u.verified = 1 THEN 1 ELSE 0 END), 0) AS verifiedUsers,
        COALESCE(SUM(u.saldo), 0) AS totalSaldo
      FROM users u
      ${whereSql}
    `).get(...params);
    const spendAgg = db.prepare(`
      SELECT COALESCE(SUM(t.harga), 0) AS totalSpend
      FROM transactions t
      WHERE t.whatsapp_id IN (SELECT u.whatsapp_id FROM users u ${whereSql})
    `).get(...params);
    return {
      ...paged,
      summary: {
        totalUsers: Number(agg?.totalUsers || 0),
        verifiedUsers: Number(agg?.verifiedUsers || 0),
        totalSaldo: Number(agg?.totalSaldo || 0),
        totalSpend: Number(spendAgg?.totalSpend || 0),
      },
    };
  }
  return db.prepare(sql).all(...params);
}

function isUserVerified(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return false;
  const row = db.prepare('SELECT verified FROM users WHERE whatsapp_id = ?').get(id);
  return Boolean(Number(row?.verified || 0) === 1);
}

function setUserVerified(whatsappId, verified = true, adminId = null) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  ensureUser(id);
  const flag = verified ? 1 : 0;
  db.prepare(`
    UPDATE users
    SET verified = ?,
        verified_at = CASE WHEN ? = 1 THEN COALESCE(verified_at, CURRENT_TIMESTAMP) ELSE NULL END,
        updated_at = CURRENT_TIMESTAMP
    WHERE whatsapp_id = ?
  `).run(flag, flag, id);
  if (flag === 1) {
    db.prepare('DELETE FROM user_verifications WHERE whatsapp_id = ?').run(id);
  }
  if (adminId) {
    audit(flag === 1 ? 'verify_user_manual' : 'reset_user_verification', 'user', id, { verified: Boolean(flag) }, adminId);
  }
  return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(id);
}

function getUserVerificationChallenge(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  const row = db.prepare('SELECT * FROM user_verifications WHERE whatsapp_id = ?').get(id);
  if (!row) return null;
  return {
    whatsappId: String(row.whatsapp_id),
    question: String(row.question || ''),
    answer: Number(row.answer),
    attempts: Number(row.attempts || 0),
    failedCycles: Number(row.failed_cycles || 0),
    expiresAt: Number(row.expires_at || 0),
    lockedUntil: Number(row.locked_until || 0),
  };
}

function saveUserVerificationChallenge(whatsappId, {
  question,
  answer,
  attempts = 0,
  failedCycles = 0,
  expiresAt,
  lockedUntil = 0,
}) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  db.prepare(`
    INSERT INTO user_verifications (whatsapp_id, question, answer, attempts, failed_cycles, expires_at, locked_until, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(whatsapp_id) DO UPDATE SET
      question = excluded.question,
      answer = excluded.answer,
      attempts = excluded.attempts,
      failed_cycles = excluded.failed_cycles,
      expires_at = excluded.expires_at,
      locked_until = excluded.locked_until,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    id,
    String(question || ''),
    Number(answer || 0),
    Number(attempts || 0),
    Number(failedCycles || 0),
    Number(expiresAt || 0),
    Number(lockedUntil || 0)
  );
  return getUserVerificationChallenge(id);
}

function clearUserVerificationChallenge(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return false;
  return db.prepare('DELETE FROM user_verifications WHERE whatsapp_id = ?').run(id).changes > 0;
}

function listUsersLegacy() {
  return listUsers().map((u) => ({
    id: String(u.whatsapp_id),
    saldo: Number(u.saldo || 0),
    jumlahtransaksi: Number(u.jumlahtransaksi || u.trx_count || 0),
    pengeluaran: Number(u.pengeluaran || u.total_spend || 0),
  }));
}

function ensureUser(whatsappId, profile = {}) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  const firstName = profile.first_name || profile.push_name || profile.pushName || null;
  const username = profile.username || null;
  const jid = profile.jid || null;
  const lid = profile.lid ? String(profile.lid).trim() : null;
  const existing = db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(id);
  if (existing) {
    db.prepare("UPDATE users SET username = COALESCE(?, username), first_name = COALESCE(?, first_name), jid = COALESCE(?, jid), lid = COALESCE(?, lid), bot_status = 'active', last_seen_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?")
      .run(username, firstName, jid, lid, id);
    return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(id);
  }
  db.prepare("INSERT INTO users (whatsapp_id, jid, lid, username, first_name, bot_status, last_seen_at) VALUES (?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)")
    .run(id, jid, lid, username, firstName);
  return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(id);
}

function getUserByWhatsappId(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(id) || null;
}

function findWhatsappIdByLid(lid) {
  const clean = String(lid || '').trim().split(':')[0].replace(/@lid$/i, '');
  if (!clean) return null;
  const row = db.prepare('SELECT whatsapp_id FROM users WHERE lid = ? OR lid = ? LIMIT 1').get(clean, `${clean}@lid`);
  return row ? String(row.whatsapp_id) : null;
}

function linkUserLid(whatsappId, lid) {
  const id = normWaId(whatsappId);
  const cleanLid = String(lid || '').trim().split(':')[0].replace(/@lid$/i, '');
  if (!id || !cleanLid || id.startsWith('lid:')) return false;
  ensureUser(id, { lid: cleanLid });
  db.prepare('UPDATE users SET lid = ?, updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?').run(cleanLid, id);
  return true;
}

function getUserJid(whatsappId) {
  const user = getUserByWhatsappId(whatsappId);
  return user?.jid || null;
}

function adjustSaldo(whatsappId, amount, reason = 'manual', adminId = null) {
  const delta = Number(amount);
  if (!Number.isSafeInteger(delta) || Math.abs(delta) > 1_000_000_000) {
    throw new Error('INVALID_SALDO_AMOUNT');
  }
  ensureUser(whatsappId);
  db.prepare('UPDATE users SET saldo = MAX(0, saldo + ?), updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?').run(delta, normWaId(whatsappId));
  audit('adjust_saldo', 'user', whatsappId, { amount: delta, reason }, adminId);
  return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(normWaId(whatsappId));
}

function setSaldo(whatsappId, saldo, adminId = null) {
  const target = Number(saldo);
  if (!Number.isSafeInteger(target) || target < 0 || target > 1_000_000_000) {
    throw new Error('INVALID_SALDO_AMOUNT');
  }
  ensureUser(whatsappId);
  db.prepare('UPDATE users SET saldo = ?, updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?').run(target, normWaId(whatsappId));
  audit('set_saldo', 'user', whatsappId, { saldo: target }, adminId);
  return db.prepare('SELECT * FROM users WHERE whatsapp_id = ?').get(normWaId(whatsappId));
}

const replaceTransactionsLegacyTx = db.transaction((items) => {
  db.prepare('DELETE FROM transactions').run();
  const insert = db.prepare(`
    INSERT INTO transactions (whatsapp_id, nama, kode, jumlah, harga, tanggal, payment, status, trxid)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of Array.isArray(items) ? items : []) {
    insert.run(
      normWaId(item.id),
      String(item.nama || ''),
      String(item.kode || ''),
      Number(item.jumlah || 1),
      Number(item.harga || 0),
      String(item.tanggal || new Date().toISOString()),
      String(item.payment || 'unknown'),
      String(item.status || 'success'),
      item.trxid || null
    );
  }
});

function listTransactions(filters = {}) {
  const params = [];
  const where = [];
  if (filters.whatsapp_id || filters.user_id) {
    where.push('t.whatsapp_id = ?');
    params.push(normWaId(filters.whatsapp_id || filters.user_id));
  }
  if (filters.kode) {
    where.push('t.kode = ? COLLATE NOCASE');
    params.push(String(filters.kode));
  }
  if (filters.payment) {
    where.push('t.payment = ?');
    params.push(String(filters.payment));
  }
  if (filters.status) {
    where.push('t.status = ?');
    params.push(String(filters.status));
  }
  if (filters.month) {
    where.push("strftime('%Y-%m', t.tanggal) = ?");
    params.push(String(filters.month));
  }
  if (filters.q) {
    where.push('(t.nama LIKE ? OR t.kode LIKE ? OR t.trxid LIKE ? OR CAST(t.whatsapp_id AS TEXT) LIKE ? OR u.username LIKE ? OR u.first_name LIKE ?)');
    const needle = `%${String(filters.q).trim()}%`;
    params.push(needle, needle, needle, needle, needle, needle);
  }
  if (filters.from) {
    where.push('t.tanggal >= ?');
    params.push(String(filters.from));
  }
  if (filters.to) {
    where.push('t.tanggal <= ?');
    params.push(String(filters.to));
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const fromJoin = 'FROM transactions t LEFT JOIN users u ON u.whatsapp_id = t.whatsapp_id';
  const sql = `
    SELECT t.*, u.username AS username, u.first_name AS first_name
    ${fromJoin}
    ${clause}
    ORDER BY datetime(t.tanggal) DESC, t.id DESC
  `;
  if (filters.paginated || filters.page) {
    const opts = paginationOptions(filters, 50);
    const paged = paginatedResult({
      sql,
      countSql: `SELECT COUNT(*) AS total ${fromJoin} ${clause}`,
      params,
      ...opts,
    });
    const agg = db.prepare(`
      SELECT
        COUNT(*) AS count,
        COALESCE(SUM(t.harga), 0) AS totalOmzet,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(t.payment, '')) LIKE '%qris%' THEN t.harga ELSE 0 END), 0) AS qrisOmzet,
        COALESCE(SUM(CASE WHEN LOWER(COALESCE(t.payment, '')) LIKE '%saldo%' THEN t.harga ELSE 0 END), 0) AS saldoOmzet
      ${fromJoin}
      ${clause}
    `).get(...params);
    return {
      ...paged,
      summary: {
        count: Number(agg?.count || 0),
        totalOmzet: Number(agg?.totalOmzet || 0),
        qrisOmzet: Number(agg?.qrisOmzet || 0),
        saldoOmzet: Number(agg?.saldoOmzet || 0),
      },
    };
  }
  return db.prepare(`${sql} LIMIT ?`).all(...params, Math.min(100000, Number(filters.limit || 500)));
}

const CREDENTIAL_ENC_PREFIX = 'enc:v1:';

function credentialCipherKey() {
  const seed = process.env.CREDENTIAL_ENCRYPTION_KEY
    || process.env.ADMIN_SESSION_SECRET
    || 'kabeyya-whatsapp-credential-key';
  return crypto.createHash('sha256').update(`kabeyya:cred:${seed}`).digest();
}

function encryptCredentialSecret(plain) {
  const value = String(plain || '');
  if (!value) return null;
  if (value.startsWith(CREDENTIAL_ENC_PREFIX)) return value;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', credentialCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CREDENTIAL_ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptCredentialSecret(stored) {
  const value = String(stored || '');
  if (!value) return '';
  if (!value.startsWith(CREDENTIAL_ENC_PREFIX)) return value;
  const parts = value.slice(CREDENTIAL_ENC_PREFIX.length).split('.');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', credentialCipherKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function listTransactionsLegacy() {
  return listTransactions({ limit: 100000 }).map((t) => ({
    id: String(t.whatsapp_id),
    transaction_id: Number(t.id),
    nama: t.nama,
    kode: t.kode,
    jumlah: Number(t.jumlah || 1),
    harga: Number(t.harga || 0),
    tanggal: t.tanggal,
    payment: t.payment,
    status: t.status,
    trxid: t.trxid || undefined,
    customer_email: t.customer_email || undefined,
    customer_password: t.customer_password ? '[encrypted]' : undefined,
  }));
}

function addTransaction(item) {
  const info = db.prepare(`
    INSERT INTO transactions (
      whatsapp_id, nama, kode, jumlah, harga, tanggal, payment, status, trxid,
      flash_sale_id, flash_sale_item_id, normal_price, customer_email, customer_password
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    normWaId(item.whatsapp_id || item.id),
    String(item.nama || ''),
    String(item.kode || ''),
    Number(item.jumlah || 1),
    Number(item.harga || 0),
    String(item.tanggal || new Date().toISOString()),
    String(item.payment || 'unknown'),
    String(item.status || 'success'),
    item.trxid || null,
    item.flash_sale_id || null,
    item.flash_sale_item_id || null,
    Number(item.normal_price || 0),
    item.customer_email || null,
    encryptCredentialSecret(item.customer_password)
  );
  return Number(info.lastInsertRowid);
}

function setTransactionCredential(transactionId, { email = '', password = '' } = {}) {
  const id = Number(transactionId || 0);
  if (!id) return false;
  const info = db.prepare(`
    UPDATE transactions
    SET customer_email = ?, customer_password = ?
    WHERE id = ?
  `).run(String(email || '').trim() || null, encryptCredentialSecret(password), id);
  return info.changes > 0;
}

const replaceVouchersLegacyTx = db.transaction((items) => {
  db.prepare('DELETE FROM vouchers').run();
  const insertVoucher = db.prepare('INSERT INTO vouchers (kode, potongan, limit_remaining, active) VALUES (?, ?, ?, ?)');
  const insertProduct = db.prepare('INSERT INTO voucher_products (voucher_id, product_code) VALUES (?, ?)');
  const insertUse = db.prepare('INSERT OR IGNORE INTO voucher_redemptions (voucher_id, whatsapp_id) VALUES (?, ?)');
  for (const item of Array.isArray(items) ? items : []) {
    const info = insertVoucher.run(String(item.kode || '').trim(), Number(item.potongan || 0), Number(item.limit || 0), item.active === false ? 0 : 1);
    const voucherId = Number(info.lastInsertRowid);
    for (const code of Array.isArray(item.produk) ? item.produk : ['all']) insertProduct.run(voucherId, String(code || 'all').trim());
    for (const userId of Array.isArray(item.user) ? item.user : []) insertUse.run(voucherId, normWaId(userId));
  }
});

function mapVoucherRows(vouchers) {
  const products = db.prepare('SELECT product_code FROM voucher_products WHERE voucher_id = ? ORDER BY product_code ASC');
  const users = db.prepare('SELECT whatsapp_id FROM voucher_redemptions WHERE voucher_id = ? ORDER BY created_at DESC');
  return vouchers.map((v) => ({
    ...v,
    active: !!v.active,
    products: products.all(v.id).map((p) => p.product_code),
    users: users.all(v.id).map((u) => String(u.whatsapp_id)),
  }));
}

function listVouchers(filters = {}) {
  const params = [];
  const where = [];
  if (filters.q) {
    where.push('kode LIKE ?');
    params.push(`%${String(filters.q).trim()}%`);
  }
  if (filters.active !== undefined && filters.active !== '' && filters.active !== 'all') {
    where.push('active = ?');
    params.push(filters.active === true || filters.active === 'true' || filters.active === '1' ? 1 : 0);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const sql = `SELECT * FROM vouchers ${clause} ORDER BY created_at DESC, kode ASC`;
  if (filters.paginated || filters.page || filters.limit) {
    const opts = paginationOptions(filters, 25);
    const result = paginatedResult({
      sql,
      countSql: `SELECT COUNT(*) AS total FROM vouchers ${clause}`,
      params,
      ...opts,
    });
    return { ...result, items: mapVoucherRows(result.items) };
  }
  return mapVoucherRows(db.prepare(sql).all(...params));
}

function listVouchersLegacy() {
  return listVouchers().map((v) => ({
    kode: v.kode,
    produk: v.products.length ? v.products : ['all'],
    potongan: Number(v.potongan || 0),
    limit: Number(v.limit_remaining || 0),
    user: v.users,
    active: !!v.active,
  }));
}

function createVoucher(input, adminId = null) {
  const codes = Array.isArray(input.produk) ? input.produk : String(input.produk || 'all').split(',');
  const tx = db.transaction(() => {
    const info = db.prepare('INSERT INTO vouchers (kode, potongan, limit_remaining, active) VALUES (?, ?, ?, ?)')
      .run(String(input.kode || '').trim(), Number(input.potongan || 0), Number(input.limit || input.limit_remaining || 0), input.active === false ? 0 : 1);
    const voucherId = Number(info.lastInsertRowid);
    const insertProduct = db.prepare('INSERT INTO voucher_products (voucher_id, product_code) VALUES (?, ?)');
    for (const code of codes.map((c) => String(c || '').trim()).filter(Boolean)) insertProduct.run(voucherId, code);
    audit('create', 'voucher', input.kode, input, adminId);
    return voucherId;
  });
  tx();
  return listVouchers().find((v) => v.kode.toLowerCase() === String(input.kode || '').toLowerCase());
}

function updateVoucher(id, input, adminId = null) {
  const current = db.prepare('SELECT * FROM vouchers WHERE id = ?').get(id);
  if (!current) return null;
  const codes = input.produk === undefined && input.products === undefined
    ? null
    : (Array.isArray(input.produk || input.products) ? (input.produk || input.products) : String(input.produk || input.products || 'all').split(','));
  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE vouchers
      SET kode = ?, potongan = ?, limit_remaining = ?, active = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      String(input.kode ?? current.kode).trim(),
      Number(input.potongan ?? current.potongan),
      Number(input.limit ?? input.limit_remaining ?? current.limit_remaining),
      input.active === undefined ? (current.active ? 1 : 0) : (input.active ? 1 : 0),
      id
    );
    if (codes) {
      db.prepare('DELETE FROM voucher_products WHERE voucher_id = ?').run(id);
      const insertProduct = db.prepare('INSERT INTO voucher_products (voucher_id, product_code) VALUES (?, ?)');
      for (const code of codes.map((c) => String(c || '').trim()).filter(Boolean)) insertProduct.run(id, code);
    }
    audit('update', 'voucher', id, input, adminId);
  });
  tx();
  return listVouchers().find((v) => Number(v.id) === Number(id));
}

function deleteVoucher(id, adminId = null) {
  const current = db.prepare('SELECT * FROM vouchers WHERE id = ?').get(id);
  if (!current) return false;
  db.prepare('DELETE FROM vouchers WHERE id = ?').run(id);
  audit('delete', 'voucher', id, current, adminId);
  return true;
}

function bulkDeleteVouchers(ids, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  const deleted = [];
  for (const id of clean) {
    if (deleteVoucher(id, adminId)) deleted.push(id);
  }
  audit('bulk_delete', 'voucher', 'bulk', { requested: clean.length, deleted }, adminId);
  return { requested: clean.length, deleted: deleted.length, ids: deleted };
}

function bulkSetVoucherActive(ids, active, adminId = null) {
  const clean = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Number.isFinite))];
  if (!clean.length) return { updated: 0, ids: [] };
  const placeholders = clean.map(() => '?').join(',');
  db.prepare(`UPDATE vouchers SET active = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`)
    .run(active ? 1 : 0, ...clean);
  audit(active ? 'bulk_activate' : 'bulk_deactivate', 'voucher', 'bulk', { ids: clean }, adminId);
  return { updated: db.prepare(`SELECT COUNT(*) AS total FROM vouchers WHERE id IN (${placeholders})`).get(...clean).total, ids: clean };
}

function cleanupExpiredVoucherReservations(now = new Date().toISOString()) {
  const expired = db.prepare(`
    SELECT id, voucher_id FROM voucher_reservations
    WHERE status = 'pending' AND datetime(expires_at) <= datetime(?)
  `).all(now);
  if (!expired.length) return 0;
  const tx = db.transaction(() => {
    const mark = db.prepare("UPDATE voucher_reservations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'");
    const restore = db.prepare('UPDATE vouchers SET limit_remaining = limit_remaining + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    let released = 0;
    for (const row of expired) {
      if (mark.run(row.id).changes > 0) {
        restore.run(row.voucher_id);
        released += 1;
      }
    }
    return released;
  });
  return tx();
}

function findVoucherLegacy(kode) {
  cleanupExpiredVoucherReservations();
  const clean = String(kode || '').trim().toLowerCase();
  if (!clean) return undefined;
  return listVouchersLegacy().find((v) => String(v.kode || '').trim().toLowerCase() === clean);
}

function hasPendingVoucherReservation(voucherId, whatsappId) {
  cleanupExpiredVoucherReservations();
  return Boolean(
    db.prepare(`
      SELECT 1 FROM voucher_reservations
      WHERE voucher_id = ? AND whatsapp_id = ? AND status = 'pending'
    `).get(Number(voucherId), normWaId(whatsappId))
  );
}

const reserveVoucherTx = db.transaction(({ kode, productCode = '', whatsappId, trxid, ttlMs = 15 * 60 * 1000 }) => {
  cleanupExpiredVoucherReservations();
  const uid = normWaId(whatsappId);
  const cleanTrx = String(trxid || '').trim();
  if (!uid || !cleanTrx) throw new Error('VOUCHER_RESERVATION_INVALID');

  const existingTrx = db.prepare("SELECT * FROM voucher_reservations WHERE trxid = ? AND status = 'pending'").get(cleanTrx);
  if (existingTrx) {
    const voucher = db.prepare('SELECT * FROM vouchers WHERE id = ?').get(existingTrx.voucher_id);
    return { reservationId: existingTrx.id, voucher };
  }

  const voucher = db.prepare('SELECT * FROM vouchers WHERE kode = ? COLLATE NOCASE AND active = 1').get(String(kode || '').trim());
  if (!voucher) throw new Error('VOUCHER_NOT_FOUND');

  const productCodes = db.prepare('SELECT product_code FROM voucher_products WHERE voucher_id = ?')
    .all(voucher.id)
    .map((r) => String(r.product_code || '').trim().toLowerCase());
  const pCode = String(productCode || '').trim().toLowerCase();
  if (productCodes.length && !productCodes.includes('all') && (!pCode || !productCodes.includes(pCode))) {
    throw new Error('VOUCHER_PRODUCT_MISMATCH');
  }

  const used = db.prepare('SELECT 1 FROM voucher_redemptions WHERE voucher_id = ? AND whatsapp_id = ?').get(voucher.id, uid);
  if (used) throw new Error('VOUCHER_ALREADY_USED');

  const pendingByUser = db.prepare(`
    SELECT 1 FROM voucher_reservations
    WHERE voucher_id = ? AND whatsapp_id = ? AND status = 'pending'
  `).get(voucher.id, uid);
  if (pendingByUser) throw new Error('VOUCHER_ALREADY_RESERVED');

  const dec = db.prepare(`
    UPDATE vouchers
    SET limit_remaining = limit_remaining - 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND active = 1 AND limit_remaining > 0
  `).run(voucher.id);
  if (!dec.changes) throw new Error('VOUCHER_LIMIT_EXHAUSTED');

  const expiresAt = new Date(Date.now() + Math.max(60_000, Number(ttlMs || 900_000))).toISOString();
  const info = db.prepare(`
    INSERT INTO voucher_reservations (voucher_id, whatsapp_id, trxid, expires_at, status)
    VALUES (?, ?, ?, ?, 'pending')
  `).run(voucher.id, uid, cleanTrx, expiresAt);

  return { reservationId: Number(info.lastInsertRowid), voucher };
});

function releaseVoucherReservation(trxid) {
  const cleanTrx = String(trxid || '').trim();
  if (!cleanTrx) return false;
  const tx = db.transaction(() => {
    const row = db.prepare("SELECT id, voucher_id FROM voucher_reservations WHERE trxid = ? AND status = 'pending'").get(cleanTrx);
    if (!row) return false;
    const upd = db.prepare("UPDATE voucher_reservations SET status = 'released', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending'").run(row.id);
    if (upd.changes > 0) {
      db.prepare('UPDATE vouchers SET limit_remaining = limit_remaining + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(row.voucher_id);
      return true;
    }
    return false;
  });
  return tx();
}

function readMutasiUsedLegacy() {
  return db.prepare('SELECT key FROM mutasi_used ORDER BY created_at ASC').all().map((r) => r.key);
}

const replaceMutasiUsedLegacyTx = db.transaction((items) => {
  db.prepare('DELETE FROM mutasi_used').run();
  const stmt = db.prepare('INSERT OR IGNORE INTO mutasi_used (key) VALUES (?)');
  for (const key of Array.isArray(items) ? items : []) stmt.run(String(key));
});

function consumeVoucher(kode, whatsappId, { trxid = null, strict = false } = {}) {
  cleanupExpiredVoucherReservations();
  const uid = normWaId(whatsappId);
  const cleanTrx = String(trxid || '').trim();

  // Jika sudah ada reservasi voucher untuk trxid ini (QRIS), konversi menjadi consumed.
  if (cleanTrx) {
    const resv = db.prepare(`
      SELECT vr.id, vr.voucher_id, vr.whatsapp_id
      FROM voucher_reservations vr
      JOIN vouchers v ON v.id = vr.voucher_id
      WHERE vr.trxid = ? AND vr.status = 'pending' AND v.kode = ? COLLATE NOCASE
    `).get(cleanTrx, String(kode || '').trim());
    if (resv && String(resv.whatsapp_id) === uid) {
      db.prepare("UPDATE voucher_reservations SET status = 'consumed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(resv.id);
      db.prepare('INSERT OR IGNORE INTO voucher_redemptions (voucher_id, whatsapp_id) VALUES (?, ?)').run(resv.voucher_id, uid);
      return true;
    }
  }

  const voucher = db.prepare('SELECT * FROM vouchers WHERE kode = ? COLLATE NOCASE AND active = 1').get(String(kode || '').trim());
  if (!voucher) {
    if (strict) throw new Error('VOUCHER_INVALID');
    return false;
  }
  const used = db.prepare('SELECT id FROM voucher_redemptions WHERE voucher_id = ? AND whatsapp_id = ?').get(voucher.id, uid);
  if (used) {
    if (strict) throw new Error('VOUCHER_ALREADY_USED');
    return false;
  }
  const pendingOther = db.prepare(`
    SELECT 1 FROM voucher_reservations
    WHERE voucher_id = ? AND whatsapp_id = ? AND status = 'pending'
  `).get(voucher.id, uid);
  if (pendingOther) {
    if (strict) throw new Error('VOUCHER_ALREADY_RESERVED');
    return false;
  }
  const dec = db.prepare(`
    UPDATE vouchers
    SET limit_remaining = limit_remaining - 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND active = 1 AND limit_remaining > 0
  `).run(voucher.id);
  if (!dec.changes) {
    if (strict) throw new Error('VOUCHER_LIMIT_EXHAUSTED');
    return false;
  }
  db.prepare('INSERT OR IGNORE INTO voucher_redemptions (voucher_id, whatsapp_id) VALUES (?, ?)').run(voucher.id, uid);
  return true;
}

function cleanupExpiredOrderReservations(now = new Date().toISOString()) {
  const info = db.prepare(`
    UPDATE stock_items
    SET status = 'available',
        reserved_trxid = NULL,
        reserved_until = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'order_reserved'
      AND reserved_until IS NOT NULL
      AND datetime(reserved_until) <= datetime(?)
  `).run(now);
  return Number(info.changes || 0);
}

const reserveOrderStockTx = db.transaction(({ kode, jumlah, trxid, ttlMs = 15 * 60 * 1000 }) => {
  cleanupExpiredOrderReservations();
  const quantity = validateOrderQuantity(jumlah);
  const cleanTrx = String(trxid || '').trim();
  if (!cleanTrx) throw new Error('TRXID_REQUIRED');

  const product = db.prepare('SELECT * FROM products WHERE kode = ? COLLATE NOCASE AND active = 1').get(String(kode || '').trim());
  if (!product) throw new Error('PRODUCT_NOT_FOUND');

  const already = db.prepare(`
    SELECT id FROM stock_items
    WHERE product_id = ? AND status = 'order_reserved' AND reserved_trxid = ?
  `).all(product.id, cleanTrx);
  if (already.length >= quantity) {
    return { product, reservedIds: already.map((r) => r.id) };
  }

  const rows = db.prepare(`
    SELECT id FROM stock_items
    WHERE product_id = ? AND status = 'available'
    ORDER BY id ASC
    LIMIT ?
  `).all(product.id, quantity);
  if (rows.length < quantity) throw new Error('INSUFFICIENT_STOCK');

  const expiresAt = new Date(Date.now() + Math.max(60_000, Number(ttlMs || 900_000))).toISOString();
  const mark = db.prepare(`
    UPDATE stock_items
    SET status = 'order_reserved',
        reserved_trxid = ?,
        reserved_until = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'available'
  `);
  const reservedIds = [];
  for (const row of rows) {
    const res = mark.run(cleanTrx, expiresAt, row.id);
    if (!res.changes) throw new Error('INSUFFICIENT_STOCK');
    reservedIds.push(row.id);
  }
  return { product, reservedIds, expiresAt };
});

function releaseOrderStockReservation(trxid) {
  const cleanTrx = String(trxid || '').trim();
  if (!cleanTrx) return 0;
  const info = db.prepare(`
    UPDATE stock_items
    SET status = 'available',
        reserved_trxid = NULL,
        reserved_until = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'order_reserved' AND reserved_trxid = ?
  `).run(cleanTrx);
  return Number(info.changes || 0);
}

function mapFlashSale(row) {
  if (!row) return null;
  const quotaRemaining = Math.max(0, Number(row.quota_total || 0) - Number(row.quota_sold || 0) - Number(row.quota_reserved || 0));
  return {
    ...row,
    active: !!row.active,
    sale_price: Number(row.sale_price || 0),
    quota_total: Number(row.quota_total || 0),
    quota_sold: Number(row.quota_sold || 0),
    quota_reserved: Number(row.quota_reserved || 0),
    quota_remaining: quotaRemaining,
    stock: Number(row.stock || 0),
    allocated_stock: Number(row.allocated_stock || row.stock || 0),
    reserved_stock: Number(row.reserved_stock || 0),
    sold_stock: Number(row.sold_stock || 0),
    released_stock: Number(row.released_stock || 0),
    harga: Number(row.harga || 0),
  };
}

function cleanupExpiredFlashSaleReservations(now = new Date().toISOString()) {
  const expired = db.prepare(`
    SELECT id, sale_item_id, qty
    FROM flash_sale_reservations
    WHERE status = 'pending' AND datetime(expires_at) <= datetime(?)
  `).all(now);
  if (!expired.length) return { released: 0 };
  const tx = db.transaction(() => {
    const mark = db.prepare("UPDATE flash_sale_reservations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ?");
    const releaseStock = db.prepare(`
      UPDATE flash_sale_stock_items
      SET status = 'allocated',
          reservation_id = NULL,
          reserved_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE reservation_id = ? AND status = 'reserved'
    `);
    const release = db.prepare(`
      UPDATE flash_sale_items
      SET quota_reserved = MAX(0, quota_reserved - ?), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    for (const item of expired) {
      mark.run(item.id);
      releaseStock.run(item.id);
      release.run(Number(item.qty || 1), item.sale_item_id);
    }
  });
  tx();
  return { released: expired.length };
}

function flashSaleStatus(row, now = new Date().toISOString()) {
  if (!row?.active) return 'Inactive';
  if (new Date(row.start_at).getTime() > new Date(now).getTime()) return 'Upcoming';
  if (new Date(row.end_at).getTime() < new Date(now).getTime()) return 'Ended';
  return 'Live';
}

function validateFlashSaleWindow(startAt, endAt) {
  if (!startAt || !endAt) throw new Error('FLASH_SALE_INVALID_TIME');
  if (new Date(startAt).getTime() >= new Date(endAt).getTime()) throw new Error('FLASH_SALE_INVALID_TIME');
}

function listFlashSales({ includeInactive = true } = {}) {
  cleanupExpiredFlashSaleReservations();
  const rows = db.prepare(`
    SELECT
      fs.*,
      COUNT(fsi.id) AS itemCount,
      COALESCE(SUM(fsi.quota_total), 0) AS quotaTotal,
      COALESCE(SUM(fsi.quota_sold), 0) AS quotaSold,
      COALESCE(SUM(fsi.quota_reserved), 0) AS quotaReserved
    FROM flash_sales fs
    LEFT JOIN flash_sale_items fsi ON fsi.sale_id = fs.id
    WHERE (? = 1 OR fs.active = 1)
    GROUP BY fs.id
    ORDER BY datetime(fs.start_at) DESC, fs.id DESC
  `).all(includeInactive ? 1 : 0);
  const now = new Date().toISOString();
  return rows.map((row) => ({
    ...row,
    active: !!row.active,
    status: flashSaleStatus(row, now),
    itemCount: Number(row.itemCount || 0),
    quotaTotal: Number(row.quotaTotal || 0),
    quotaSold: Number(row.quotaSold || 0),
    quotaReserved: Number(row.quotaReserved || 0),
  }));
}

function getFlashSale(id) {
  const sale = db.prepare('SELECT * FROM flash_sales WHERE id = ?').get(Number(id));
  if (!sale) return null;
  const items = db.prepare(`
    SELECT
      fsi.*,
      p.nama, p.kode, p.harga, p.category, p.active AS product_active,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS stock,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS allocated_stock,
      COUNT(CASE WHEN fss.status = 'reserved' THEN 1 END) AS reserved_stock,
      COUNT(CASE WHEN fss.status = 'sold' THEN 1 END) AS sold_stock,
      COUNT(CASE WHEN fss.status = 'released' THEN 1 END) AS released_stock
    FROM flash_sale_items fsi
    JOIN products p ON p.id = fsi.product_id
    LEFT JOIN flash_sale_stock_items fss ON fss.sale_item_id = fsi.id
    WHERE fsi.sale_id = ?
    GROUP BY fsi.id
    ORDER BY fsi.id ASC
  `).all(Number(id)).map(mapFlashSale);
  const mapped = listFlashSales({ includeInactive: true }).find((item) => normWaId(item.id) === Number(id));
  return { ...(mapped || sale), active: !!sale.active, items };
}

function createFlashSale(input, adminId = null) {
  const title = String(input.title || input.judul || '').trim().slice(0, 80);
  const startAt = normalizeDateTime(input.start_at || input.startAt);
  const endAt = normalizeDateTime(input.end_at || input.endAt);
  if (!title) throw new Error('FLASH_SALE_TITLE_REQUIRED');
  validateFlashSaleWindow(startAt, endAt);
  const info = db.prepare(`
    INSERT INTO flash_sales (title, caption, active, start_at, end_at, banner_path)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    title,
    String(input.caption || '').slice(0, 600),
    input.active === false ? 0 : 1,
    startAt,
    endAt,
    String(input.banner_path || '').slice(0, 500)
  );
  audit('create', 'flash_sale', info.lastInsertRowid, { title, startAt, endAt }, adminId);
  return getFlashSale(Number(info.lastInsertRowid));
}

function updateFlashSale(id, input, adminId = null) {
  const current = db.prepare('SELECT * FROM flash_sales WHERE id = ?').get(Number(id));
  if (!current) return null;
  const title = input.title === undefined && input.judul === undefined ? current.title : String(input.title || input.judul || '').trim().slice(0, 80);
  const startAt = input.start_at === undefined && input.startAt === undefined ? current.start_at : normalizeDateTime(input.start_at || input.startAt);
  const endAt = input.end_at === undefined && input.endAt === undefined ? current.end_at : normalizeDateTime(input.end_at || input.endAt);
  if (!title) throw new Error('FLASH_SALE_TITLE_REQUIRED');
  validateFlashSaleWindow(startAt, endAt);
  db.prepare(`
    UPDATE flash_sales
    SET title = ?, caption = ?, active = ?, start_at = ?, end_at = ?, banner_path = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    title,
    input.caption === undefined ? current.caption : String(input.caption || '').slice(0, 600),
    input.active === undefined ? current.active : (input.active ? 1 : 0),
    startAt,
    endAt,
    input.banner_path === undefined ? current.banner_path : String(input.banner_path || '').slice(0, 500),
    Number(id)
  );
  audit('update', 'flash_sale', id, input, adminId);
  return getFlashSale(Number(id));
}

function deleteFlashSale(id, adminId = null) {
  const current = getFlashSale(Number(id));
  if (!current) return false;
  const tx = db.transaction(() => {
    const releaseRows = db.prepare(`
      SELECT fss.id, fss.stock_item_id
      FROM flash_sale_stock_items fss
      JOIN flash_sale_items fsi ON fsi.id = fss.sale_item_id
      WHERE fsi.sale_id = ? AND fss.status IN ('allocated', 'reserved')
    `).all(Number(id));
    const releaseStock = db.prepare("UPDATE stock_items SET status = 'available', updated_at = CURRENT_TIMESTAMP WHERE id = ?");
    const markReleased = db.prepare(`
      UPDATE flash_sale_stock_items
      SET status = 'released', reservation_id = NULL, released_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    for (const row of releaseRows) {
      releaseStock.run(row.stock_item_id);
      markReleased.run(row.id);
    }
    db.prepare(`
      UPDATE flash_sale_reservations
      SET status = 'released', updated_at = CURRENT_TIMESTAMP
      WHERE sale_item_id IN (SELECT id FROM flash_sale_items WHERE sale_id = ?) AND status = 'pending'
    `).run(Number(id));
    db.prepare('DELETE FROM flash_sales WHERE id = ?').run(Number(id));
  });
  tx();
  audit('delete', 'flash_sale', id, { title: current.title }, adminId);
  return true;
}

function assertNoFlashSaleOverlap({ saleId, productId, ignoreItemId = null }) {
  const sale = db.prepare('SELECT * FROM flash_sales WHERE id = ?').get(Number(saleId));
  if (!sale) throw new Error('FLASH_SALE_NOT_FOUND');
  const overlap = db.prepare(`
    SELECT fsi.id
    FROM flash_sale_items fsi
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    WHERE fsi.product_id = ?
      AND fs.active = 1
      AND fs.id <> ?
      AND (? IS NULL OR fsi.id <> ?)
      AND datetime(fs.start_at) < datetime(?)
      AND datetime(fs.end_at) > datetime(?)
    LIMIT 1
  `).get(Number(productId), Number(saleId), ignoreItemId == null ? null : Number(ignoreItemId), ignoreItemId == null ? null : Number(ignoreItemId), sale.end_at, sale.start_at);
  if (overlap) throw new Error('FLASH_SALE_OVERLAP');
}

function validateFlashSaleItemPayload(saleId, input, ignoreItemId = null) {
  const product = getProductById(Number(input.product_id || input.productId), true);
  if (!product) throw new Error('PRODUCT_NOT_FOUND');
  const salePrice = Number(input.sale_price || input.salePrice || 0);
  const quotaTotal = Number(input.quota_total || input.quotaTotal || 0);
  if (!Number.isInteger(salePrice) || salePrice < 0 || salePrice >= Number(product.harga || 0)) throw new Error('FLASH_SALE_INVALID_PRICE');
  if (!Number.isInteger(quotaTotal) || quotaTotal < 0) throw new Error('FLASH_SALE_INVALID_QUOTA');
  assertNoFlashSaleOverlap({ saleId, productId: product.id, ignoreItemId });
  return { product, salePrice, quotaTotal };
}

function createFlashSaleItem(saleId, input, adminId = null) {
  const { product, salePrice, quotaTotal } = validateFlashSaleItemPayload(saleId, input);
  const info = db.prepare(`
    INSERT INTO flash_sale_items (sale_id, product_id, sale_price, quota_total)
    VALUES (?, ?, ?, ?)
  `).run(Number(saleId), product.id, salePrice, quotaTotal);
  audit('create', 'flash_sale_item', info.lastInsertRowid, { saleId, productId: product.id, salePrice, quotaTotal }, adminId);
  return getFlashSale(Number(saleId));
}

function updateFlashSaleItem(id, input, adminId = null) {
  const current = db.prepare('SELECT * FROM flash_sale_items WHERE id = ?').get(Number(id));
  if (!current) return null;
  const payload = {
    product_id: input.product_id || input.productId || current.product_id,
    sale_price: input.sale_price === undefined && input.salePrice === undefined ? current.sale_price : (input.sale_price || input.salePrice),
    quota_total: input.quota_total === undefined && input.quotaTotal === undefined ? current.quota_total : (input.quota_total || input.quotaTotal),
  };
  const { product, salePrice, quotaTotal } = validateFlashSaleItemPayload(current.sale_id, payload, current.id);
  if (quotaTotal < Number(current.quota_sold || 0)) throw new Error('FLASH_SALE_QUOTA_BELOW_SOLD');
  db.prepare(`
    UPDATE flash_sale_items
    SET product_id = ?, sale_price = ?, quota_total = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(product.id, salePrice, quotaTotal, current.id);
  audit('update', 'flash_sale_item', current.id, input, adminId);
  return getFlashSale(current.sale_id);
}

function deleteFlashSaleItem(id, adminId = null) {
  const current = db.prepare('SELECT * FROM flash_sale_items WHERE id = ?').get(Number(id));
  if (!current) return false;
  if (Number(current.quota_sold || 0) > 0) throw new Error('FLASH_SALE_ITEM_HAS_SALES');
  const tx = db.transaction(() => {
    const releaseRows = db.prepare(`
      SELECT id, stock_item_id FROM flash_sale_stock_items
      WHERE sale_item_id = ? AND status IN ('allocated', 'reserved')
    `).all(current.id);
    const releaseStock = db.prepare("UPDATE stock_items SET status = 'available', updated_at = CURRENT_TIMESTAMP WHERE id = ?");
    const markReleased = db.prepare(`
      UPDATE flash_sale_stock_items
      SET status = 'released', reservation_id = NULL, released_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    for (const row of releaseRows) {
      releaseStock.run(row.stock_item_id);
      markReleased.run(row.id);
    }
    db.prepare("UPDATE flash_sale_reservations SET status = 'released', updated_at = CURRENT_TIMESTAMP WHERE sale_item_id = ? AND status = 'pending'").run(current.id);
    db.prepare('DELETE FROM flash_sale_items WHERE id = ?').run(current.id);
  });
  tx();
  audit('delete', 'flash_sale_item', current.id, current, adminId);
  return true;
}

function listFlashSaleStock(saleItemId) {
  return db.prepare(`
    SELECT
      fss.id,
      fss.sale_item_id,
      fss.stock_item_id,
      fss.status,
      fss.reservation_id,
      fss.created_at,
      fss.updated_at,
      si.value,
      si.product_id
    FROM flash_sale_stock_items fss
    JOIN stock_items si ON si.id = fss.stock_item_id
    WHERE fss.sale_item_id = ?
    ORDER BY fss.id ASC
  `).all(Number(saleItemId));
}

const allocateFlashSaleStock = db.transaction((saleItemId, quantity, adminId = null) => {
  const item = db.prepare(`
    SELECT fsi.*, p.id AS product_id, p.nama, p.kode
    FROM flash_sale_items fsi
    JOIN products p ON p.id = fsi.product_id
    WHERE fsi.id = ?
  `).get(Number(saleItemId));
  if (!item) throw new Error('FLASH_SALE_ITEM_NOT_FOUND');
  const requestedQty = Number(quantity || 0);
  if (!Number.isInteger(requestedQty) || requestedQty <= 0) throw new Error('INVALID_QUANTITY');
  const qty = Math.min(1000, requestedQty);
  const stock = db.prepare(`
    SELECT id FROM stock_items
    WHERE product_id = ? AND status = 'available'
    ORDER BY id ASC
    LIMIT ?
  `).all(item.product_id, qty);
  if (stock.length < qty) throw new Error('INSUFFICIENT_STOCK');
  const markStock = db.prepare("UPDATE stock_items SET status = 'flash_allocated', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'available'");
  const insert = db.prepare(`
    INSERT OR IGNORE INTO flash_sale_stock_items (sale_item_id, stock_item_id, status)
    VALUES (?, ?, 'allocated')
  `);
  let allocated = 0;
  for (const row of stock) {
    const changed = markStock.run(row.id).changes;
    if (changed) {
      insert.run(item.id, row.id);
      allocated += 1;
    }
  }
  audit('allocate_flash_sale_stock', 'flash_sale_item', item.id, { allocated, requested: qty }, adminId);
  return { allocated, requested: qty, stock: listFlashSaleStock(item.id) };
});

const releaseFlashSaleStock = db.transaction((saleItemId, quantity, adminId = null) => {
  const item = db.prepare('SELECT * FROM flash_sale_items WHERE id = ?').get(Number(saleItemId));
  if (!item) throw new Error('FLASH_SALE_ITEM_NOT_FOUND');
  const requestedQty = Number(quantity || 0);
  if (!Number.isInteger(requestedQty) || requestedQty <= 0) throw new Error('INVALID_QUANTITY');
  const qty = Math.min(1000, requestedQty);
  const rows = db.prepare(`
    SELECT id, stock_item_id FROM flash_sale_stock_items
    WHERE sale_item_id = ? AND status = 'allocated'
    ORDER BY id DESC
    LIMIT ?
  `).all(item.id, qty);
  const releaseStock = db.prepare("UPDATE stock_items SET status = 'available', updated_at = CURRENT_TIMESTAMP WHERE id = ?");
  const markReleased = db.prepare(`
    UPDATE flash_sale_stock_items
    SET status = 'released', released_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  for (const row of rows) {
    releaseStock.run(row.stock_item_id);
    markReleased.run(row.id);
  }
  audit('release_flash_sale_stock', 'flash_sale_item', item.id, { released: rows.length, requested: qty }, adminId);
  return { released: rows.length, requested: qty, stock: listFlashSaleStock(item.id) };
});

function listActiveFlashSaleItems({ page = 1, limit = 10 } = {}) {
  cleanupExpiredFlashSaleReservations();
  const opts = paginationOptions({ page, limit }, 10);
  const now = new Date().toISOString();
  const sql = `
    SELECT
      fsi.*,
      fs.title, fs.caption, fs.banner_path, fs.start_at, fs.end_at,
      p.nama, p.kode, p.harga, p.category, p.deskripsi, p.snk,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS stock,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS allocated_stock,
      COUNT(CASE WHEN fss.status = 'reserved' THEN 1 END) AS reserved_stock,
      COUNT(CASE WHEN fss.status = 'sold' THEN 1 END) AS sold_stock,
      COUNT(CASE WHEN fss.status = 'released' THEN 1 END) AS released_stock
    FROM flash_sale_items fsi
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    JOIN products p ON p.id = fsi.product_id
    LEFT JOIN flash_sale_stock_items fss ON fss.sale_item_id = fsi.id
    WHERE fs.active = 1
      AND p.active = 1
      AND datetime(fs.start_at) <= datetime(?)
      AND datetime(fs.end_at) >= datetime(?)
    GROUP BY fsi.id
    HAVING (fsi.quota_total - fsi.quota_sold - fsi.quota_reserved) > 0 AND stock > 0
    ORDER BY datetime(fs.end_at) ASC, fsi.id ASC
  `;
  return paginatedResult({
    sql,
    countSql: `
      SELECT COUNT(*) AS total
      FROM flash_sale_items fsi
      JOIN flash_sales fs ON fs.id = fsi.sale_id
      JOIN products p ON p.id = fsi.product_id
      WHERE fs.active = 1
        AND p.active = 1
        AND datetime(fs.start_at) <= datetime(?)
        AND datetime(fs.end_at) >= datetime(?)
        AND (fsi.quota_total - fsi.quota_sold - fsi.quota_reserved) > 0
        AND EXISTS (
          SELECT 1 FROM flash_sale_stock_items fss
          WHERE fss.sale_item_id = fsi.id AND fss.status = 'allocated'
        )
    `,
    params: [now, now],
    ...opts,
    map: mapFlashSale,
  });
}

function getActiveFlashSaleItem(id, options = {}) {
  if (!options.skipCleanup) cleanupExpiredFlashSaleReservations();
  const now = new Date().toISOString();
  const item = mapFlashSale(db.prepare(`
    SELECT
      fsi.*,
      fs.title, fs.caption, fs.banner_path, fs.start_at, fs.end_at,
      p.nama, p.kode, p.harga, p.category, p.deskripsi, p.snk,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS stock,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS allocated_stock,
      COUNT(CASE WHEN fss.status = 'reserved' THEN 1 END) AS reserved_stock,
      COUNT(CASE WHEN fss.status = 'sold' THEN 1 END) AS sold_stock,
      COUNT(CASE WHEN fss.status = 'released' THEN 1 END) AS released_stock
    FROM flash_sale_items fsi
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    JOIN products p ON p.id = fsi.product_id
    LEFT JOIN flash_sale_stock_items fss ON fss.sale_item_id = fsi.id
    WHERE fsi.id = ?
      AND fs.active = 1
      AND p.active = 1
      AND datetime(fs.start_at) <= datetime(?)
      AND datetime(fs.end_at) >= datetime(?)
    GROUP BY fsi.id
  `).get(Number(id), now, now));
  if (!item || item.quota_remaining <= 0 || item.stock <= 0) return null;
  return item;
}

const reserveFlashSaleItem = db.transaction(({
  saleItemId,
  whatsappId,
  trxid,
  qty = 1,
  ttlMs = 10 * 60 * 1000,
  allowLegacyOverLimit = false,
}) => {
  const now = new Date().toISOString();
  const existing = db.prepare(`
    SELECT id, sale_item_id, qty, expires_at
    FROM flash_sale_reservations
    WHERE sale_item_id = ? AND trxid = ? AND status = 'pending'
  `).get(Number(saleItemId), String(trxid || ''));
  if (existing && new Date(existing.expires_at).getTime() > Date.now()) {
    const item = getActiveFlashSaleItem(Number(saleItemId), { skipCleanup: true });
    if (!item) throw new Error('FLASH_SALE_NOT_ACTIVE');
    return { reservationId: existing.id, item, qty: Number(existing.qty || 1), expiresAt: existing.expires_at };
  }
  const item = mapFlashSale(db.prepare(`
    SELECT
      fsi.*,
      fs.title, fs.caption, fs.banner_path, fs.start_at, fs.end_at,
      p.nama, p.kode, p.harga, p.category, p.deskripsi, p.snk,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS stock,
      COUNT(CASE WHEN fss.status = 'allocated' THEN 1 END) AS allocated_stock,
      COUNT(CASE WHEN fss.status = 'reserved' THEN 1 END) AS reserved_stock,
      COUNT(CASE WHEN fss.status = 'sold' THEN 1 END) AS sold_stock,
      COUNT(CASE WHEN fss.status = 'released' THEN 1 END) AS released_stock
    FROM flash_sale_items fsi
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    JOIN products p ON p.id = fsi.product_id
    LEFT JOIN flash_sale_stock_items fss ON fss.sale_item_id = fsi.id
    WHERE fsi.id = ?
      AND fs.active = 1
      AND p.active = 1
      AND datetime(fs.start_at) <= datetime(?)
      AND datetime(fs.end_at) >= datetime(?)
    GROUP BY fsi.id
  `).get(Number(saleItemId), now, now));
  if (!item) throw new Error('FLASH_SALE_NOT_ACTIVE');
  const quantity = validateOrderQuantity(qty, { allowLegacyOverLimit });
  if (item.quota_remaining < quantity) throw new Error('FLASH_SALE_SOLD_OUT');
  if (item.stock < quantity) throw new Error('INSUFFICIENT_STOCK');
  const expiresAt = new Date(Date.now() + Number(ttlMs || 600000)).toISOString();
  const stockRows = db.prepare(`
    SELECT id FROM flash_sale_stock_items
    WHERE sale_item_id = ? AND status = 'allocated'
    ORDER BY id ASC
    LIMIT ?
  `).all(Number(saleItemId), quantity);
  if (stockRows.length < quantity) throw new Error('INSUFFICIENT_STOCK');
  const info = db.prepare(`
    INSERT INTO flash_sale_reservations (sale_item_id, whatsapp_id, trxid, qty, expires_at, status)
    VALUES (?, ?, ?, ?, ?, 'pending')
  `).run(Number(saleItemId), normWaId(whatsappId), String(trxid), quantity, expiresAt);
  const markReserved = db.prepare(`
    UPDATE flash_sale_stock_items
    SET status = 'reserved',
        reservation_id = ?,
        reserved_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'allocated'
  `);
  for (const row of stockRows) markReserved.run(Number(info.lastInsertRowid), row.id);
  db.prepare(`
    UPDATE flash_sale_items
    SET quota_reserved = quota_reserved + ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(quantity, Number(saleItemId));
  return { reservationId: Number(info.lastInsertRowid), item, qty: quantity, expiresAt };
});

function releaseFlashSaleReservation(reservationIdOrTrxid) {
  const reservation = typeof reservationIdOrTrxid === 'number'
    ? db.prepare("SELECT * FROM flash_sale_reservations WHERE id = ? AND status = 'pending'").get(Number(reservationIdOrTrxid))
    : db.prepare("SELECT * FROM flash_sale_reservations WHERE trxid = ? AND status = 'pending'").get(String(reservationIdOrTrxid || ''));
  if (!reservation) return false;
  const tx = db.transaction(() => {
    db.prepare("UPDATE flash_sale_reservations SET status = 'released', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(reservation.id);
    db.prepare(`
      UPDATE flash_sale_stock_items
      SET status = 'allocated',
          reservation_id = NULL,
          reserved_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE reservation_id = ? AND status = 'reserved'
    `).run(reservation.id);
    db.prepare(`
      UPDATE flash_sale_items
      SET quota_reserved = MAX(0, quota_reserved - ?), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(Number(reservation.qty || 1), reservation.sale_item_id);
  });
  tx();
  return true;
}

const consumeFlashSaleReservationTx = db.transaction(({
  reservationId,
  whatsappId,
  payment = 'unknown',
  trxid = null,
  allowExpiredPaid = false,
}) => {
  if (trxid) {
    const claim = db.prepare(`
      INSERT OR IGNORE INTO payment_idempotency (payment_key, whatsapp_id, flow_type)
      VALUES (?, ?, 'order')
    `).run(`order:${trxid}`, normWaId(whatsappId));
    if (!claim.changes) throw new Error('ALREADY_PROCESSED');
  }
  const reservation = db.prepare(`
    SELECT r.*, fsi.sale_id, fsi.product_id, fsi.sale_price, fs.title
    FROM flash_sale_reservations r
    JOIN flash_sale_items fsi ON fsi.id = r.sale_item_id
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    WHERE r.id = ? AND r.status = 'pending'
  `).get(Number(reservationId));
  if (!reservation) throw new Error('FLASH_SALE_RESERVATION_NOT_FOUND');
  if (String(reservation.whatsapp_id) !== normWaId(whatsappId)) throw new Error('FLASH_SALE_RESERVATION_OWNER');
  if (!allowExpiredPaid && new Date(reservation.expires_at).getTime() <= Date.now()) {
    db.prepare("UPDATE flash_sale_reservations SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(reservation.id);
    db.prepare(`
      UPDATE flash_sale_stock_items
      SET status = 'allocated',
          reservation_id = NULL,
          reserved_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE reservation_id = ? AND status = 'reserved'
    `).run(reservation.id);
    db.prepare(`
      UPDATE flash_sale_items
      SET quota_reserved = MAX(0, quota_reserved - ?), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(Number(reservation.qty || 1), reservation.sale_item_id);
    throw new Error('FLASH_SALE_RESERVATION_EXPIRED');
  }

  const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(reservation.product_id);
  if (!product) throw new Error('PRODUCT_NOT_FOUND');
  const quantity = Number(reservation.qty || 1);
  const stock = db.prepare(`
    SELECT fss.id AS flash_stock_id, si.id AS id, si.value
    FROM flash_sale_stock_items fss
    JOIN stock_items si ON si.id = fss.stock_item_id
    WHERE fss.sale_item_id = ?
      AND fss.reservation_id = ?
      AND fss.status = 'reserved'
      AND si.product_id = ?
      AND si.status = 'flash_allocated'
    ORDER BY fss.id ASC
    LIMIT ?
  `).all(reservation.sale_item_id, reservation.id, product.id, quantity);
  if (stock.length < quantity) throw new Error('INSUFFICIENT_STOCK');

  const harga = Number(reservation.sale_price || 0) * quantity;
  if (!Number.isSafeInteger(harga) || harga < 0) throw new Error('INVALID_ORDER_AMOUNT');
  ensureUser(whatsappId);
  if (payment === 'saldo' && harga > 0) {
    const deducted = db.prepare(`
      UPDATE users SET saldo = saldo - ?, updated_at = CURRENT_TIMESTAMP
      WHERE whatsapp_id = ? AND saldo >= ?
    `).run(harga, normWaId(whatsappId), harga);
    if (!deducted.changes) throw new Error('INSUFFICIENT_BALANCE');
  }

  const tanggal = new Date().toISOString();
  const transactionId = addTransaction({
    id: whatsappId,
    nama: product.nama,
    kode: product.kode,
    jumlah: quantity,
    harga,
    tanggal,
    payment,
    status: 'success',
    trxid: trxid || reservation.trxid,
    flash_sale_id: reservation.sale_id,
    flash_sale_item_id: reservation.sale_item_id,
    normal_price: Number(product.harga || 0) * quantity,
  });

  const markSold = db.prepare('UPDATE stock_items SET status = ?, sold_at = ?, transaction_id = ?, reserved_trxid = NULL, reserved_until = NULL WHERE id = ?');
  const markFlashSold = db.prepare(`
    UPDATE flash_sale_stock_items
    SET status = 'sold', sold_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);
  for (const row of stock) {
    markSold.run('sold', tanggal, transactionId, row.id);
    markFlashSold.run(tanggal, row.flash_stock_id);
  }
  db.prepare('UPDATE products SET terjual = terjual + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(quantity, product.id);
  db.prepare(`
    UPDATE users
    SET jumlahtransaksi = jumlahtransaksi + 1,
        pengeluaran = pengeluaran + ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE whatsapp_id = ?
  `).run(harga, normWaId(whatsappId));
  db.prepare(`
    UPDATE flash_sale_items
    SET quota_reserved = MAX(0, quota_reserved - ?), quota_sold = quota_sold + ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(quantity, quantity, reservation.sale_item_id);
  db.prepare("UPDATE flash_sale_reservations SET status = 'consumed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(reservation.id);
  if (trxid) {
    db.prepare('UPDATE payment_idempotency SET transaction_id = ? WHERE payment_key = ?').run(transactionId, `order:${trxid}`);
  }

  return {
    product,
    stock: stock.map((s) => s.value),
    tanggal,
    transactionId,
    salePrice: Number(reservation.sale_price || 0),
    total: harga,
    reservationId: reservation.id,
    saleTitle: reservation.title,
    saldo: db.prepare('SELECT saldo FROM users WHERE whatsapp_id = ?').get(normWaId(whatsappId))?.saldo || 0,
  };
});

const consumeProductTx = db.transaction(({
  whatsappId,
  kode,
  jumlah,
  harga,
  payment = 'unknown',
  trxid = null,
  voucherCode = null,
  allowLegacyOverLimit = false,
  useReservedStock = false,
}) => {
  const quantity = validateOrderQuantity(jumlah, { allowLegacyOverLimit });
  const finalPrice = Number(harga);
  if (!Number.isSafeInteger(finalPrice) || finalPrice < 0) throw new Error('INVALID_ORDER_AMOUNT');

  if (trxid) {
    const claim = db.prepare(`
      INSERT OR IGNORE INTO payment_idempotency (payment_key, whatsapp_id, flow_type)
      VALUES (?, ?, 'order')
    `).run(`order:${trxid}`, normWaId(whatsappId));
    if (!claim.changes) throw new Error('ALREADY_PROCESSED');
  }
  const product = db.prepare('SELECT * FROM products WHERE kode = ? COLLATE NOCASE AND active = 1').get(kode);
  if (!product) throw new Error('PRODUCT_NOT_FOUND');

  // Jika order QRIS sudah punya stok yang di-reserve khusus untuk trxid ini, pakai itu terlebih dahulu.
  let stock = [];
  if (useReservedStock && trxid) {
    stock = db.prepare(`
      SELECT id, value FROM stock_items
      WHERE product_id = ? AND status = 'order_reserved' AND reserved_trxid = ?
      ORDER BY id ASC
      LIMIT ?
    `).all(product.id, String(trxid), quantity);
  }
  if (stock.length < quantity) {
    cleanupExpiredOrderReservations();
    const needed = quantity - stock.length;
    const extra = db.prepare(`
      SELECT id, value FROM stock_items
      WHERE product_id = ? AND status = 'available'
      ORDER BY id ASC
      LIMIT ?
    `).all(product.id, needed);
    stock = [...stock, ...extra];
  }
  if (stock.length < quantity) throw new Error('INSUFFICIENT_STOCK');

  ensureUser(whatsappId);
  if (payment === 'saldo' && finalPrice > 0) {
    const deducted = db.prepare(`
      UPDATE users SET saldo = saldo - ?, updated_at = CURRENT_TIMESTAMP
      WHERE whatsapp_id = ? AND saldo >= ?
    `).run(finalPrice, normWaId(whatsappId), finalPrice);
    if (!deducted.changes) throw new Error('INSUFFICIENT_BALANCE');
  }

  if (voucherCode) {
    consumeVoucher(voucherCode, whatsappId, { trxid, strict: true });
  }

  const tanggal = new Date().toISOString();
  const transactionId = addTransaction({
    id: whatsappId,
    nama: product.nama,
    kode: product.kode,
    jumlah: quantity,
    harga: finalPrice,
    tanggal,
    payment,
    status: 'success',
    trxid,
  });

  const markSold = db.prepare('UPDATE stock_items SET status = ?, sold_at = ?, transaction_id = ?, reserved_trxid = NULL, reserved_until = NULL WHERE id = ?');
  for (const item of stock) markSold.run('sold', tanggal, transactionId, item.id);
  db.prepare('UPDATE products SET terjual = terjual + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(quantity, product.id);
  db.prepare(`
    UPDATE users
    SET jumlahtransaksi = jumlahtransaksi + 1,
        pengeluaran = pengeluaran + ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE whatsapp_id = ?
  `).run(finalPrice, normWaId(whatsappId));
  if (trxid) {
    db.prepare('UPDATE payment_idempotency SET transaction_id = ? WHERE payment_key = ?').run(transactionId, `order:${trxid}`);
  }

  return {
    product,
    stock: stock.map((s) => s.value),
    tanggal,
    transactionId,
    saldo: db.prepare('SELECT saldo FROM users WHERE whatsapp_id = ?').get(normWaId(whatsappId))?.saldo || 0,
  };
});

const creditTopupTx = db.transaction(({ whatsappId, amount, trxid, providerRef = null }) => {
  const id = normWaId(whatsappId);
  if (!id) throw new Error('WHATSAPP_ID_REQUIRED');
  const nominal = Number(amount);
  if (!Number.isSafeInteger(nominal) || nominal <= 0 || nominal > 100_000_000) throw new Error('INVALID_TOPUP_AMOUNT');
  const paymentKey = `topup:${String(providerRef || trxid || '').trim()}`;
  if (paymentKey === 'topup:') throw new Error('TOPUP_REFERENCE_REQUIRED');
  const claim = db.prepare(`
    INSERT OR IGNORE INTO payment_idempotency (payment_key, whatsapp_id, flow_type)
    VALUES (?, ?, 'topup')
  `).run(paymentKey, id);
  if (!claim.changes) throw new Error('ALREADY_PROCESSED');
  ensureUser(id);
  db.prepare('UPDATE users SET saldo = saldo + ?, updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?').run(nominal, id);
  const transactionId = addTransaction({
    id,
    nama: 'Top Up Saldo',
    kode: 'TOPUP',
    jumlah: 1,
    harga: nominal,
    tanggal: new Date().toISOString(),
    payment: 'topup',
    status: 'success',
    trxid: trxid || providerRef,
  });
  db.prepare('UPDATE payment_idempotency SET transaction_id = ? WHERE payment_key = ?').run(transactionId, paymentKey);
  return {
    transactionId,
    saldo: Number(db.prepare('SELECT saldo FROM users WHERE whatsapp_id = ?').get(id)?.saldo || 0),
  };
});

function claimProviderMutation(providerRef) {
  const key = String(providerRef || '').trim();
  if (!key) throw new Error('PROVIDER_REFERENCE_REQUIRED');
  const claim = db.prepare('INSERT OR IGNORE INTO mutasi_used (key) VALUES (?)').run(key);
  if (!claim.changes) throw new Error('PROVIDER_REF_ALREADY_USED');
}

function deletePendingFlowIfTrxMatches(flowType, whatsappId, trxid) {
  const table = flowType === 'topup' ? 'pending_topups' : 'pending_orders';
  const id = normWaId(whatsappId);
  const cleanTrx = String(trxid || '').trim();
  if (!id) return 0;
  if (cleanTrx) {
    const info = db.prepare(`DELETE FROM ${table} WHERE whatsapp_id = ? AND json_extract(payload, '$.trxid') = ?`).run(id, cleanTrx);
    if (info.changes > 0) return info.changes;
  }
  return db.prepare(`DELETE FROM ${table} WHERE whatsapp_id = ?`).run(id).changes;
}

const completeQrisOrderTx = db.transaction(({
  whatsappId,
  data,
  providerRef,
  voucherCode = null,
}) => {
  claimProviderMutation(providerRef);
  const sold = data.flash_sale_reservation_id
    ? consumeFlashSaleReservationTx({
      reservationId: Number(data.flash_sale_reservation_id),
      whatsappId,
      payment: 'qris',
      trxid: data.trxid,
      allowExpiredPaid: true,
    })
    : consumeProductTx({
      whatsappId,
      kode: data.kode,
      jumlah: data.jumlah,
      harga: Number(data.payment?.orderAmount ?? data.pricing?.orderAmount ?? 0),
      payment: 'qris',
      trxid: data.trxid,
      voucherCode,
      allowLegacyOverLimit: Number(data.jumlah || 1) > 50,
      useReservedStock: true,
    });
  deletePendingFlowIfTrxMatches('order', whatsappId, data.trxid);
  db.prepare(`
    UPDATE payment_amount_reservations
    SET status = 'consumed', updated_at = CURRENT_TIMESTAMP
    WHERE flow_type = 'order' AND trxid = ? AND status = 'active'
  `).run(String(data.trxid || ''));
  return sold;
});

/**
 * Mencatat pembayaran PAID yang tidak dapat dipenuhi otomatis (late payment setelah batal/expired
 * atau anomali stok hilang) ke antrean tinjauan manual Owner TANPA auto-refund & TANPA kirim produk.
 * Mengklaim `mutasi_used` secara atomik agar mustahil diproses ulang atau disalahgunakan.
 */
const recordManualPaymentReviewTx = db.transaction(({
  flowType = 'order',
  whatsappId,
  trxid,
  providerRef,
  amount,
  reason = 'late_payment_canceled',
  data = {},
}) => {
  const id = normWaId(whatsappId);
  const cleanTrx = String(trxid || data?.trxid || '').trim();
  if (!id || !cleanTrx) throw new Error('MANUAL_REVIEW_INVALID_ARGS');
  const numericAmount = Number(amount || 0);
  if (!Number.isSafeInteger(numericAmount) || numericAmount <= 0) {
    throw new Error('INVALID_REVIEW_AMOUNT');
  }
  claimProviderMutation(providerRef);
  const paymentKey = `manual_review:${String(providerRef || cleanTrx).trim()}`;
  const claim = db.prepare(`
    INSERT OR IGNORE INTO payment_idempotency (payment_key, whatsapp_id, flow_type)
    VALUES (?, ?, 'manual_review')
  `).run(paymentKey, id);
  if (!claim.changes) throw new Error('ALREADY_PROCESSED');

  ensureUser(id);

  if (data?.trxid) {
    releaseOrderStockReservation(data.trxid);
    releaseVoucherReservation(data.trxid);
  }
  if (data?.flash_sale_reservation_id) {
    releaseFlashSaleReservation(Number(data.flash_sale_reservation_id));
  }

  deletePendingFlowIfTrxMatches(flowType, id, cleanTrx);
  db.prepare(`
    UPDATE payment_amount_reservations
    SET status = 'review', updated_at = CURRENT_TIMESTAMP
    WHERE flow_type = ? AND trxid = ? AND status = 'active'
  `).run(String(flowType), cleanTrx);

  db.prepare(`
    UPDATE closed_payment_flows
    SET status = 'late_paid_review', provider_ref = ?
    WHERE trxid = ?
  `).run(String(providerRef || ''), cleanTrx);

  const detailJson = JSON.stringify({
    kode: data?.kode || null,
    nama: data?.nama || (flowType === 'topup' ? 'Top Up Saldo' : null),
    jumlah: Number(data?.jumlah || 1),
    buyerName: data?.buyerName || null,
    closedReason: data?.closedReason || null,
  });

  const info = db.prepare(`
    INSERT OR IGNORE INTO manual_payment_reviews (
      trxid, flow_type, whatsapp_id, provider_ref, amount, reason, detail_json, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
  `).run(cleanTrx, String(flowType), id, String(providerRef || ''), numericAmount, String(reason), detailJson);

  audit('manual_payment_review', String(flowType), cleanTrx, {
    whatsappId: id,
    providerRef,
    amount: numericAmount,
    reason,
    kode: data?.kode || null,
  }, null);

  return {
    reviewId: Number(info.lastInsertRowid || 0),
    trxid: cleanTrx,
    whatsappId: id,
    amount: numericAmount,
    reason: String(reason),
    status: 'open',
  };
});

function archiveClosedPaymentFlow({ flowType = 'order', whatsappId, data = {}, reason = 'canceled', ttlHours = 24 } = {}) {
  const trxid = String(data?.trxid || '').trim();
  const id = normWaId(whatsappId);
  if (!trxid || !id) return false;
  const expectedAmount = Math.round(Number(data?.payment?.totalAmount ?? data?.total ?? data?.nominal ?? 0));
  if (!Number.isSafeInteger(expectedAmount) || expectedAmount <= 0) return false;
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + Math.max(1, Number(ttlHours || 24)) * 60 * 60 * 1000).toISOString();
  const safePayload = JSON.stringify({
    trxid,
    kode: data.kode || null,
    nama: data.nama || (flowType === 'topup' ? 'Top Up Saldo' : null),
    jumlah: Number(data.jumlah || 1),
    buyerName: data.buyerName || null,
    closedReason: String(reason || 'canceled'),
    payment: {
      totalAmount: expectedAmount,
      orderAmount: Number(data?.payment?.orderAmount ?? data?.nominal ?? expectedAmount),
    },
  });
  db.prepare(`
    INSERT OR REPLACE INTO closed_payment_flows (
      trxid, flow_type, whatsapp_id, expected_amount, payload, reason, status, closed_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'closed', ?, ?)
  `).run(trxid, String(flowType), id, expectedAmount, safePayload, String(reason || 'canceled'), nowIso, expiresIso);
  return true;
}

function cleanupExpiredClosedPaymentFlows(nowIso = new Date().toISOString()) {
  const info = db.prepare(`
    DELETE FROM closed_payment_flows
    WHERE status = 'closed' AND datetime(expires_at) <= datetime(?)
  `).run(nowIso);
  return Number(info.changes || 0);
}

function findClosedPaymentFlow(trxid) {
  cleanupExpiredClosedPaymentFlows();
  const cleanTrx = String(trxid || '').trim();
  if (!cleanTrx) return null;
  const row = db.prepare(`
    SELECT * FROM closed_payment_flows
    WHERE trxid = ? AND status = 'closed'
  `).get(cleanTrx);
  if (!row) return null;
  let data = {};
  try { data = JSON.parse(row.payload || '{}'); } catch {}
  return {
    flowType: row.flow_type,
    whatsappId: String(row.whatsapp_id),
    trxid: row.trxid,
    expectedAmount: Number(row.expected_amount || 0),
    reason: row.reason,
    closedAt: row.closed_at,
    data,
  };
}

function listManualPaymentReviews({ status = 'open', limit = 20 } = {}) {
  const rows = status === 'all'
    ? db.prepare('SELECT * FROM manual_payment_reviews ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(100, Number(limit || 20))))
    : db.prepare('SELECT * FROM manual_payment_reviews WHERE status = ? ORDER BY id DESC LIMIT ?').all(String(status || 'open'), Math.max(1, Math.min(100, Number(limit || 20))));
  return rows.map((r) => {
    let detail = {};
    try { detail = JSON.parse(r.detail_json || '{}'); } catch {}
    return {
      ...r,
      id: Number(r.id),
      amount: Number(r.amount || 0),
      detail,
    };
  });
}

function countOpenManualPaymentReviews() {
  return Number(db.prepare("SELECT COUNT(*) AS total FROM manual_payment_reviews WHERE status = 'open'").get()?.total || 0);
}

function resolveManualPaymentReview(trxid, resolvedBy = 'owner') {
  const cleanTrx = String(trxid || '').trim();
  if (!cleanTrx) return null;
  const existing = db.prepare('SELECT * FROM manual_payment_reviews WHERE trxid = ? COLLATE NOCASE').get(cleanTrx);
  if (!existing) return null;
  if (existing.status === 'resolved') return { ...existing, alreadyResolved: true };
  db.prepare(`
    UPDATE manual_payment_reviews
    SET status = 'resolved', resolved_by = ?, resolved_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(String(resolvedBy || 'owner'), existing.id);
  db.prepare(`
    UPDATE closed_payment_flows
    SET status = 'resolved'
    WHERE trxid = ?
  `).run(existing.trxid);
  audit('resolve_manual_payment_review', existing.flow_type, existing.trxid, {
    whatsappId: existing.whatsapp_id,
    amount: existing.amount,
    resolvedBy: String(resolvedBy || 'owner'),
  }, null);
  return { ...existing, status: 'resolved', alreadyResolved: false };
}

function claimWebhookEventId(eventId, { eventType = '', refId = '' } = {}) {
  const cleanId = String(eventId || '').trim();
  if (!cleanId) return true;
  const res = db.prepare(`
    INSERT OR IGNORE INTO processed_webhook_events (event_id, event_type, ref_id)
    VALUES (?, ?, ?)
  `).run(cleanId, String(eventType || ''), String(refId || ''));
  return res.changes > 0;
}

function listAllowedGroups() {
  try {
    const raw = getSettings().ALLOWED_GROUP_JIDS;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.map((j) => String(j || '').trim()).filter((j) => j.endsWith('@g.us'))));
  } catch {
    return [];
  }
}

function isGroupAllowed(groupJid) {
  const clean = String(groupJid || '').trim();
  if (!clean || !clean.endsWith('@g.us')) return false;
  return listAllowedGroups().includes(clean);
}

function allowGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  if (!clean || !clean.endsWith('@g.us')) return false;
  const list = listAllowedGroups();
  if (!list.includes(clean)) {
    list.push(clean);
    setSetting('ALLOWED_GROUP_JIDS', JSON.stringify(list));
  }
  return true;
}

function disallowGroup(groupJid) {
  const clean = String(groupJid || '').trim();
  if (!clean) return false;
  const next = listAllowedGroups().filter((j) => j !== clean);
  setSetting('ALLOWED_GROUP_JIDS', JSON.stringify(next));
  try {
    db.prepare('DELETE FROM group_members WHERE group_jid = ?').run(clean);
  } catch {}
  return true;
}

const replaceGroupMembersTx = db.transaction((groupJid, tokens) => {
  db.prepare('DELETE FROM group_members WHERE group_jid = ?').run(groupJid);
  const insert = db.prepare(`
    INSERT OR REPLACE INTO group_members (group_jid, member_token, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
  `);
  for (const tok of tokens) {
    insert.run(groupJid, tok);
  }
});

function replaceGroupMembers(groupJid, tokens = []) {
  const cleanGroup = String(groupJid || '').trim();
  if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return 0;
  const cleanTokens = Array.from(new Set(
    Array.from(tokens || []).map((t) => String(t || '').trim()).filter(Boolean)
  ));
  replaceGroupMembersTx(cleanGroup, cleanTokens);
  return cleanTokens.length;
}

function addGroupMemberTokens(groupJid, tokens = []) {
  const cleanGroup = String(groupJid || '').trim();
  if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return 0;
  const cleanTokens = Array.from(new Set(
    Array.from(tokens || []).map((t) => String(t || '').trim()).filter(Boolean)
  ));
  if (!cleanTokens.length) return 0;
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO group_members (group_jid, member_token, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
  `);
  for (const tok of cleanTokens) {
    stmt.run(cleanGroup, tok);
  }
  return cleanTokens.length;
}

function removeGroupMemberTokens(groupJid, tokens = []) {
  const cleanGroup = String(groupJid || '').trim();
  if (!cleanGroup || !cleanGroup.endsWith('@g.us')) return 0;
  const cleanTokens = Array.from(new Set(
    Array.from(tokens || []).map((t) => String(t || '').trim()).filter(Boolean)
  ));
  if (!cleanTokens.length) return 0;
  const stmt = db.prepare('DELETE FROM group_members WHERE group_jid = ? AND member_token = ?');
  let removed = 0;
  for (const tok of cleanTokens) {
    removed += Number(stmt.run(cleanGroup, tok).changes || 0);
  }
  return removed;
}

function isPersistedGroupMember(groupJids, tokens = []) {
  const groups = (Array.isArray(groupJids) ? groupJids : [groupJids])
    .map((g) => String(g || '').trim())
    .filter((g) => g.endsWith('@g.us'));
  const cleanTokens = Array.from(new Set(
    Array.from(tokens || []).map((t) => String(t || '').trim()).filter(Boolean)
  ));
  if (!groups.length || !cleanTokens.length) return false;
  const gPlaceholders = groups.map(() => '?').join(',');
  const tPlaceholders = cleanTokens.map(() => '?').join(',');
  const row = db.prepare(
    `SELECT 1 FROM group_members WHERE group_jid IN (${gPlaceholders}) AND member_token IN (${tPlaceholders}) LIMIT 1`
  ).get(...groups, ...cleanTokens);
  return Boolean(row);
}

function countPersistedGroupMembers(groupJid) {
  const cleanGroup = String(groupJid || '').trim();
  if (!cleanGroup) return 0;
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM group_members WHERE group_jid = ?').get(cleanGroup);
  return Number(row?.cnt || 0);
}

/**
 * Legacy helper (tidak dipanggil otomatis oleh engine pasca kebijakan zero auto-refund).
 */
const refundQrisToSaldoTx = db.transaction(({
  whatsappId,
  data,
  providerRef,
  amount,
  reason = 'STOCK_UNAVAILABLE_AFTER_PAID',
}) => {
  const id = normWaId(whatsappId);
  if (!id) throw new Error('WHATSAPP_ID_REQUIRED');
  const refundAmount = Number(amount);
  if (!Number.isSafeInteger(refundAmount) || refundAmount <= 0) throw new Error('INVALID_REFUND_AMOUNT');
  claimProviderMutation(providerRef);
  const paymentKey = `refund:${String(providerRef || data?.trxid || '').trim()}`;
  const claim = db.prepare(`
    INSERT OR IGNORE INTO payment_idempotency (payment_key, whatsapp_id, flow_type)
    VALUES (?, ?, 'refund')
  `).run(paymentKey, id);
  if (!claim.changes) throw new Error('ALREADY_PROCESSED');

  ensureUser(id);
  db.prepare('UPDATE users SET saldo = saldo + ?, updated_at = CURRENT_TIMESTAMP WHERE whatsapp_id = ?').run(refundAmount, id);

  if (data?.trxid) {
    releaseOrderStockReservation(data.trxid);
    releaseVoucherReservation(data.trxid);
  }
  if (data?.flash_sale_reservation_id) {
    releaseFlashSaleReservation(Number(data.flash_sale_reservation_id));
  }

  const transactionId = addTransaction({
    id,
    nama: `Refund QRIS (${data?.nama || data?.kode || 'Pesanan'})`,
    kode: 'REFUND',
    jumlah: 1,
    harga: refundAmount,
    tanggal: new Date().toISOString(),
    payment: 'refund_qris',
    status: 'refunded',
    trxid: data?.trxid || providerRef,
  });
  db.prepare('UPDATE payment_idempotency SET transaction_id = ? WHERE payment_key = ?').run(transactionId, paymentKey);
  deletePendingFlowIfTrxMatches('order', id, data?.trxid);
  if (data?.trxid) {
    db.prepare(`
      UPDATE payment_amount_reservations
      SET status = 'consumed', updated_at = CURRENT_TIMESTAMP
      WHERE flow_type = 'order' AND trxid = ? AND status IN ('active', 'review')
    `).run(String(data.trxid));
  }
  audit('auto_refund_qris', 'order', data?.trxid || providerRef, {
    whatsappId: id,
    refundAmount,
    reason,
    kode: data?.kode || null,
  }, null);

  return {
    transactionId,
    refundAmount,
    saldo: Number(db.prepare('SELECT saldo FROM users WHERE whatsapp_id = ?').get(id)?.saldo || 0),
  };
});

const completeQrisTopupTx = db.transaction(({ whatsappId, data, providerRef }) => {
  claimProviderMutation(providerRef);
  const credited = creditTopupTx({
    whatsappId,
    amount: Number(data.nominal || 0),
    trxid: data.trxid,
    providerRef,
  });
  deletePendingFlowIfTrxMatches('topup', whatsappId, data.trxid);
  db.prepare(`
    UPDATE payment_amount_reservations
    SET status = 'consumed', updated_at = CURRENT_TIMESTAMP
    WHERE flow_type = 'topup' AND trxid = ? AND status = 'active'
  `).run(String(data.trxid || ''));
  return credited;
});

function getDashboardStats() {
  cleanupExpiredFlashSaleReservations();
  const productCount = db.prepare('SELECT COUNT(*) AS total FROM products').get().total;
  const activeProductCount = db.prepare('SELECT COUNT(*) AS total FROM products WHERE active = 1').get().total;
  const categoryCount = db.prepare("SELECT COUNT(*) AS total FROM categories WHERE active = 1 AND name <> 'Lainnya' COLLATE NOCASE").get().total;
  const stockCount = db.prepare("SELECT COUNT(*) AS total FROM stock_items WHERE status = 'available'").get().total;
  const soldStockCount = db.prepare("SELECT COUNT(*) AS total FROM stock_items WHERE status = 'sold'").get().total;
  const userAgg = db.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END), 0) AS verifiedTotal,
      COALESCE(SUM(saldo), 0) AS totalSaldo
    FROM users
  `).get();
  const userCount = Number(userAgg?.total || 0);
  const verifiedUserCount = Number(userAgg?.verifiedTotal || 0);
  const totalUserSaldo = Number(userAgg?.totalSaldo || 0);
  const openManualReviewsCount = countOpenManualPaymentReviews();
  const trx = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(harga), 0) AS omzet FROM transactions').get();
  const todayTrx = db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(harga), 0) AS omzet
    FROM transactions
    WHERE date(tanggal) = date('now')
  `).get();
  const monthTrx = db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(harga), 0) AS omzet
    FROM transactions
    WHERE strftime('%Y-%m', tanggal) = strftime('%Y-%m', 'now')
  `).get();
  const pendingOrdersCount = db.prepare('SELECT COUNT(*) AS total FROM pending_orders').get().total;
  const pendingTopupsCount = db.prepare('SELECT COUNT(*) AS total FROM pending_topups').get().total;
  const flashSaleLiveCount = db.prepare(`
    SELECT COUNT(*) AS total FROM flash_sales
    WHERE active = 1 AND datetime(start_at) <= datetime('now') AND datetime(end_at) >= datetime('now')
  `).get().total;
  const flashSaleRevenue = db.prepare('SELECT COALESCE(SUM(harga), 0) AS total FROM transactions WHERE flash_sale_id IS NOT NULL').get().total;
  const flashSaleTopProducts = db.prepare(`
    SELECT nama, SUM(jumlah) AS qty, COALESCE(SUM(harga), 0) AS omzet
    FROM transactions
    WHERE flash_sale_id IS NOT NULL
    GROUP BY kode, nama
    ORDER BY qty DESC, omzet DESC
    LIMIT 6
  `).all();
  const alertsMap = listStockAlertsMap();
  const lowStock = listProducts({ includeInactive: false, limit: 200, page: 1 }).items
    .filter((p) => Number(p.stok || 0) <= 3)
    .map((p) => ({ ...p, waitlistCount: Number(alertsMap[p.id] || 0) }))
    .sort((a, b) => Number(a.stok || 0) - Number(b.stok || 0) || b.waitlistCount - a.waitlistCount)
    .slice(0, 15);
  const recentTransactions = db.prepare(`
    SELECT t.id, t.trxid, t.whatsapp_id, t.nama, t.kode, t.jumlah, t.harga, t.tanggal, t.payment, t.status, u.username, u.first_name
    FROM transactions t
    LEFT JOIN users u ON u.whatsapp_id = t.whatsapp_id
    ORDER BY datetime(t.tanggal) DESC, t.id DESC
    LIMIT 6
  `).all();
  const monthlyRevenue = db.prepare(`
    SELECT strftime('%Y-%m', tanggal) AS month, COUNT(*) AS count, COALESCE(SUM(harga), 0) AS omzet
    FROM transactions
    WHERE datetime(tanggal) >= datetime('now', '-5 months')
    GROUP BY month
    ORDER BY month ASC
  `).all();
  const paymentBreakdown = db.prepare(`
    SELECT payment, COUNT(*) AS count, COALESCE(SUM(harga), 0) AS omzet
    FROM transactions
    GROUP BY payment
    ORDER BY omzet DESC, count DESC
    LIMIT 6
  `).all();
  const categoryStock = db.prepare(`
    SELECT p.category, COUNT(DISTINCT p.id) AS productCount, COALESCE(SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END), 0) AS stockCount
    FROM products p
    LEFT JOIN stock_items s ON s.product_id = p.id
    WHERE p.active = 1 AND p.category <> 'Lainnya' COLLATE NOCASE
    GROUP BY p.category
    ORDER BY stockCount DESC, p.category COLLATE NOCASE ASC
    LIMIT 8
  `).all();
  return {
    productCount,
    activeProductCount,
    categoryCount,
    stockCount,
    soldStockCount,
    userCount,
    verifiedUserCount,
    totalUserSaldo,
    openManualReviewsCount,
    transactionCount: trx.total,
    omzet: trx.omzet,
    todayTransactions: Number(todayTrx?.total || 0),
    todayOmzet: Number(todayTrx?.omzet || 0),
    monthTransactions: Number(monthTrx?.total || 0),
    monthOmzet: Number(monthTrx?.omzet || 0),
    pendingOrdersCount: Number(pendingOrdersCount || 0),
    pendingTopupsCount: Number(pendingTopupsCount || 0),
    flashSaleLiveCount,
    flashSaleRevenue,
    flashSaleTopProducts,
    lowStock,
    recentTransactions,
    monthlyRevenue,
    paymentBreakdown,
    categoryStock,
  };
}

function safeTableCount(table, where = '') {
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) return 0;
    return Number(db.prepare(`SELECT COUNT(*) AS total FROM ${table} ${where}`).get()?.total || 0);
  } catch {
    return 0;
  }
}

function parsePendingRow(row) {
  let payload = {};
  try {
    payload = JSON.parse(row.payload || '{}');
  } catch {}
  return {
    whatsapp_id: row.whatsapp_id,
    trxid: payload.trxid || payload.ref_id || '-',
    nama: payload.nama || (payload.nominal ? `Top Up Saldo` : '-'),
    jumlah: Number(payload.jumlah || 1),
    total: Number(payload.total || payload.total_amount || payload.nominal || payload.harga || 0),
    status: payload.status || 'pending',
    expires_at: payload.expires_at || (payload.deadline ? new Date(Number(payload.deadline)).toISOString() : null),
    updated_at: row.updated_at || null,
  };
}

function getDatabaseOverview() {
  let fileBytes = 0;
  let walBytes = 0;
  try { fileBytes = fs.statSync(DB_PATH).size; } catch {}
  try { walBytes = fs.statSync(`${DB_PATH}-wal`).size; } catch {}

  const tables = [
    { key: 'products', label: 'Produk', count: safeTableCount('products') },
    { key: 'categories', label: 'Kategori', count: safeTableCount('categories', "WHERE name <> 'Lainnya' COLLATE NOCASE") },
    { key: 'stock_available', label: 'Stok Tersedia', count: safeTableCount('stock_items', "WHERE status = 'available'") },
    { key: 'stock_sold', label: 'Stok Terjual', count: safeTableCount('stock_items', "WHERE status = 'sold'") },
    { key: 'users', label: 'User Terdaftar', count: safeTableCount('users') },
    { key: 'transactions', label: 'Transaksi', count: safeTableCount('transactions') },
    { key: 'vouchers', label: 'Voucher', count: safeTableCount('vouchers') },
    { key: 'flash_sales', label: 'Flash Sale', count: safeTableCount('flash_sales') },
    { key: 'stock_alerts', label: 'Waitlist Restock', count: safeTableCount('stock_alerts') },
    { key: 'order_ratings', label: 'Rating Pembeli', count: safeTableCount('order_ratings') },
    { key: 'pending_orders', label: 'Order Pending', count: safeTableCount('pending_orders') },
    { key: 'pending_topups', label: 'Top Up Pending', count: safeTableCount('pending_topups') },
    { key: 'audit_logs', label: 'Log Aktivitas Admin', count: safeTableCount('audit_logs') },
  ];

  const pendingOrders = db.prepare('SELECT whatsapp_id, payload, updated_at FROM pending_orders ORDER BY updated_at DESC LIMIT 25')
    .all()
    .map(parsePendingRow);
  const pendingTopups = db.prepare('SELECT whatsapp_id, payload, updated_at FROM pending_topups ORDER BY updated_at DESC LIMIT 25')
    .all()
    .map(parsePendingRow);
  const auditLogs = db.prepare(`
    SELECT l.id, l.action, l.entity, l.entity_id, l.details, l.created_at, a.username AS admin_username
    FROM audit_logs l
    LEFT JOIN admins a ON a.id = l.admin_id
    ORDER BY l.id DESC
    LIMIT 30
  `).all();

  return {
    dbPath: path.basename(DB_PATH),
    fileBytes,
    walBytes,
    totalBytes: fileBytes + walBytes,
    tables,
    pendingOrders,
    pendingTopups,
    auditLogs,
  };
}

function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).run(key, String(value ?? ''));
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings ORDER BY key ASC').all();
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function ensureDefaultAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS total FROM admins').get().total;
  const username = process.env.ADMIN_USERNAME || 'admin';
  const envPassword = process.env.ADMIN_PASSWORD;

  if (envPassword) {
    const existing = db.prepare('SELECT * FROM admins WHERE username = ? COLLATE NOCASE').get(username);
    if (existing) {
      if (!bcrypt.compareSync(envPassword, existing.password_hash) || !existing.active) {
        db.prepare('UPDATE admins SET password_hash = ?, active = 1 WHERE id = ?')
          .run(bcrypt.hashSync(envPassword, 10), existing.id);
        console.log(`Admin dashboard login synced from .env for username "${username}".`);
      }
      return;
    }

    db.prepare('INSERT INTO admins (username, password_hash, role) VALUES (?, ?, ?)')
      .run(username, bcrypt.hashSync(envPassword, 10), 'owner');
    console.log(`Admin dashboard login created from .env for username "${username}".`);
    return;
  }

  if (count > 0) return;
  const password = crypto.randomBytes(9).toString('base64url');
  const hash = bcrypt.hashSync(password, 10);
  db.prepare('INSERT INTO admins (username, password_hash, role) VALUES (?, ?, ?)').run(username, hash, 'owner');
  console.warn(`Admin dashboard default login created: ${username} / ${password}`);
  console.warn('Set ADMIN_USERNAME and ADMIN_PASSWORD in .env for production.');
}

const DUMMY_PASSWORD_HASH = bcrypt.hashSync('kabeyya-dummy-timing-guard', 10);

function verifyAdmin(username, password) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const admin = cleanUser
    ? db.prepare('SELECT * FROM admins WHERE username = ? COLLATE NOCASE AND active = 1').get(cleanUser)
    : null;
  const hashToCheck = admin ? admin.password_hash : DUMMY_PASSWORD_HASH;
  const matched = bcrypt.compareSync(cleanPass, hashToCheck);
  if (!admin || !matched) return null;
  return { id: admin.id, username: admin.username, role: admin.role };
}

function updateAdminPassword(adminId, currentPassword, newPassword) {
  const admin = db.prepare('SELECT * FROM admins WHERE id = ? AND active = 1').get(Number(adminId));
  if (!admin) throw new Error('ADMIN_NOT_FOUND');
  if (!bcrypt.compareSync(String(currentPassword || ''), admin.password_hash)) {
    throw new Error('INVALID_CURRENT_PASSWORD');
  }
  const next = String(newPassword || '');
  if (next.length < 8 || next.length > 128) {
    throw new Error('WEAK_PASSWORD');
  }
  db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), admin.id);
  audit('change_password', 'admin', admin.id, { username: admin.username }, admin.id);
  return true;
}

function getAdminById(id) {
  const admin = db.prepare('SELECT id, username, role, active, created_at FROM admins WHERE id = ?').get(id);
  return admin && admin.active ? admin : null;
}

function backupTarget(targetDir) {
  ensureDir(targetDir);
  try { fs.chmodSync(targetDir, 0o700); } catch {}
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(targetDir, `app-${stamp}.sqlite`);
}

function writeBackupChecksum(target) {
  const checksum = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
  try { fs.chmodSync(target, 0o600); } catch {}
  fs.writeFileSync(`${target}.sha256`, `${checksum}  ${path.basename(target)}\n`, { encoding: 'utf8', mode: 0o600 });
}

function backupDatabaseSync(targetDir = path.join(DATA_DIR, 'Backups')) {
  const target = backupTarget(targetDir);
  db.prepare('VACUUM INTO ?').run(target);
  writeBackupChecksum(target);
  return target;
}

async function backupDatabase(targetDir = path.join(DATA_DIR, 'Backups')) {
  const target = backupTarget(targetDir);
  await db.backup(target);
  writeBackupChecksum(target);
  return target;
}

function purgeOldData({ months = 4 } = {}, adminId = null) {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - Number(months || 4));
  const cutoffIso = cutoff.toISOString();
  const deleted = {};
  deleted.transactions = db.prepare('DELETE FROM transactions WHERE datetime(tanggal) < datetime(?)').run(cutoffIso).changes;
  deleted.soldStock = db.prepare("DELETE FROM stock_items WHERE status = 'sold' AND sold_at IS NOT NULL AND datetime(sold_at) < datetime(?)").run(cutoffIso).changes;
  deleted.voucherRedemptions = db.prepare('DELETE FROM voucher_redemptions WHERE datetime(created_at) < datetime(?)').run(cutoffIso).changes;
  deleted.mutasiUsed = db.prepare('DELETE FROM mutasi_used WHERE datetime(created_at) < datetime(?)').run(cutoffIso).changes;
  deleted.pendingOrders = db.prepare('DELETE FROM pending_orders WHERE datetime(updated_at) < datetime(?)').run(cutoffIso).changes;
  deleted.pendingTopups = db.prepare('DELETE FROM pending_topups WHERE datetime(updated_at) < datetime(?)').run(cutoffIso).changes;
  deleted.paymentAmountReservations = db.prepare(
    "DELETE FROM payment_amount_reservations WHERE status <> 'active' AND datetime(updated_at) < datetime(?)"
  ).run(cutoffIso).changes;
  deleted.adminSessions = db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(Date.now()).changes;
  deleted.flashSaleReservations = db.prepare("DELETE FROM flash_sale_reservations WHERE status <> 'pending' AND datetime(updated_at) < datetime(?)").run(cutoffIso).changes;
  deleted.flashSaleReleasedStock = db.prepare("DELETE FROM flash_sale_stock_items WHERE status = 'released' AND datetime(updated_at) < datetime(?)").run(cutoffIso).changes;
  deleted.closedPaymentFlows = cleanupExpiredClosedPaymentFlows();
  const webhookCutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  deleted.processedWebhookEvents = db.prepare('DELETE FROM processed_webhook_events WHERE datetime(created_at) < datetime(?)').run(webhookCutoffIso).changes;
  const verifCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  deleted.userVerifications = db.prepare('DELETE FROM user_verifications WHERE expires_at < ? AND locked_until < ?').run(verifCutoffMs, Date.now()).changes;
  deleted.auditLogs = db.prepare(`
    DELETE FROM audit_logs
    WHERE datetime(created_at) < datetime(?)
      AND action IN ('bulk_add_stock', 'bulk_delete_stock', 'add_stock', 'delete_stock', 'update_stock')
  `).run(cutoffIso).changes;
  if (Object.values(deleted).some((count) => Number(count || 0) > 0)) {
    audit('retention_cleanup', 'system', 'retention', { cutoff: cutoffIso, deleted }, adminId);
  }
  return { cutoff: cutoffIso, deleted };
}

function migrateLegacyJsonOnce() {
  if (process.env.SKIP_LEGACY_JSON_MIGRATION === '1') return;
  const done = db.prepare("SELECT value FROM settings WHERE key = 'legacy_json_migrated'").get();
  if (done) return;

  writeProductsLegacyTx(readJsonFile(path.join(DATA_DIR, 'Produk.json'), []));
  replaceUsersLegacyTx(readJsonFile(path.join(DATA_DIR, 'User.json'), []));
  replaceTransactionsLegacyTx(readJsonFile(path.join(DATA_DIR, 'Trx.json'), []));
  replaceVouchersLegacyTx(readJsonFile(path.join(DATA_DIR, 'Voucher.json'), []));
  replaceMutasiUsedLegacyTx(readJsonFile(path.join(DATA_DIR, 'MutasiUsed.json'), []));
  setSetting('legacy_json_migrated', new Date().toISOString());
}

function basename(file) {
  return path.basename(String(file || ''));
}

function readLegacy(file) {
  switch (basename(file)) {
    case 'Produk.json':
      return listProductsLegacy({ includeInactive: false });
    case 'User.json':
      return listUsersLegacy();
    case 'Trx.json':
      return listTransactionsLegacy();
    case 'Voucher.json':
      return listVouchersLegacy();
    case 'MutasiUsed.json':
      return readMutasiUsedLegacy();
    default:
      return null;
  }
}

function writeLegacy(file, data) {
  switch (basename(file)) {
    case 'Produk.json':
      writeProductsLegacyTx(data);
      return true;
    case 'User.json':
      replaceUsersLegacyTx(data);
      return true;
    case 'Trx.json':
      replaceTransactionsLegacyTx(data);
      return true;
    case 'Voucher.json':
      replaceVouchersLegacyTx(data);
      return true;
    case 'MutasiUsed.json':
      replaceMutasiUsedLegacyTx(data);
      return true;
    default:
      return false;
  }
}

migrateSchema();

function migrateUserDeliveryColumns() {
  const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((row) => row.name));
  if (!columns.has('bot_status')) db.exec("ALTER TABLE users ADD COLUMN bot_status TEXT NOT NULL DEFAULT 'active'");
  if (!columns.has('last_delivery_error')) db.exec('ALTER TABLE users ADD COLUMN last_delivery_error TEXT');
  if (!columns.has('last_seen_at')) db.exec('ALTER TABLE users ADD COLUMN last_seen_at TEXT');
  if (!columns.has('jid')) db.exec('ALTER TABLE users ADD COLUMN jid TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_bot_status ON users(bot_status, whatsapp_id)');
}

migrateUserDeliveryColumns();

const pendingFlows = createPendingFlowRepository({ db, dataDir: DATA_DIR });



function getPendingFlow(type, whatsappId) {
  return pendingFlows.get(type, whatsappId);
}

function setPendingFlow(type, whatsappId, payload) {
  return pendingFlows.set(type, whatsappId, payload);
}

function deletePendingFlow(type, whatsappId) {
  return pendingFlows.remove(type, whatsappId);
}

function hasPendingFlow(type, whatsappId) {
  return pendingFlows.exists(type, whatsappId);
}

const allocatePaymentAmountTx = db.transaction(({
  flowType,
  whatsappId,
  trxid,
  baseAmount,
  expiresAt,
  maxFee = 299,
}) => {
  const type = String(flowType || '').toLowerCase();
  const transactionId = String(trxid || '').trim();
  const base = Number(baseAmount);
  const expiry = Number(expiresAt);
  const feeLimit = Math.min(299, Math.max(1, Number(maxFee || 299)));
  if (!['order', 'topup'].includes(type)) throw new Error('INVALID_PAYMENT_FLOW');
  if (!transactionId) throw new Error('PAYMENT_TRXID_REQUIRED');
  if (!Number.isSafeInteger(base) || base <= 0) throw new Error('INVALID_PAYMENT_BASE_AMOUNT');
  if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error('INVALID_PAYMENT_EXPIRY');

  db.prepare(`
    UPDATE payment_amount_reservations
    SET status = 'released', updated_at = CURRENT_TIMESTAMP
    WHERE status = 'active' AND expires_at < ?
  `).run(Date.now() - 60_000);

  const existing = db.prepare(`
    SELECT * FROM payment_amount_reservations
    WHERE flow_type = ? AND trxid = ?
  `).get(type, transactionId);
  if (existing) {
    if (existing.status !== 'active') throw new Error('PAYMENT_AMOUNT_ALREADY_RELEASED');
    return existing;
  }

  const seed = crypto.createHash('sha256').update(`${type}:${transactionId}`).digest().readUInt32BE(0);
  const start = seed % feeLimit;
  const insert = db.prepare(`
    INSERT INTO payment_amount_reservations
      (flow_type, whatsapp_id, trxid, base_amount, fee, total_amount, status, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
  `);
  for (let offset = 0; offset < feeLimit; offset += 1) {
    const fee = ((start + offset) % feeLimit) + 1;
    try {
      const info = insert.run(type, normWaId(whatsappId), transactionId, base, fee, base + fee, expiry);
      return db.prepare('SELECT * FROM payment_amount_reservations WHERE id = ?').get(info.lastInsertRowid);
    } catch (error) {
      if (!/UNIQUE constraint failed.*total_amount/i.test(String(error.message || error))) throw error;
    }
  }
  throw new Error('PAYMENT_AMOUNT_CAPACITY');
});

function allocatePaymentAmount(input) {
  return allocatePaymentAmountTx(input);
}

function releasePaymentAmount({ flowType, trxid, status = 'released' }) {
  const nextStatus = status === 'consumed' ? 'consumed' : 'released';
  return db.prepare(`
    UPDATE payment_amount_reservations
    SET status = ?, updated_at = CURRENT_TIMESTAMP
    WHERE flow_type = ? AND trxid = ? AND status IN ('active', 'review')
  `).run(nextStatus, String(flowType || ''), String(trxid || '')).changes > 0;
}

function getPaymentAmountReservation(flowType, trxid) {
  return db.prepare(`
    SELECT * FROM payment_amount_reservations
    WHERE flow_type = ? AND trxid = ?
  `).get(String(flowType || ''), String(trxid || '')) || null;
}

function migratePendingPaymentReservations() {
  const rows = [
    ...db.prepare("SELECT 'order' AS flow_type, whatsapp_id, payload FROM pending_orders").all(),
    ...db.prepare("SELECT 'topup' AS flow_type, whatsapp_id, payload FROM pending_topups").all(),
  ];
  const insert = db.prepare(`
    INSERT OR IGNORE INTO payment_amount_reservations
      (flow_type, whatsapp_id, trxid, base_amount, fee, total_amount, status, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    let data;
    try { data = JSON.parse(row.payload); } catch { continue; }
    const payment = data?.payment;
    if (payment?.status !== 'waiting' || !data?.trxid) continue;
    const total = Number(payment.totalAmount || data.total || 0);
    const fee = Number(payment.fee ?? data.fee ?? 0);
    const base = Number(payment.orderAmount ?? data.nominal ?? (total - fee));
    const expiry = Number(payment.deadline || 0);
    if (!Number.isSafeInteger(total) || total <= 0 || !Number.isFinite(expiry)) continue;
    const activeCollision = db.prepare(`
      SELECT 1 FROM payment_amount_reservations
      WHERE total_amount = ? AND status = 'active'
    `).get(total);
    insert.run(
      row.flow_type,
      String(row.whatsapp_id),
      String(data.trxid),
      Math.max(0, base),
      Math.max(0, fee),
      total,
      activeCollision ? 'review' : 'active',
      expiry
    );
  }
}

function migrateBulkTiers() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_bulk_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      min_qty INTEGER NOT NULL,
      price_per_unit INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(product_id, min_qty)
    );
    CREATE INDEX IF NOT EXISTS idx_bulk_tiers_product ON product_bulk_tiers(product_id, min_qty);
  `);
}

// ── Bot-safe product operations (no destructive re-import) ──

function upsertProductFromBot({ nama, kode, harga, deskripsi = '', snk = '', category = '' }) {
  const normalizedKode = normalizeCode(kode);
  if (!normalizedKode) return null;
  const normalizedCategory = normalizeCategory(category || guessCategory(nama));
  ensureCategory(normalizedCategory);
  const existing = db.prepare('SELECT id FROM products WHERE kode = ? COLLATE NOCASE').get(normalizedKode);
  if (existing) {
    db.prepare(`
      UPDATE products SET nama = ?, category = ?, harga = ?, deskripsi = ?, snk = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(String(nama || '').trim(), normalizedCategory, Number(harga || 0), String(deskripsi), String(snk), existing.id);
    audit('bot_update', 'product', existing.id, { nama, kode: normalizedKode, harga }, null);
    return getProductById(existing.id, true);
  }
  const info = db.prepare(`
    INSERT INTO products (nama, kode, category, harga, deskripsi, snk, active) VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(String(nama || '').trim(), normalizedKode, normalizedCategory, Number(harga || 0), String(deskripsi), String(snk));
  audit('bot_create', 'product', info.lastInsertRowid, { nama, kode: normalizedKode, harga }, null);
  return getProductById(Number(info.lastInsertRowid), true);
}

function addStockFromBot(kode, lines) {
  const product = getProductByCode(kode, true);
  if (!product) return { added: 0, skipped: 0, error: 'PRODUCT_NOT_FOUND' };
  const parsed = parseStockLines(lines);
  const existing = new Set(
    db.prepare('SELECT value FROM stock_items WHERE product_id = ? AND status = ?').all(product.id, 'available').map((r) => r.value)
  );
  const insert = db.prepare('INSERT INTO stock_items (product_id, value, status) VALUES (?, ?, ?)');
  let added = 0;
  for (const line of parsed.valid) {
    if (existing.has(line)) continue;
    insert.run(product.id, line, 'available');
    existing.add(line);
    added += 1;
  }
  audit('bot_add_stock', 'product', product.id, { added, skipped: parsed.valid.length - added }, null);
  return { added, skipped: parsed.valid.length - added, empty: parsed.empty, duplicate: parsed.duplicate, product };
}

function replaceStockFromBot(kode, lines) {
  const product = getProductByCode(kode, true);
  if (!product) return { replaced: 0, error: 'PRODUCT_NOT_FOUND' };
  const parsed = parseStockLines(lines);
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM stock_items WHERE product_id = ? AND status = 'available'").run(product.id);
    const insert = db.prepare('INSERT INTO stock_items (product_id, value, status) VALUES (?, ?, ?)');
    for (const line of parsed.valid) insert.run(product.id, line, 'available');
  });
  tx();
  audit('bot_replace_stock', 'product', product.id, { replaced: parsed.valid.length }, null);
  return { replaced: parsed.valid.length, product };
}

function updateProductFieldFromBot(kode, field, value) {
  const allowed = ['nama', 'kode', 'harga', 'deskripsi', 'snk', 'category'];
  if (!allowed.includes(field)) return null;
  const product = getProductByCode(kode, true);
  if (!product) return null;
  let sanitized = value;
  if (field === 'harga') sanitized = Math.max(0, Number(value || 0));
  if (field === 'kode') sanitized = normalizeCode(value);
  if (field === 'category') { sanitized = normalizeCategory(value); ensureCategory(sanitized); }
  if (field === 'nama') sanitized = String(value || '').trim().slice(0, 120);
  if (field === 'deskripsi' || field === 'snk') sanitized = String(value || '').slice(0, 2000);
  db.prepare(`UPDATE products SET ${field} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(sanitized, product.id);
  audit('bot_edit', 'product', product.id, { field, value: sanitized }, null);
  return getProductById(product.id, true);
}

function deleteProductFromBot(kode) {
  const product = getProductByCode(kode, true);
  if (!product) return false;
  db.prepare('DELETE FROM products WHERE id = ?').run(product.id);
  audit('bot_delete', 'product', product.id, { nama: product.nama, kode }, null);
  return true;
}

// ── Bulk Discount Tiers ──

function listBulkTiers(productId) {
  const product = db.prepare('SELECT harga FROM products WHERE id = ?').get(Number(productId));
  if (!product) return [];
  const rows = db.prepare(
    'SELECT * FROM product_bulk_tiers WHERE product_id = ? ORDER BY min_qty ASC, id ASC'
  ).all(Number(productId));
  const analyzed = analyzeBulkTiers(rows, Number(product.harga || 0));
  return analyzed.map((tier, index) => ({ ...rows[index], ...tier }));
}

function setBulkTiers(productId, tiers, adminId = null) {
  const product = getProductById(Number(productId), true);
  if (!product) return null;
  const normalized = validateBulkTiers(tiers, Number(product.harga || 0));
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM product_bulk_tiers WHERE product_id = ?').run(product.id);
    const insert = db.prepare('INSERT INTO product_bulk_tiers (product_id, min_qty, price_per_unit) VALUES (?, ?, ?)');
    for (const tier of normalized) {
      insert.run(product.id, tier.min_qty, tier.price_per_unit);
    }
  });
  tx();
  audit('set_bulk_tiers', 'product', product.id, { tiers: normalized }, adminId);
  return listBulkTiers(product.id);
}

function getBulkTier(productId, qty) {
  return listBulkTiers(productId)
    .filter((tier) => tier.valid && tier.min_qty <= Number(qty))
    .sort((a, b) => b.min_qty - a.min_qty)[0] || null;
}

function getBulkTierByCode(kode, qty) {
  const product = getProductByCode(kode, true);
  if (!product) return null;
  return getBulkTier(product.id, qty);
}

function getStorePublicStats() {
  const soldProducts = Number(db.prepare('SELECT COALESCE(SUM(terjual), 0) AS total FROM products').get()?.total || 0);
  const soldTransactions = Number(db.prepare("SELECT COALESCE(SUM(jumlah), 0) AS total FROM transactions WHERE payment <> 'topup'").get()?.total || 0);
  const totalUsers = Number(db.prepare('SELECT COUNT(*) AS total FROM users').get()?.total || 0);
  const activeFlashSales = Number(db.prepare(`
    SELECT COUNT(*) AS total
    FROM flash_sale_items fsi
    JOIN flash_sales fs ON fs.id = fsi.sale_id
    WHERE fs.active = 1
      AND datetime(fs.start_at) <= datetime('now')
      AND datetime(fs.end_at) >= datetime('now')
      AND (fsi.quota_total - fsi.quota_sold - fsi.quota_reserved) > 0
  `).get()?.total || 0);
  return {
    totalSold: Math.max(soldProducts, soldTransactions),
    totalUsers,
    activeFlashSales,
  };
}

function getUserSummary(whatsappId) {
  const id = normWaId(whatsappId);
  const user = db.prepare('SELECT saldo, jumlahtransaksi, pengeluaran FROM users WHERE whatsapp_id = ?').get(id);
  const trxTotal = db.prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(harga), 0) AS spend FROM transactions WHERE whatsapp_id = ? AND payment <> 'topup'").get(id);
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const monthly = db.prepare(`
    SELECT COALESCE(SUM(harga), 0) AS spend, COALESCE(SUM(jumlah), 0) AS items
    FROM transactions
    WHERE whatsapp_id = ? AND payment <> 'topup' AND strftime('%Y-%m', tanggal) = ?
  `).get(id, ym);
  return {
    saldo: Number(user?.saldo || 0),
    transactionCount: Math.max(Number(user?.jumlahtransaksi || 0), Number(trxTotal?.cnt || 0)),
    totalSpend: Math.max(Number(user?.pengeluaran || 0), Number(trxTotal?.spend || 0)),
    monthlySpend: Number(monthly?.spend || 0),
    monthlyItems: Number(monthly?.items || 0),
  };
}

function listPopularProducts({ page = 1, limit = 5 } = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safeLimit = Math.min(20, Math.max(1, Number.parseInt(limit, 10) || 5));
  const offset = (safePage - 1) * safeLimit;
  const total = Number(db.prepare('SELECT COUNT(*) AS total FROM products WHERE active = 1').get()?.total || 0);
  const items = db.prepare(`
    SELECT p.*,
      COALESCE(SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END), 0) AS stok
    FROM products p
    LEFT JOIN stock_items s ON s.product_id = p.id
    WHERE p.active = 1
    GROUP BY p.id
    ORDER BY p.terjual DESC, stok DESC, p.nama COLLATE NOCASE ASC
    LIMIT ? OFFSET ?
  `).all(safeLimit, offset).map((row) => ({
    ...row,
    id: Number(row.id),
    harga: Number(row.harga || 0),
    terjual: Number(row.terjual || 0),
    stok: Number(row.stok || 0),
    active: !!row.active,
  }));
  return {
    items,
    page: safePage,
    limit: safeLimit,
    total,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
  };
}

function searchProducts(query, { limit = 10 } = {}) {
  const clean = String(query || '').trim();
  if (!clean) return [];
  const needle = `%${clean}%`;
  const safeLimit = Math.min(25, Math.max(1, Number(limit) || 10));
  return db.prepare(`
    SELECT p.*,
      COALESCE(SUM(CASE WHEN s.status = 'available' THEN 1 ELSE 0 END), 0) AS stok
    FROM products p
    LEFT JOIN stock_items s ON s.product_id = p.id
    WHERE p.active = 1
      AND (p.nama LIKE ? COLLATE NOCASE OR p.kode LIKE ? COLLATE NOCASE OR p.category LIKE ? COLLATE NOCASE)
    GROUP BY p.id
    ORDER BY (stok > 0) DESC, p.terjual DESC, p.nama COLLATE NOCASE ASC
    LIMIT ?
  `).all(needle, needle, needle, safeLimit).map((row) => ({
    ...row,
    id: Number(row.id),
    harga: Number(row.harga || 0),
    terjual: Number(row.terjual || 0),
    stok: Number(row.stok || 0),
    active: !!row.active,
  }));
}

function listReadyStockSummary() {
  return db.prepare(`
    SELECT p.id, p.nama, p.kode, p.category, p.harga, p.terjual,
      COUNT(s.id) AS stok
    FROM products p
    JOIN stock_items s ON s.product_id = p.id AND s.status = 'available'
    WHERE p.active = 1
    GROUP BY p.id
    HAVING stok > 0
    ORDER BY p.category COLLATE NOCASE ASC, p.nama COLLATE NOCASE ASC
  `).all().map((row) => ({
    ...row,
    id: Number(row.id),
    harga: Number(row.harga || 0),
    terjual: Number(row.terjual || 0),
    stok: Number(row.stok || 0),
  }));
}

function listUserTransactions(whatsappId, { page = 1, limit = 5, maxItems = 20 } = {}) {
  const id = normWaId(whatsappId);
  const safeLimit = Math.min(10, Math.max(1, Number(limit) || 5));
  const safeMax = Math.min(50, Math.max(safeLimit, Number(maxItems) || 20));
  const rows = db.prepare(`
    SELECT t.*,
      (SELECT COUNT(*) FROM stock_items s WHERE s.transaction_id = t.id) AS stock_count
    FROM transactions t
    WHERE t.whatsapp_id = ?
    ORDER BY datetime(t.tanggal) DESC, t.id DESC
    LIMIT ?
  `).all(id, safeMax);
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const safePage = Math.min(Math.max(1, Number.parseInt(page, 10) || 1), totalPages);
  const start = (safePage - 1) * safeLimit;
  const items = rows.slice(start, start + safeLimit).map((row) => ({
    id: Number(row.id),
    whatsapp_id: String(row.whatsapp_id),
    nama: row.nama,
    kode: row.kode,
    jumlah: Number(row.jumlah || 1),
    harga: Number(row.harga || 0),
    tanggal: row.tanggal,
    payment: row.payment,
    status: row.status,
    trxid: row.trxid || `TRX-${row.id}`,
    hasStock: Number(row.stock_count || 0) > 0,
  }));
  return { items, page: safePage, limit: safeLimit, total, totalPages };
}

function getUserTransactionDetail(whatsappId, transactionId) {
  const userId = normWaId(whatsappId);
  const id = Number(transactionId || 0);
  if (!userId || !id) return null;
  const row = db.prepare('SELECT * FROM transactions WHERE id = ? AND whatsapp_id = ?').get(id, userId);
  if (!row) return null;
  const stockLines = db.prepare('SELECT value FROM stock_items WHERE transaction_id = ? ORDER BY id ASC')
    .all(row.id)
    .map((s) => s.value);
  const product = row.kode && row.kode !== 'TOPUP' ? getProductByCode(row.kode, true) : null;
  const rating = db.prepare('SELECT rating, created_at FROM order_ratings WHERE transaction_id = ?').get(row.id) || null;
  return {
    id: Number(row.id),
    whatsapp_id: String(row.whatsapp_id),
    nama: row.nama,
    kode: row.kode,
    jumlah: Number(row.jumlah || 1),
    harga: Number(row.harga || 0),
    tanggal: row.tanggal,
    payment: row.payment,
    status: row.status,
    trxid: row.trxid || `TRX-${row.id}`,
    stockLines,
    canReorder: Boolean(product && product.active && Number(product.stok || 0) > 0),
    product,
    rating: rating ? Number(rating.rating) : null,
  };
}

function subscribeStockAlert(whatsappId, productId) {
  const uid = normWaId(whatsappId);
  const pid = Number(productId || 0);
  if (!uid || !pid) return { subscribed: false };
  const product = getProductById(pid, true);
  if (!product) return { subscribed: false, reason: 'PRODUCT_NOT_FOUND' };
  const info = db.prepare(`
    INSERT OR IGNORE INTO stock_alerts (whatsapp_id, product_id)
    VALUES (?, ?)
  `).run(uid, pid);
  return { subscribed: true, alreadySubscribed: info.changes === 0, product };
}

function unsubscribeStockAlert(whatsappId, productId) {
  const uid = normWaId(whatsappId);
  const pid = Number(productId || 0);
  if (!uid || !pid) return false;
  return db.prepare('DELETE FROM stock_alerts WHERE whatsapp_id = ? AND product_id = ?').run(uid, pid).changes > 0;
}

function hasStockAlert(whatsappId, productId) {
  const uid = normWaId(whatsappId);
  const pid = Number(productId || 0);
  if (!uid || !pid) return false;
  return Boolean(db.prepare('SELECT 1 FROM stock_alerts WHERE whatsapp_id = ? AND product_id = ?').get(uid, pid));
}

function countStockAlerts(productId) {
  const pid = Number(productId || 0);
  if (!pid) return 0;
  return Number(db.prepare('SELECT COUNT(*) AS total FROM stock_alerts WHERE product_id = ?').get(pid)?.total || 0);
}

function listStockAlertsMap() {
  const rows = db.prepare('SELECT product_id, COUNT(*) AS total FROM stock_alerts GROUP BY product_id').all();
  return Object.fromEntries(rows.map((r) => [Number(r.product_id), Number(r.total || 0)]));
}

const consumeStockAlertsForProduct = db.transaction((productId) => {
  const pid = Number(productId || 0);
  if (!pid) return [];
  const rows = db.prepare('SELECT whatsapp_id FROM stock_alerts WHERE product_id = ? ORDER BY created_at ASC').all(pid);
  if (rows.length) {
    db.prepare('DELETE FROM stock_alerts WHERE product_id = ?').run(pid);
  }
  return rows.map((r) => String(r.whatsapp_id));
});

function saveOrderRating({ transactionId, whatsappId, trxid = '', productName = '', rating = 5 }) {
  const id = Number(transactionId || 0);
  const uid = normWaId(whatsappId);
  const safeRating = Math.min(5, Math.max(1, Number(rating) || 5));
  if (!id || !uid) return { saved: false };
  const owned = db.prepare('SELECT id, trxid, nama FROM transactions WHERE id = ? AND whatsapp_id = ?').get(id, uid);
  if (!owned) return { saved: false, reason: 'NOT_FOUND' };
  const info = db.prepare(`
    INSERT OR IGNORE INTO order_ratings (transaction_id, whatsapp_id, trxid, product_name, rating)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, uid, String(trxid || owned.trxid || ''), String(productName || owned.nama || ''), safeRating);
  return {
    saved: info.changes > 0,
    alreadyRated: info.changes === 0,
    transaction: owned,
    rating: safeRating,
  };
}

function getOrderRating(transactionId) {
  return db.prepare('SELECT * FROM order_ratings WHERE transaction_id = ?').get(Number(transactionId || 0)) || null;
}

function getPendingCredential(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return null;
  const row = db.prepare('SELECT * FROM pending_credentials WHERE whatsapp_id = ?').get(id);
  if (!row) return null;
  try {
    return {
      whatsappId: id,
      transactionId: Number(row.transaction_id),
      expiresAt: Number(row.expires_at),
      ...JSON.parse(row.payload),
    };
  } catch {
    return null;
  }
}

function setPendingCredential(whatsappId, { transactionId, expiresAt, ...rest }) {
  const id = normWaId(whatsappId);
  if (!id) throw new Error('WHATSAPP_ID_REQUIRED');
  db.prepare(`
    INSERT INTO pending_credentials (whatsapp_id, transaction_id, payload, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(whatsapp_id) DO UPDATE SET
      transaction_id = excluded.transaction_id,
      payload = excluded.payload,
      expires_at = excluded.expires_at,
      updated_at = CURRENT_TIMESTAMP
  `).run(id, Number(transactionId || 0), JSON.stringify(rest), Number(expiresAt || 0));
  return true;
}

function deletePendingCredential(whatsappId) {
  const id = normWaId(whatsappId);
  if (!id) return false;
  return db.prepare('DELETE FROM pending_credentials WHERE whatsapp_id = ?').run(id).changes > 0;
}

migrateBulkTiers();
migrateLegacyJsonOnce();
migratePendingPaymentReservations();
cleanupExpiredOrderReservations();
cleanupExpiredVoucherReservations();
ensureDefaultAdmin();

module.exports = {
  db,
  DB_PATH,
  audit,
  readLegacy,
  writeLegacy,
  listProducts,
  listProductsLegacy,
  listProductCategories,
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
  createProduct,
  createProductWithBulkTiers,
  updateProduct,
  updateProductWithBulkTiers,
  deleteProduct,
  bulkDeleteProducts,
  bulkSetProductActive,
  getProductById,
  getProductByCode,
  listStock,
  addStock,
  previewStockImport,
  bulkAddStock,
  bulkDeleteStockItems,
  bulkDeleteStockByText,
  updateStockItem,
  deleteStockItem,
  listUsers,
  ensureUser,
  getUserByWhatsappId,
  findWhatsappIdByLid,
  linkUserLid,
  getUserJid,
  normWaId,
  adjustSaldo,
  setSaldo,
  listTransactions,
  addTransaction,
  setTransactionCredential,
  encryptCredentialSecret,
  decryptCredentialSecret,
  listVouchers,
  createVoucher,
  updateVoucher,
  deleteVoucher,
  bulkDeleteVouchers,
  bulkSetVoucherActive,
  findVoucherLegacy,
  hasPendingVoucherReservation,
  cleanupExpiredVoucherReservations,
  reserveVoucherTx,
  releaseVoucherReservation,
  cleanupExpiredOrderReservations,
  reserveOrderStockTx,
  releaseOrderStockReservation,
  listFlashSales,
  getFlashSale,
  createFlashSale,
  updateFlashSale,
  deleteFlashSale,
  createFlashSaleItem,
  updateFlashSaleItem,
  deleteFlashSaleItem,
  listFlashSaleStock,
  allocateFlashSaleStock,
  releaseFlashSaleStock,
  listActiveFlashSaleItems,
  getActiveFlashSaleItem,
  reserveFlashSaleItem,
  releaseFlashSaleReservation,
  consumeFlashSaleReservationTx,
  cleanupExpiredFlashSaleReservations,
  consumeProductTx,
  creditTopupTx,
  completeQrisOrderTx,
  recordManualPaymentReviewTx,
  archiveClosedPaymentFlow,
  cleanupExpiredClosedPaymentFlows,
  findClosedPaymentFlow,
  listManualPaymentReviews,
  countOpenManualPaymentReviews,
  resolveManualPaymentReview,
  claimWebhookEventId,
  listAllowedGroups,
  isGroupAllowed,
  allowGroup,
  disallowGroup,
  replaceGroupMembers,
  addGroupMemberTokens,
  removeGroupMemberTokens,
  isPersistedGroupMember,
  countPersistedGroupMembers,
  refundQrisToSaldoTx,
  completeQrisTopupTx,
  consumeVoucher,
  getDashboardStats,
  getDatabaseOverview,
  getStorePublicStats,
  getUserSummary,
  listPopularProducts,
  searchProducts,
  listReadyStockSummary,
  listUserTransactions,
  getUserTransactionDetail,
  subscribeStockAlert,
  unsubscribeStockAlert,
  hasStockAlert,
  countStockAlerts,
  listStockAlertsMap,
  consumeStockAlertsForProduct,
  saveOrderRating,
  getOrderRating,
  getPendingCredential,
  setPendingCredential,
  deletePendingCredential,
  isUserVerified,
  setUserVerified,
  getUserVerificationChallenge,
  saveUserVerificationChallenge,
  clearUserVerificationChallenge,
  getSettings,
  setSetting,
  normalizeCategory,
  normalizeCredentialRequirement,
  purgeOldData,
  verifyAdmin,
  updateAdminPassword,
  getAdminById,
  backupDatabase,
  backupDatabaseSync,
  // Bot-safe product ops (Fase 1)
  upsertProductFromBot,
  addStockFromBot,
  replaceStockFromBot,
  updateProductFieldFromBot,
  deleteProductFromBot,
  // Bulk discount tiers (Fase 2)
  listBulkTiers,
  setBulkTiers,
  getBulkTier,
  getBulkTierByCode,
  getPendingFlow,
  setPendingFlow,
  deletePendingFlow,
  hasPendingFlow,
  allocatePaymentAmount,
  releasePaymentAmount,
  getPaymentAmountReservation,
};
