import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown, ArrowUp, Bell, Check, Download, Layers, Pencil, Plus,
  RefreshCw, Search, Trash2, Zap,
} from 'lucide-react';
import { api, fmtDate, idr, num } from '../api';
import { ConfirmModal, CopyChip, Drawer, Empty, Modal, Pager, StockBadge } from '../components';

/* ======================== PRODUCTS & STOCK DRAWER ======================== */

function StockDrawer({ product, onClose, onToast, onChanged, onOpenRestock }) {
  const [status, setStatus] = useState('available');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ stock: [], total: 0, totalPages: 1, product });
  const [selected, setSelected] = useState([]);
  const [editing, setEditing] = useState(null);
  const [editVal, setEditVal] = useState('');
  const [quickAdd, setQuickAdd] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (p = page) => {
    try {
      const qs = new URLSearchParams({ status, q, page: String(p), limit: '25' });
      const res = await api(`/api/products/${product.id}/stock?${qs}`);
      setData(res);
      setSelected([]);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  useEffect(() => { setPage(1); load(1); }, [product.id, status, q]);
  useEffect(() => { load(page); }, [page]);

  const addQuick = async (e) => {
    e.preventDefault();
    if (!quickAdd.trim()) return;
    setBusy(true);
    try {
      const res = await api(`/api/products/${product.id}/stock/bulk-add`, {
        method: 'POST',
        body: { text: quickAdd },
      });
      const skipped = Number(res.duplicate || 0) + Number(res.alreadyExists || 0);
      onToast(`+${res.added} stok ditambahkan${skipped ? ` (${skipped} duplikat)` : ''}.`);
      setQuickAdd('');
      await load(1);
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing || !editVal.trim()) return;
    setBusy(true);
    try {
      await api(`/api/stock/${editing.id}`, { method: 'PUT', body: { value: editVal.trim() } });
      onToast('Item stok diperbarui.');
      setEditing(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const delOne = async (id) => {
    try {
      await api(`/api/stock/${id}`, { method: 'DELETE' });
      onToast('Item stok dihapus.');
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    }
  };

  const delBulk = async () => {
    if (!selected.length) return;
    setBusy(true);
    try {
      await api('/api/stock/bulk-delete', { method: 'POST', body: { ids: selected } });
      onToast(`${selected.length} item stok dihapus.`);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const cur = data.product || product;
  return (
    <Drawer
      title={`Stok · ${cur.nama}`}
      subtitle={`Kode: ${cur.kode} · Tersedia: ${num(cur.stok)} pcs · Harga: ${idr(cur.harga)}`}
      onClose={onClose}
      footer={(
        <>
          <a className="btn btn-sm" href={`/api/products/${product.id}/stock/export.txt?status=${status}`}>
            <Download size={13} /> Export .txt
          </a>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => { onClose(); onOpenRestock(product.id); }}>
            <Zap size={13} /> Buka di Bulk Restock
          </button>
        </>
      )}
    >
      <form onSubmit={addQuick} style={{ display: 'flex', gap: 8 }}>
        <input
          className="input mono"
          placeholder="Tambah cepat 1 item stok (email:pass)..."
          value={quickAdd}
          onChange={(e) => setQuickAdd(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !quickAdd.trim()}>
          <Plus size={14} /> Tambah
        </button>
      </form>

      <div className="toolbar">
        <div className="pills">
          <button type="button" className={`pill${status === 'available' ? ' active' : ''}`} onClick={() => setStatus('available')}>Tersedia</button>
          <button type="button" className={`pill${status === 'sold' ? ' active' : ''}`} onClick={() => setStatus('sold')}>Terjual</button>
        </div>
        <div className="search-box">
          <Search size={14} />
          <input className="input" placeholder="Cari isi stok..." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {selected.length ? (
          <button type="button" className="btn btn-danger btn-sm" onClick={delBulk} disabled={busy}>
            <Trash2 size={13} /> Hapus ({selected.length})
          </button>
        ) : null}
      </div>

      {data.stock?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    checked={selected.length === data.stock.length}
                    onChange={(e) => setSelected(e.target.checked ? data.stock.map((s) => s.id) : [])}
                  />
                </th>
                <th>Data Akun / Item</th>
                <th className="td-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {data.stock.map((item) => (
                <tr key={item.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, item.id] : prev.filter((x) => x !== item.id))}
                    />
                  </td>
                  <td style={{ maxWidth: 360 }}>
                    {editing?.id === item.id ? (
                      <div className="toolbar">
                        <input className="input mono" value={editVal} onChange={(e) => setEditVal(e.target.value)} />
                        <button type="button" className="btn btn-ok btn-sm" onClick={saveEdit} disabled={busy}><Check size={13} /></button>
                      </div>
                    ) : (
                      <CopyChip value={item.value} label={item.value.length > 48 ? `${item.value.slice(0, 48)}…` : item.value} />
                    )}
                  </td>
                  <td className="td-right">
                    <div className="td-actions">
                      {status === 'available' ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          title="Edit item"
                          onClick={() => { setEditing(item); setEditVal(item.value); }}
                        >
                          <Pencil size={13} />
                        </button>
                      ) : null}
                      <button type="button" className="btn btn-ghost btn-icon" title="Hapus" onClick={() => delOne(item.id)}>
                        <Trash2 size={13} color="#fb7185" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty text={`Tidak ada stok ${status === 'available' ? 'tersedia' : 'terjual'}.`} />}
      <Pager page={data.page || page} totalPages={data.totalPages || 1} total={data.total || 0} onPage={setPage} />
    </Drawer>
  );
}

export function ProductsView({ onToast, onChanged, onOpenRestock }) {
  const [rows, setRows] = useState([]);
  const [categories, setCategories] = useState([]);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [stockFilter, setStockFilter] = useState('all'); // all | ready | low | empty
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ total: 0, totalPages: 1 });
  const [selected, setSelected] = useState([]);
  const [modal, setModal] = useState(null); // null | product form
  const [drawerProduct, setDrawerProduct] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async (p = page) => {
    try {
      const qs = new URLSearchParams({ q, category, page: String(p), limit: '50' });
      const [prodRes, catRes] = await Promise.all([
        api(`/api/products?${qs}`),
        api('/api/categories?includeInactive=false'),
      ]);
      setRows(prodRes.products || []);
      setMeta({ total: prodRes.total || 0, totalPages: prodRes.totalPages || 1 });
      setCategories(catRes.categories || []);
      setSelected([]);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  useEffect(() => { setPage(1); load(1); }, [q, category]);
  useEffect(() => { load(page); }, [page]);

  const visibleRows = useMemo(() => rows.filter((p) => {
    if (stockFilter === 'ready') return Number(p.stok || 0) > 0;
    if (stockFilter === 'low') return Number(p.stok || 0) > 0 && Number(p.stok || 0) <= 3;
    if (stockFilter === 'empty') return Number(p.stok || 0) <= 0;
    return true;
  }), [rows, stockFilter]);

  const openNew = () => setModal({
    id: null,
    nama: '',
    kode: '',
    category: categories[0]?.name || '',
    harga: '',
    deskripsi: '',
    snk: '',
    has_tmail: false,
    tmail_access: '',
    active: true,
    bulkTiers: [],
  });

  const openEdit = async (p) => {
    let tiers = [];
    try {
      const res = await api(`/api/products/${p.id}/bulk-tiers`);
      tiers = (res.tiers || []).map((t) => ({ min_qty: t.min_qty, price_per_unit: t.price_per_unit }));
    } catch {}
    setModal({
      id: p.id,
      nama: p.nama,
      kode: p.kode,
      category: p.category,
      harga: String(p.harga),
      deskripsi: p.deskripsi || '',
      snk: p.snk || '',
      has_tmail: Boolean(p.has_tmail),
      tmail_access: p.tmail_access || '',
      active: Boolean(p.active),
      bulkTiers: tiers,
    });
  };

  const saveProduct = async (e) => {
    e.preventDefault();
    if (modal.has_tmail && !modal.tmail_access.trim()) {
      return onToast('Isi link / info akses TMail jika opsi TMail diaktifkan.', 'err');
    }
    setBusy(true);
    try {
      const payload = {
        nama: modal.nama.trim(),
        kode: modal.kode.trim(),
        category: modal.category,
        harga: Number(modal.harga || 0),
        deskripsi: modal.deskripsi,
        snk: modal.snk,
        has_tmail: Boolean(modal.has_tmail),
        tmail_access: modal.has_tmail ? modal.tmail_access.trim() : '',
        active: modal.active,
        bulkTiers: (modal.bulkTiers || [])
          .filter((t) => Number(t.min_qty) >= 2 && Number(t.price_per_unit) >= 0)
          .map((t) => ({ min_qty: Number(t.min_qty), price_per_unit: Number(t.price_per_unit) })),
      };
      if (modal.id) {
        await api(`/api/products/${modal.id}`, { method: 'PUT', body: payload });
        onToast('Produk diperbarui.');
      } else {
        await api('/api/products', { method: 'POST', body: payload });
        onToast('Produk ditambahkan.');
      }
      setModal(null);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const bulkAction = async (action) => {
    if (!selected.length) return;
    setBusy(true);
    try {
      await api('/api/products/bulk', { method: 'POST', body: { ids: selected, action } });
      onToast(`Aksi ${action} diterapkan ke ${selected.length} produk.`);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    if (!confirmDel) return;
    setBusy(true);
    try {
      await api(`/api/products/${confirmDel.id}`, { method: 'DELETE' });
      onToast(`Produk "${confirmDel.nama}" dihapus.`);
      setConfirmDel(null);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="toolbar">
        <div className="search-box">
          <Search size={14} />
          <input className="input" placeholder="Cari produk / kode..." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="input input-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Semua Kategori</option>
          {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
        </select>
        <div className="pills">
          {[['all', 'Semua'], ['ready', 'Ready'], ['low', 'Menipis'], ['empty', 'Habis']].map(([k, lbl]) => (
            <button type="button" key={k} className={`pill${stockFilter === k ? ' active' : ''}`} onClick={() => setStockFilter(k)}>{lbl}</button>
          ))}
        </div>
        <div className="spacer" />
        <button type="button" className="btn btn-primary" onClick={openNew}>
          <Plus size={14} /> Tambah Produk
        </button>
      </div>

      {selected.length ? (
        <div className="toolbar" style={{ padding: '8px 10px', background: 'var(--bg)', borderRadius: 7, border: '1px solid var(--border)' }}>
          <span className="cell-sub"><b>{selected.length}</b> produk dipilih</span>
          <div className="spacer" />
          <button type="button" className="btn btn-sm btn-ok" onClick={() => bulkAction('activate')} disabled={busy}>Aktifkan</button>
          <button type="button" className="btn btn-sm" onClick={() => bulkAction('deactivate')} disabled={busy}>Nonaktifkan</button>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => bulkAction('delete')} disabled={busy}>Hapus</button>
        </div>
      ) : null}

      {visibleRows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    checked={selected.length === visibleRows.length && visibleRows.length > 0}
                    onChange={(e) => setSelected(e.target.checked ? visibleRows.map((p) => p.id) : [])}
                  />
                </th>
                <th>Produk</th>
                <th>Kategori</th>
                <th className="td-right">Harga</th>
                <th>Stok</th>
                <th>Status</th>
                <th className="td-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.includes(p.id)}
                      onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, p.id] : prev.filter((x) => x !== p.id))}
                    />
                  </td>
                  <td>
                    <div className="cell-main">
                      {p.nama}{' '}
                      {p.has_tmail ? <span className="badge badge-accent" style={{ marginLeft: 4 }}>TMail</span> : null}
                    </div>
                    <div className="cell-sub">
                      <code>{p.kode}</code>
                      {p.waitlistCount > 0 ? <> · <Bell size={11} style={{ verticalAlign: -1 }} /> {p.waitlistCount} waitlist</> : null}
                    </div>
                  </td>
                  <td><span className="badge">{p.category}</span></td>
                  <td className="td-right num"><b>{idr(p.harga)}</b></td>
                  <td><StockBadge count={p.stok} /></td>
                  <td>{p.active ? <span className="badge badge-ok">Aktif</span> : <span className="badge">Nonaktif</span>}</td>
                  <td className="td-right">
                    <div className="td-actions">
                      <button type="button" className="btn btn-sm" onClick={() => setDrawerProduct(p)}>
                        <Layers size={13} /> Stok
                      </button>
                      <button type="button" className="btn btn-sm btn-primary" title="Bulk Restock" onClick={() => onOpenRestock(p.id)}>
                        <Zap size={13} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-icon" title="Edit" onClick={() => openEdit(p)}>
                        <Pencil size={13} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-icon" title="Hapus" onClick={() => setConfirmDel(p)}>
                        <Trash2 size={13} color="#fb7185" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty text="Belum ada produk yang cocok dengan filter." />}

      <Pager page={page} totalPages={meta.totalPages} total={meta.total} onPage={setPage} />

      {drawerProduct ? (
        <StockDrawer
          product={drawerProduct}
          onClose={() => setDrawerProduct(null)}
          onToast={onToast}
          onChanged={() => { load(); onChanged?.(); }}
          onOpenRestock={onOpenRestock}
        />
      ) : null}

      {modal ? (
        <Modal
          title={modal.id ? 'Edit Produk' : 'Tambah Produk Baru'}
          wide
          onClose={() => setModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setModal(null)}>Batal</button>
              <button type="submit" form="prod-form" className="btn btn-primary" disabled={busy}>
                {busy ? 'Menyimpan...' : 'Simpan Produk'}
              </button>
            </>
          )}
        >
          <form id="prod-form" onSubmit={saveProduct} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="grid-2">
              <div className="field">
                <label>Nama Produk *</label>
                <input className="input" required value={modal.nama} onChange={(e) => setModal({ ...modal, nama: e.target.value })} placeholder="Contoh: Netflix Private 1 Bulan" />
              </div>
              <div className="field">
                <label>Kode Produk *</label>
                <input className="input mono" required value={modal.kode} onChange={(e) => setModal({ ...modal, kode: e.target.value })} placeholder="netflix_1b" />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Kategori *</label>
                <select className="input" required value={modal.category} onChange={(e) => setModal({ ...modal, category: e.target.value })}>
                  <option value="">Pilih kategori</option>
                  {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label>Harga Satuan (Rp) *</label>
                <input className="input" type="number" min="0" required value={modal.harga} onChange={(e) => setModal({ ...modal, harga: e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label>Deskripsi</label>
              <textarea className="input" rows={3} value={modal.deskripsi} onChange={(e) => setModal({ ...modal, deskripsi: e.target.value })} placeholder="Info singkat varian, masa aktif, dll." />
            </div>
            <div className="field">
              <label>Syarat & Ketentuan Garansi (S&K)</label>
              <textarea className="input" rows={2} value={modal.snk} onChange={(e) => setModal({ ...modal, snk: e.target.value })} placeholder="Garansi full 30 hari, dilarang ubah password..." />
            </div>

            <div className="preview-box">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(modal.has_tmail)}
                  onChange={(e) => setModal({ ...modal, has_tmail: e.target.checked })}
                />
                <span><b>Produk ini punya akses TMail</b> (otomatis diberikan saat penyerahan produk)</span>
              </label>
              {modal.has_tmail ? (
                <div className="field">
                  <label>Link / Info Akses TMail *</label>
                  <textarea
                    className="input"
                    rows={2}
                    required
                    value={modal.tmail_access}
                    onChange={(e) => setModal({ ...modal, tmail_access: e.target.value })}
                    placeholder="Contoh: https://tmail.example.com — Login pakai email akun di atas untuk cek kode OTP."
                  />
                  <span className="hint">Jika berisi link <code>https://...</code>, bot otomatis menampilkan tombol langsung <b>Buka Akses TMail</b> ke pembeli.</span>
                </div>
              ) : null}
            </div>

            <div className="preview-box">
              <div className="toolbar">
                <span className="cell-main" style={{ fontSize: 12.5 }}>Harga Grosir (Opsional)</span>
                <div className="spacer" />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setModal({ ...modal, bulkTiers: [...modal.bulkTiers, { min_qty: 5, price_per_unit: Math.max(0, Number(modal.harga || 0) - 500) }] })}
                >
                  <Plus size={12} /> Tambah Tier
                </button>
              </div>
              {modal.bulkTiers.length ? modal.bulkTiers.map((t, i) => (
                <div className="toolbar" key={i}>
                  <input
                    className="input input-sm"
                    type="number"
                    min="2"
                    placeholder="Min Qty"
                    value={t.min_qty}
                    onChange={(e) => {
                      const next = [...modal.bulkTiers];
                      next[i] = { ...next[i], min_qty: e.target.value };
                      setModal({ ...modal, bulkTiers: next });
                    }}
                  />
                  <input
                    className="input input-sm"
                    type="number"
                    min="0"
                    placeholder="Harga / pcs"
                    value={t.price_per_unit}
                    onChange={(e) => {
                      const next = [...modal.bulkTiers];
                      next[i] = { ...next[i], price_per_unit: e.target.value };
                      setModal({ ...modal, bulkTiers: next });
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    onClick={() => setModal({ ...modal, bulkTiers: modal.bulkTiers.filter((_, idx) => idx !== i) })}
                  >
                    <Trash2 size={13} color="#fb7185" />
                  </button>
                </div>
              )) : <span className="hint">Belum ada tier grosir. Tambahkan jika beli banyak dapat harga lebih murah.</span>}
            </div>

            <label className="check-row">
              <input type="checkbox" checked={modal.active} onChange={(e) => setModal({ ...modal, active: e.target.checked })} />
              <span>Produk aktif & tampil di bot</span>
            </label>
          </form>
        </Modal>
      ) : null}

      {confirmDel ? (
        <ConfirmModal
          title="Hapus Produk"
          message={`Hapus produk "${confirmDel.nama}" beserta seluruh stok di dalamnya? Tindakan ini tidak bisa dibatalkan.`}
          confirmLabel="Hapus Produk"
          busy={busy}
          onConfirm={doDelete}
          onClose={() => setConfirmDel(null)}
        />
      ) : null}
    </div>
  );
}

/* ======================== CATEGORIES ======================== */

export function CategoriesView({ onToast, onChanged }) {
  const [rows, setRows] = useState([]);
  const [modal, setModal] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await api('/api/categories?includeInactive=true');
      setRows(res.categories || []);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };
  useEffect(() => { load(); }, []);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: modal.name.trim(),
        credential_requirement: modal.credential_requirement,
        active: modal.active,
      };
      if (modal.id) {
        await api(`/api/categories/${modal.id}`, { method: 'PUT', body });
        onToast('Kategori diperbarui.');
      } else {
        await api('/api/categories', { method: 'POST', body });
        onToast('Kategori ditambahkan.');
      }
      setModal(null);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const move = async (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[idx], next[target]] = [next[target], next[idx]];
    setRows(next);
    try {
      await api('/api/categories/reorder', { method: 'POST', body: { ids: next.map((c) => c.id) } });
      onToast('Urutan kategori disimpan.');
    } catch (e) {
      onToast(e.message, 'err');
      load();
    }
  };

  const remove = async (reassign = false) => {
    if (!confirmDel) return;
    setBusy(true);
    try {
      await api(`/api/categories/${confirmDel.id}`, {
        method: 'DELETE',
        body: reassign ? { reassignTo: 'Lainnya' } : {},
      });
      onToast(`Kategori "${confirmDel.name}" dihapus.`);
      setConfirmDel(null);
      await load();
      onChanged?.();
    } catch (e) {
      if (e.status === 409 && !reassign) {
        setConfirmDel({ ...confirmDel, needsReassign: true });
      } else {
        onToast(e.message, 'err');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="card-title">Daftar Kategori</h2>
          <p className="card-sub">Atur kategori aplikasi dan urutan tampilnya di menu bot.</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setModal({ id: null, name: '', credential_requirement: 'none', active: true })}
        >
          <Plus size={14} /> Tambah Kategori
        </button>
      </div>

      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Urutan</th>
                <th>Nama Kategori</th>
                <th>Produk</th>
                <th>Stok Ready</th>
                <th>Data Pembeli</th>
                <th>Status</th>
                <th className="td-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c, idx) => (
                <tr key={c.id}>
                  <td>
                    <div className="toolbar" style={{ gap: 3 }}>
                      <button type="button" className="btn btn-ghost btn-icon" disabled={idx === 0} onClick={() => move(idx, -1)}><ArrowUp size={13} /></button>
                      <button type="button" className="btn btn-ghost btn-icon" disabled={idx === rows.length - 1} onClick={() => move(idx, 1)}><ArrowDown size={13} /></button>
                    </div>
                  </td>
                  <td className="cell-main">{c.name}</td>
                  <td className="num">{num(c.product_count ?? c.productCount ?? 0)}</td>
                  <td><StockBadge count={c.stock_count ?? c.stockCount ?? 0} /></td>
                  <td className="cell-sub">{c.credential_requirement || 'none'}</td>
                  <td>{c.active ? <span className="badge badge-ok">Aktif</span> : <span className="badge">Nonaktif</span>}</td>
                  <td className="td-right">
                    <div className="td-actions">
                      <button type="button" className="btn btn-ghost btn-icon" onClick={() => setModal({ id: c.id, name: c.name, credential_requirement: c.credential_requirement || 'none', active: Boolean(c.active) })}>
                        <Pencil size={13} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-icon" onClick={() => setConfirmDel(c)}>
                        <Trash2 size={13} color="#fb7185" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty text="Belum ada kategori." />}

      {modal ? (
        <Modal
          title={modal.id ? 'Edit Kategori' : 'Tambah Kategori'}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setModal(null)}>Batal</button>
              <button type="submit" form="cat-form" className="btn btn-primary" disabled={busy}>{busy ? 'Menyimpan...' : 'Simpan'}</button>
            </>
          )}
        >
          <form id="cat-form" onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label>Nama Kategori *</label>
              <input className="input" required value={modal.name} onChange={(e) => setModal({ ...modal, name: e.target.value })} placeholder="Contoh: Streaming, Design, AI" />
            </div>
            <div className="field">
              <label>Kebutuhan Data Pembeli Setelah Bayar</label>
              <select className="input" value={modal.credential_requirement} onChange={(e) => setModal({ ...modal, credential_requirement: e.target.value })}>
                <option value="none">Tidak perlu (Langsung kirim stok)</option>
                <option value="email">Minta Email pembeli</option>
                <option value="email_password">Minta Email & Password pembeli</option>
              </select>
            </div>
            <label className="check-row">
              <input type="checkbox" checked={modal.active} onChange={(e) => setModal({ ...modal, active: e.target.checked })} />
              <span>Kategori aktif</span>
            </label>
          </form>
        </Modal>
      ) : null}

      {confirmDel ? (
        <ConfirmModal
          title="Hapus Kategori"
          message={confirmDel.needsReassign
            ? `Kategori "${confirmDel.name}" masih dipakai produk. Pindahkan produk ke kategori Lainnya lalu hapus kategori ini?`
            : `Hapus kategori "${confirmDel.name}"?`}
          confirmLabel={confirmDel.needsReassign ? 'Pindahkan & Hapus' : 'Hapus'}
          busy={busy}
          onConfirm={() => remove(Boolean(confirmDel.needsReassign))}
          onClose={() => setConfirmDel(null)}
        />
      ) : null}
    </div>
  );
}

