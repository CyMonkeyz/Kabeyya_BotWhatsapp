'use strict';

/**
 * Helper kecil khusus halaman Daftar Produk Telegram.
 * Mengembalikan factory `getProdukBySelection(chatId, selectionNumber)`
 * yang membaca state `session` dan list produk milik bot, lalu memilih
 * varian sesuai nomor urut yang ditampilkan di halaman aktif.
 *
 * Catatan:
 *  - File ini sebelumnya berisi konflik git (`<<<<<<< HEAD`) dan blok
 *    Baileys/WhatsApp yang nyasar dari proyek lain. Sudah dibersihkan.
 *  - Sumber kebenaran produk adalah SQLite (`lib/db.js`) yang dipanggil
 *    via `getProdukList()` di `index.js`. Modul ini hanya pure helper.
 */

function createGetProdukBySelection({ session, perPage, getProdukList } = {}) {
  if (!session || typeof session.get !== 'function') {
    throw new TypeError('createGetProdukBySelection: parameter "session" wajib berupa Map-like.');
  }
  if (!Number.isFinite(perPage) || perPage <= 0) {
    throw new TypeError('createGetProdukBySelection: parameter "perPage" harus angka positif.');
  }
  if (typeof getProdukList !== 'function') {
    throw new TypeError('createGetProdukBySelection: parameter "getProdukList" harus function.');
  }

  return function getProdukBySelection(chatId, selectionNumber) {
    const state = session.get(chatId) || {};
    const page = Number(state.page) || 0;
    const list = state.category
      ? getProdukList().filter(
          (product) =>
            String(product.category || '').toLowerCase() ===
            String(state.category).toLowerCase()
        )
      : getProdukList();
    const index = page * perPage + (Number(selectionNumber) - 1);
    if (index < 0 || index >= list.length) return null;
    return list[index];
  };
}

module.exports = {
  createGetProdukBySelection,
};
