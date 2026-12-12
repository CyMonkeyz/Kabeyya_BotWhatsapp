import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Bell, Check, Layers, Package, RefreshCw, Search,
  Upload, Wallet, Zap, ArrowRight, Receipt, CreditCard,
} from 'lucide-react';
import { api, fmtDate, idr, num } from '../api';
import { CopyChip, Empty, StockBadge } from '../components';

export function DashboardView({ stats, payment, onRefresh, onOpenRestock, onNavigate }) {
  const s = stats || {};
  const maxMonth = Math.max(1, ...(s.monthlyRevenue || []).map((m) => Number(m.omzet || 0)));
  const maxPay = Math.max(1, ...(s.paymentBreakdown || []).map((p) => Number(p.omzet || 0)));
  const pendingTotal = Number(s.pendingOrdersCount || 0) + Number(s.pendingTopupsCount || 0);
  const shomerchOk = Boolean(payment?.configured && payment?.ping?.plan_active);

  return (
    <>
      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><span>Omzet Total</span><Wallet size={14} /></div>
          <div className="kpi-val">{idr(s.omzet)}</div>
          <div className="kpi-meta">Bulan ini: {idr(s.monthOmzet)} · Hari ini: {idr(s.todayOmzet)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Total Transaksi</span><Receipt size={14} /></div>
          <div className="kpi-val">{num(s.transactionCount)}</div>
          <div className="kpi-meta">Bulan ini: {num(s.monthTransactions)} · Hari ini: {num(s.todayTransactions)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Stok Tersedia</span><Package size={14} /></div>
          <div className="kpi-val">{num(s.stockCount)} <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>pcs</span></div>
          <div className="kpi-meta">{num(s.activeProductCount)}/{num(s.productCount)} produk aktif · {num(s.soldStockCount)} terjual</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>User & Saldo Beredar</span><Layers size={14} /></div>
          <div className="kpi-val">{idr(s.totalUserSaldo)}</div>
          <div className="kpi-meta">{num(s.userCount)} user · {num(s.verifiedUserCount)} terverifikasi</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Payment SHOMERCH</span><CreditCard size={14} /></div>
          <div className="kpi-val" style={{ fontSize: 16, marginTop: 2 }}>
            {payment ? (
              shomerchOk
                ? <span className="badge badge-ok"><span className="dot" /> Online · Aktif</span>
                : <span className="badge badge-danger"><span className="dot" /> {payment.configured ? 'Perlu Cek' : 'Belum Diset'}</span>
            ) : <span className="badge">Memeriksa...</span>}
          </div>
          <div className="kpi-meta">
            {pendingTotal > 0 ? `${pendingTotal} tagihan QRIS menunggu bayar` : 'Tidak ada tagihan pending'}
          </div>
        </div>
      </div>

      {Number(s.openManualReviewsCount || 0) > 0 ? (
        <div className="card" style={{ borderColor: '#f59e0b', display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px' }}>
          <AlertTriangle size={18} color="#f59e0b" />
          <div style={{ flex: 1 }}>
            <div className="cell-main">Ada {num(s.openManualReviewsCount)} Tinjauan Pembayaran Manual</div>
            <div className="cell-sub">Pembayaran terlambat / gagal kirim tercatat aman tanpa auto-refund. Segera cek & selesaikan.</div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('system', 'payment')}>
            Tinjau Sekarang <ArrowRight size={13} />
          </button>
        </div>
      ) : null}

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <div>
              <h2 className="card-title"><AlertTriangle size={15} color="#f59e0b" /> Stok Menipis & Habis</h2>
              <p className="card-sub">Produk aktif dengan stok ≤ 3 pcs, diurutkan paling urgent.</p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenRestock(s.lowStock?.[0]?.id || null)}>
              <Zap size={13} /> Bulk Restock
            </button>
          </div>
          {s.lowStock?.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produk</th>
                    <th>Stok</th>
                    <th>Waitlist</th>
                    <th className="td-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {s.lowStock.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <div className="cell-main">{p.nama}</div>
                        <div className="cell-sub">{p.category} · <code>{p.kode}</code></div>
                      </td>
                      <td><StockBadge count={p.stok} /></td>
                      <td>
                        {p.waitlistCount > 0
                          ? <span className="badge badge-accent"><Bell size={11} /> {p.waitlistCount}</span>
                          : <span className="cell-sub">-</span>}
                      </td>
                      <td className="td-right">
                        <button type="button" className="btn btn-sm" onClick={() => onOpenRestock(p.id)}>
                          Restock <ArrowRight size={12} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty text="Semua produk aktif punya stok aman (> 3 pcs)." />}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <div>
              <h2 className="card-title">Pendapatan 6 Bulan Terakhir</h2>
              <p className="card-sub">Ringkasan omzet dan metode pembayaran.</p>
            </div>
            <button type="button" className="btn btn-sm" onClick={onRefresh}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          {s.monthlyRevenue?.length ? (
            <div className="bar-list">
              {s.monthlyRevenue.map((row) => (
                <div className="bar-item" key={row.month}>
                  <div className="bar-top">
                    <span className="mono">{row.month}</span>
                    <span className="num"><b>{idr(row.omzet)}</b> <span className="cell-sub">({row.count} trx)</span></span>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${Math.max(4, Math.round((Number(row.omzet || 0) / maxMonth) * 100))}%` }} />
                  </div>
                </div>
              ))}
            </div>
          ) : <Empty text="Belum ada transaksi tercatat." />}

          {s.paymentBreakdown?.length ? (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div className="card-sub" style={{ marginBottom: 8, fontWeight: 600 }}>Metode Pembayaran</div>
              <div className="bar-list">
                {s.paymentBreakdown.map((row) => (
                  <div className="bar-item" key={row.payment || 'other'}>
                    <div className="bar-top">
                      <span>{String(row.payment || 'Lainnya').toUpperCase()}</span>
                      <span className="num"><b>{idr(row.omzet)}</b> <span className="cell-sub">({row.count}x)</span></span>
                    </div>
                    <div className="bar-track">
                      <div className="bar-fill ok" style={{ width: `${Math.max(4, Math.round((Number(row.omzet || 0) / maxPay) * 100))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">Transaksi Terbaru</h2>
            <p className="card-sub">6 transaksi terakhir yang berhasil diproses bot WhatsApp.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('transactions')}>
            Lihat Semua <ArrowRight size={13} />
          </button>
        </div>
        {s.recentTransactions?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>TRX ID</th>
                  <th>Pembeli</th>
                  <th>Produk</th>
                  <th>Metode</th>
                  <th className="td-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {s.recentTransactions.map((t) => (
                  <tr key={t.id}>
                    <td className="cell-sub" style={{ whiteSpace: 'nowrap' }}>{fmtDate(t.tanggal)}</td>
                    <td><CopyChip value={t.trxid} /></td>
                    <td>
                      <div className="cell-main">{t.first_name || t.username || `User ${t.whatsapp_id}`}</div>
                      <div className="cell-sub mono">{t.whatsapp_id}</div>
                    </td>
                    <td>{t.nama} <span className="cell-sub">×{t.jumlah}</span></td>
                    <td><span className="badge">{String(t.payment || '-').toUpperCase()}</span></td>
                    <td className="td-right num"><b>{idr(t.harga)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty text="Belum ada transaksi." />}
      </div>
    </>
  );
}

export function BulkRestockView({ initialProductId = null, onToast, onChanged }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('low');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(initialProductId);
  const [text, setText] = useState('');
  const [notifyRestock, setNotifyRestock] = useState(true);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [sessionLog, setSessionLog] = useState([]);
  const fileRef = useRef(null);

  const loadProducts = async () => {
    setLoading(true);
    try {
      const res = await api('/api/products?limit=200&page=1');
      const list = res.products || [];
      setProducts(list);
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        if (initialProductId && list.some((p) => p.id === initialProductId)) return initialProductId;
        const firstUrgent = list.find((p) => p.active && Number(p.stok || 0) <= 3);
        return firstUrgent?.id || list[0]?.id || null;
      });
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadProducts(); }, []);
  useEffect(() => {
    if (initialProductId) {
      setSelectedId(initialProductId);
      setFilter('all');
    }
  }, [initialProductId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => {
        if (filter === 'empty' && Number(p.stok || 0) > 0) return false;
        if (filter === 'low' && Number(p.stok || 0) > 3) return false;
        if (filter === 'waitlist' && Number(p.waitlistCount || 0) <= 0) return false;
        if (q && !(`${p.nama} ${p.kode} ${p.category}`).toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => Number(a.stok || 0) - Number(b.stok || 0) || Number(b.waitlistCount || 0) - Number(a.waitlistCount || 0));
  }, [products, filter, search]);

  const selected = useMemo(() => products.find((p) => p.id === selectedId) || null, [products, selectedId]);

  const rawStats = useMemo(() => {
    const lines = text.split(/\r?\n/);
    const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
    const unique = new Set(nonEmpty);
    return {
      nonEmpty: nonEmpty.length,
      localDupes: nonEmpty.length - unique.size,
      empty: text.trim() ? lines.length - nonEmpty.length : 0,
    };
  }, [text]);

  const selectProduct = (id) => {
    setSelectedId(id);
    setPreview(null);
  };

  const importFile = (file) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return onToast('File maksimal 2 MB.', 'err');
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '').replace(/^\uFEFF/, '');
      const cleanLines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!cleanLines.length) return onToast('File kosong atau tidak berisi baris stok.', 'err');
      setText((prev) => (prev.trim() ? `${prev.trim()}\n${cleanLines.join('\n')}` : cleanLines.join('\n')));
      setPreview(null);
      onToast(`${cleanLines.length} baris dimuat dari ${file.name}.`);
    };
    reader.readAsText(file, 'utf-8');
  };

  const runPreview = async () => {
    if (!selected) return;
    if (!rawStats.nonEmpty) return onToast('Isi minimal 1 baris stok dulu.', 'err');
    setBusy(true);
    try {
      const res = await api(`/api/products/${selected.id}/stock/preview`, {
        method: 'POST',
        body: { text },
      });
      setPreview(res.preview);
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!selected) return;
    if (!rawStats.nonEmpty) return onToast('Isi minimal 1 baris stok dulu.', 'err');
    setBusy(true);
    try {
      const res = await api(`/api/products/${selected.id}/stock/bulk-add`, {
        method: 'POST',
        body: { text, notifyRestock },
      });
      const skipped = Number(res.duplicate || 0) + Number(res.alreadyExists || 0);
      const notes = [`+${res.added} stok masuk`];
      if (skipped) notes.push(`${skipped} duplikat/sudah ada dilewati`);
      if (res.groupNotified) notes.push(`${res.groupNotified} grup WA diinfo`);
      if (res.waitlistNotified) notes.push(`${res.waitlistNotified} CP waitlist di-chat${res.waitlistQueued ? ' (antrean)' : ''}`);
      onToast(`${selected.nama}: ${notes.join(' · ')}`, res.added > 0 ? 'ok' : 'err');
      setSessionLog((prev) => [{
        id: Date.now(),
        product: selected.nama,
        kode: selected.kode,
        added: Number(res.added || 0),
        skipped,
        groups: Number(res.groupNotified || 0),
        waitlist: Number(res.waitlistNotified || 0),
      }, ...prev.slice(0, 7)]);
      setText('');
      setPreview(null);
      await loadProducts();
      onChanged?.();
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const nextLowProduct = useMemo(
    () => products.find((p) => p.id !== selectedId && p.active && Number(p.stok || 0) <= 3) || null,
    [products, selectedId]
  );

  const counts = useMemo(() => ({
    empty: products.filter((p) => Number(p.stok || 0) <= 0).length,
    low: products.filter((p) => Number(p.stok || 0) <= 3).length,
    waitlist: products.filter((p) => Number(p.waitlistCount || 0) > 0).length,
    all: products.length,
  }), [products]);

  return (
    <div className="grid-split">
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2 className="card-title">Pilih Produk</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={loadProducts} disabled={loading}>
            <RefreshCw size={13} />
          </button>
        </div>
        <div className="search-box" style={{ maxWidth: 'none' }}>
          <Search size={14} />
          <input className="input" placeholder="Cari nama, kode, kategori..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="pills">
          <button type="button" className={`pill${filter === 'low' ? ' active' : ''}`} onClick={() => setFilter('low')}>Menipis ({counts.low})</button>
          <button type="button" className={`pill${filter === 'empty' ? ' active' : ''}`} onClick={() => setFilter('empty')}>Habis ({counts.empty})</button>
          <button type="button" className={`pill${filter === 'waitlist' ? ' active' : ''}`} onClick={() => setFilter('waitlist')}>Waitlist ({counts.waitlist})</button>
          <button type="button" className={`pill${filter === 'all' ? ' active' : ''}`} onClick={() => setFilter('all')}>Semua ({counts.all})</button>
        </div>
        <div className="product-list">
          {filtered.length ? filtered.map((p) => (
            <button
              type="button"
              key={p.id}
              className={`product-pick${p.id === selectedId ? ' active' : ''}`}
              onClick={() => selectProduct(p.id)}
            >
              <div style={{ minWidth: 0 }}>
                <div className="cell-main" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.nama}</div>
                <div className="cell-sub">{p.category} · {idr(p.harga)}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                {p.waitlistCount > 0 ? <span className="badge badge-accent"><Bell size={10} /> {p.waitlistCount}</span> : null}
                <StockBadge count={p.stok} />
              </div>
            </button>
          )) : <Empty text="Tidak ada produk di filter ini." />}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {selected ? (
            <>
              <div className="card-head" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title">{selected.nama} <span className="badge">{selected.kode}</span></h2>
                  <p className="card-sub">
                    Kategori <b>{selected.category}</b> · Harga <b>{idr(selected.harga)}</b> · Stok sekarang: <b>{num(selected.stok)} pcs</b>
                    {selected.waitlistCount > 0 ? ` · ${selected.waitlistCount} user menunggu restock` : ''}
                  </p>
                </div>
                {nextLowProduct ? (
                  <button type="button" className="btn btn-sm" onClick={() => selectProduct(nextLowProduct.id)}>
                    Produk Menipis Berikutnya <ArrowRight size={13} />
                  </button>
                ) : null}
              </div>

              <div
                className={`dropzone${dragging ? ' drag' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  importFile(e.dataTransfer?.files?.[0]);
                }}
              >
                <div className="toolbar" style={{ marginBottom: 8 }}>
                  <span className="hint">Format restock tetap <code>email:password</code> (1 item per baris), atau tarik file <code>.txt</code> / <code>.csv</code> ke sini.</span>
                  <div className="spacer" />
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".txt,.csv,text/plain,text/csv"
                    style={{ display: 'none' }}
                    onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ''; }}
                  />
                  <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()}>
                    <Upload size={13} /> Upload .txt / .csv
                  </button>
                  {text ? (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setText(''); setPreview(null); }}>
                      Bersihkan
                    </button>
                  ) : null}
                </div>
                <textarea
                  className="input mono"
                  rows={10}
                  placeholder={'email1@domain.com:pass123\nemail2@domain.com:pass456\n...'}
                  value={text}
                  onChange={(e) => { setText(e.target.value); setPreview(null); }}
                />
                <div className="toolbar" style={{ marginTop: 8 }}>
                  <span className="badge">{rawStats.nonEmpty} baris siap</span>
                  {rawStats.localDupes > 0 ? <span className="badge badge-warn">{rawStats.localDupes} duplikat di teks</span> : null}
                  {rawStats.empty > 0 ? <span className="badge">{rawStats.empty} baris kosong</span> : null}
                </div>
              </div>

              {preview ? (
                <div className="preview-box">
                  <div className="stat-row">
                    <span className="badge badge-ok"><Check size={12} /> Akan Ditambah: {preview.validCount}</span>
                    <span className="badge badge-warn">Duplikat di Teks: {preview.duplicate}</span>
                    <span className="badge badge-warn">Sudah Ada di DB: {preview.alreadyExists}</span>
                    <span className="badge">Baris Kosong: {preview.empty}</span>
                  </div>
                  {preview.sample?.length ? (
                    <div className="cell-sub mono" style={{ whiteSpace: 'pre-wrap' }}>
                      Contoh baris valid:{'\n'}{preview.sample.slice(0, 4).join('\n')}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <label className="check-row" style={{ padding: '4px 0' }}>
                <input
                  type="checkbox"
                  checked={notifyRestock}
                  onChange={(e) => setNotifyRestock(e.target.checked)}
                />
                <span>
                  <Bell size={12} style={{ verticalAlign: -2 }} /> Beri tahu restock ke <b>Grup WA Resmi</b> & <b>CP user waitlist</b>
                  {selected.waitlistCount > 0 ? ` (${selected.waitlistCount} menunggu)` : ''}
                </span>
              </label>

              <div className="toolbar" style={{ paddingTop: 4 }}>
                <div className="spacer" />
                <button type="button" className="btn" onClick={runPreview} disabled={busy || !rawStats.nonEmpty}>
                  Preview Validasi
                </button>
                <button type="button" className="btn btn-primary" onClick={runCommit} disabled={busy || !rawStats.nonEmpty}>
                  <Zap size={14} /> {busy ? 'Menyimpan...' : `Simpan ${preview ? preview.validCount : rawStats.nonEmpty} Stok`}
                </button>
              </div>
            </>
          ) : <Empty text="Pilih produk di sebelah kiri untuk mulai Bulk Restock." />}
        </div>

        {sessionLog.length ? (
          <div className="card">
            <div className="card-head" style={{ marginBottom: 8 }}>
              <h3 className="card-title">Riwayat Restock Sesi Ini</h3>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Produk</th>
                    <th>Masuk</th>
                    <th>Duplikat</th>
                    <th>Notifikasi WA</th>
                  </tr>
                </thead>
                <tbody>
                  {sessionLog.map((entry) => (
                    <tr key={entry.id}>
                      <td><b>{entry.product}</b> <span className="cell-sub mono">{entry.kode}</span></td>
                      <td><span className="badge badge-ok">+{entry.added}</span></td>
                      <td className="cell-sub">{entry.skipped}</td>
                      <td className="cell-sub">
                        {entry.groups > 0 || entry.waitlist > 0
                          ? `${entry.groups > 0 ? `${entry.groups} grup` : ''}${entry.groups > 0 && entry.waitlist > 0 ? ' · ' : ''}${entry.waitlist > 0 ? `${entry.waitlist} CP` : ''}`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