/* ======================== PROMO (VOUCHER + FLASH SALE) ======================== */

function VouchersTab({ onToast }) {
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await api(`/api/vouchers?q=${encodeURIComponent(q)}&limit=100`);
      setRows(res.vouchers || []);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };
  useEffect(() => { load(); }, [q]);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        kode: modal.kode.trim(),
        potongan: Number(modal.potongan || 0),
        limit: Number(modal.limit || 0),
        produk: modal.produk.trim() || 'all',
        active: modal.active,
      };
      if (modal.id) {
        await api(`/api/vouchers/${modal.id}`, { method: 'PUT', body });
        onToast('Voucher diperbarui.');
      } else {
        await api('/api/vouchers', { method: 'POST', body });
        onToast('Voucher dibuat.');
      }
      setModal(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirmDel) return;
    setBusy(true);
    try {
      await api(`/api/vouchers/${confirmDel.id}`, { method: 'DELETE' });
      onToast(`Voucher "${confirmDel.kode}" dihapus.`);
      setConfirmDel(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="toolbar">
        <div className="search-box">
          <Search size={14} />
          <input className="input" placeholder="Cari kode voucher..." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="spacer" />
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setModal({ id: null, kode: '', potongan: '', limit: '50', produk: 'all', active: true })}
        >
          <Plus size={14} /> Buat Voucher
        </button>
      </div>

      {rows.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Kode</th>
                <th className="td-right">Potongan</th>
                <th className="td-right">Sisa Kuota</th>
                <th>Berlaku Untuk</th>
                <th>Status</th>
                <th className="td-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id}>
                  <td><CopyChip value={v.kode} /></td>
                  <td className="td-right num"><b>{idr(v.potongan)}</b></td>
                  <td className="td-right num">{num(v.limit_remaining ?? v.limit ?? 0)}</td>
                  <td className="cell-sub">{Array.isArray(v.produk) ? v.produk.join(', ') : (v.produk || 'all')}</td>
                  <td>{v.active ? <span className="badge badge-ok">Aktif</span> : <span className="badge">Nonaktif</span>}</td>
                  <td className="td-right">
                    <div className="td-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => setModal({
                          id: v.id,
                          kode: v.kode,
                          potongan: String(v.potongan),
                          limit: String(v.limit_remaining ?? v.limit ?? 0),
                          produk: Array.isArray(v.produk) ? v.produk.join(',') : (v.produk || 'all'),
                          active: Boolean(v.active),
                        })}
                      >
                        <Pencil size={13} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-icon" onClick={() => setConfirmDel(v)}>
                        <Trash2 size={13} color="#fb7185" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty text="Belum ada voucher diskon." />}

      {modal ? (
        <Modal
          title={modal.id ? 'Edit Voucher' : 'Buat Voucher Baru'}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setModal(null)}>Batal</button>
              <button type="submit" form="vch-form" className="btn btn-primary" disabled={busy}>{busy ? 'Menyimpan...' : 'Simpan'}</button>
            </>
          )}
        >
          <form id="vch-form" onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label>Kode Voucher *</label>
              <input className="input mono" required value={modal.kode} onChange={(e) => setModal({ ...modal, kode: e.target.value.toUpperCase() })} placeholder="HEMAT5K" />
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Potongan Harga (Rp) *</label>
                <input className="input" type="number" min="0" required value={modal.potongan} onChange={(e) => setModal({ ...modal, potongan: e.target.value })} />
              </div>
              <div className="field">
                <label>Sisa Limit Pakai *</label>
                <input className="input" type="number" min="0" required value={modal.limit} onChange={(e) => setModal({ ...modal, limit: e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label>Kode Produk (pisahkan koma, atau <code>all</code> untuk semua)</label>
              <input className="input mono" value={modal.produk} onChange={(e) => setModal({ ...modal, produk: e.target.value })} placeholder="all" />
            </div>
            <label className="check-row">
              <input type="checkbox" checked={modal.active} onChange={(e) => setModal({ ...modal, active: e.target.checked })} />
              <span>Voucher aktif</span>
            </label>
          </form>
        </Modal>
      ) : null}

      {confirmDel ? (
        <ConfirmModal
          title="Hapus Voucher"
          message={`Hapus voucher "${confirmDel.kode}"?`}
          confirmLabel="Hapus"
          busy={busy}
          onConfirm={remove}
          onClose={() => setConfirmDel(null)}
        />
      ) : null}
    </div>
  );
}

function FlashSalesTab({ onToast }) {
  const [sales, setSales] = useState([]);
  const [products, setProducts] = useState([]);
  const [saleModal, setSaleModal] = useState(null);
  const [itemModal, setItemModal] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [sRes, pRes] = await Promise.all([
        api('/api/flash-sales'),
        api('/api/products?limit=200&page=1'),
      ]);
      const baseSales = sRes.sales || [];
      const detailed = await Promise.all(
        baseSales.map((s) => api(`/api/flash-sales/${s.id}`).then((r) => r.sale).catch(() => ({ ...s, items: [] })))
      );
      setSales(detailed);
      setProducts(pRes.products || []);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };
  useEffect(() => { load(); }, []);

  const toLocal = (iso) => {
    if (!iso) return '';
    const d = new Date(String(iso).includes('T') ? iso : `${String(iso).replace(' ', 'T')}Z`);
    if (Number.isNaN(d.getTime())) return '';
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };

  const saveSale = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        title: saleModal.title.trim(),
        start_at: new Date(saleModal.start_at).toISOString(),
        end_at: new Date(saleModal.end_at).toISOString(),
        active: saleModal.active,
      };
      if (saleModal.id) {
        await api(`/api/flash-sales/${saleModal.id}`, { method: 'PUT', body });
        onToast('Flash sale diperbarui.');
      } else {
        await api('/api/flash-sales', { method: 'POST', body });
        onToast('Flash sale dibuat.');
      }
      setSaleModal(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveItem = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        product_id: Number(itemModal.product_id),
        sale_price: Number(itemModal.sale_price),
        quota_total: Number(itemModal.quota_total),
      };
      if (itemModal.id) {
        await api(`/api/flash-sale-items/${itemModal.id}`, { method: 'PUT', body });
        onToast('Item flash sale diperbarui.');
      } else {
        await api(`/api/flash-sales/${itemModal.flash_sale_id}/items`, { method: 'POST', body });
        onToast('Produk ditambahkan ke flash sale.');
      }
      setItemModal(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const adjustPool = async (itemId, mode, qty) => {
    try {
      await api(`/api/flash-sale-items/${itemId}/${mode}-stock`, { method: 'POST', body: { quantity: qty } });
      onToast(mode === 'allocate' ? `+${qty} stok dialokasikan.` : `${qty} stok dikembalikan.`);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    }
  };

  const remove = async () => {
    if (!confirmDel) return;
    setBusy(true);
    try {
      if (confirmDel.kind === 'sale') {
        await api(`/api/flash-sales/${confirmDel.id}`, { method: 'DELETE' });
        onToast('Flash sale dihapus.');
      } else {
        await api(`/api/flash-sale-items/${confirmDel.id}`, { method: 'DELETE' });
        onToast('Item flash sale dihapus.');
      }
      setConfirmDel(null);
      await load();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const nowLocal = toLocal(new Date().toISOString());
  const plus2h = toLocal(new Date(Date.now() + 2 * 3600 * 1000).toISOString());

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="toolbar">
        <span className="card-sub">Jadwalkan promo harga spesial dengan kuota terbatas.</span>
        <div className="spacer" />
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setSaleModal({ id: null, title: '', start_at: nowLocal, end_at: plus2h, active: true })}
        >
          <Plus size={14} /> Buat Flash Sale
        </button>
      </div>

      {sales.length ? sales.map((s) => (
        <div className="preview-box" key={s.id} style={{ gap: 10 }}>
          <div className="toolbar">
            <div>
              <div className="cell-main">{s.title} {s.active ? <span className="badge badge-ok">Aktif</span> : <span className="badge">Nonaktif</span>}</div>
              <div className="cell-sub">{fmtDate(s.start_at)} — {fmtDate(s.end_at)}</div>
            </div>
            <div className="spacer" />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setItemModal({ id: null, flash_sale_id: s.id, product_id: products[0]?.id || '', sale_price: '', quota_total: '5' })}
            >
              <Plus size={13} /> Tambah Produk
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setSaleModal({ id: s.id, title: s.title, start_at: toLocal(s.start_at), end_at: toLocal(s.end_at), active: Boolean(s.active) })}
            >
              <Pencil size={13} />
            </button>
            <button type="button" className="btn btn-ghost btn-icon" onClick={() => setConfirmDel({ kind: 'sale', id: s.id, label: s.title })}>
              <Trash2 size={13} color="#fb7185" />
            </button>
          </div>
          {s.items?.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produk</th>
                    <th className="td-right">Harga Promo</th>
                    <th>Terjual / Kuota</th>
                    <th>Stok Dialokasikan</th>
                    <th className="td-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {s.items.map((it) => (
                    <tr key={it.id}>
                      <td className="cell-main">{it.nama || `#${it.product_id}`}</td>
                      <td className="td-right num"><b>{idr(it.sale_price)}</b> <span className="cell-sub" style={{ textDecoration: 'line-through' }}>{idr(it.harga)}</span></td>
                      <td className="num">{it.quota_sold || 0} / {it.quota_total}</td>
                      <td>
                        <div className="toolbar" style={{ gap: 5 }}>
                          <span className="badge">{it.allocated_stock || 0} pcs</span>
                          <button type="button" className="btn btn-sm" onClick={() => adjustPool(it.id, 'allocate', 1)}>+1</button>
                          <button type="button" className="btn btn-sm" onClick={() => adjustPool(it.id, 'release', 1)}>−1</button>
                        </div>
                      </td>
                      <td className="td-right">
                        <div className="td-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => setItemModal({
                              id: it.id,
                              flash_sale_id: s.id,
                              product_id: it.product_id,
                              sale_price: String(it.sale_price),
                              quota_total: String(it.quota_total),
                            })}
                          >
                            <Pencil size={13} />
                          </button>
                          <button type="button" className="btn btn-ghost btn-icon" onClick={() => setConfirmDel({ kind: 'item', id: it.id, label: it.nama || 'item ini' })}>
                            <Trash2 size={13} color="#fb7185" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="hint">Belum ada produk di campaign ini.</div>}
        </div>
      )) : <Empty text="Belum ada campaign flash sale." />}

      {saleModal ? (
        <Modal
          title={saleModal.id ? 'Edit Flash Sale' : 'Buat Flash Sale'}
          onClose={() => setSaleModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setSaleModal(null)}>Batal</button>
              <button type="submit" form="fs-form" className="btn btn-primary" disabled={busy}>{busy ? 'Menyimpan...' : 'Simpan'}</button>
            </>
          )}
        >
          <form id="fs-form" onSubmit={saveSale} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label>Judul Campaign *</label>
              <input className="input" required value={saleModal.title} onChange={(e) => setSaleModal({ ...saleModal, title: e.target.value })} placeholder="Flash Sale Akhir Pekan" />
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Mulai *</label>
                <input className="input" type="datetime-local" required value={saleModal.start_at} onChange={(e) => setSaleModal({ ...saleModal, start_at: e.target.value })} />
              </div>
              <div className="field">
                <label>Selesai *</label>
                <input className="input" type="datetime-local" required value={saleModal.end_at} onChange={(e) => setSaleModal({ ...saleModal, end_at: e.target.value })} />
              </div>
            </div>
            <label className="check-row">
              <input type="checkbox" checked={saleModal.active} onChange={(e) => setSaleModal({ ...saleModal, active: e.target.checked })} />
              <span>Campaign aktif</span>
            </label>
          </form>
        </Modal>
      ) : null}

      {itemModal ? (
        <Modal
          title={itemModal.id ? 'Edit Item Flash Sale' : 'Tambah Produk ke Flash Sale'}
          onClose={() => setItemModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setItemModal(null)}>Batal</button>
              <button type="submit" form="fs-item-form" className="btn btn-primary" disabled={busy}>{busy ? 'Menyimpan...' : 'Simpan'}</button>
            </>
          )}
        >
          <form id="fs-item-form" onSubmit={saveItem} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label>Produk *</label>
              <select className="input" required disabled={Boolean(itemModal.id)} value={itemModal.product_id} onChange={(e) => setItemModal({ ...itemModal, product_id: e.target.value })}>
                <option value="">Pilih produk</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.nama} ({idr(p.harga)})</option>)}
              </select>
            </div>
            <div className="grid-2">
              <div className="field">
                <label>Harga Promo (Rp) *</label>
                <input className="input" type="number" min="0" required value={itemModal.sale_price} onChange={(e) => setItemModal({ ...itemModal, sale_price: e.target.value })} />
              </div>
              <div className="field">
                <label>Kuota *</label>
                <input className="input" type="number" min="1" required value={itemModal.quota_total} onChange={(e) => setItemModal({ ...itemModal, quota_total: e.target.value })} />
              </div>
            </div>
          </form>
        </Modal>
      ) : null}

      {confirmDel ? (
        <ConfirmModal
          title="Hapus"
          message={`Yakin ingin menghapus "${confirmDel.label}"?`}
          confirmLabel="Hapus"
          busy={busy}
          onConfirm={remove}
          onClose={() => setConfirmDel(null)}
        />
      ) : null}
    </div>
  );
}

export function PromoView({ onToast }) {
  const [tab, setTab] = useState('vouchers');
  return (
    <div className="card">
      <div className="tabs">
        <button type="button" className={`tab${tab === 'vouchers' ? ' active' : ''}`} onClick={() => setTab('vouchers')}>Voucher Diskon</button>
        <button type="button" className={`tab${tab === 'flash' ? ' active' : ''}`} onClick={() => setTab('flash')}>Flash Sale</button>
      </div>
      {tab === 'vouchers' ? <VouchersTab onToast={onToast} /> : <FlashSalesTab onToast={onToast} />}
    </div>
  );
}
