import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database, Download, Receipt, RefreshCw, Search, ShieldCheck,
  Upload, Wallet, X,
} from 'lucide-react';
import { api, fmtBytes, fmtDate, idr, num } from '../api';
import { CopyChip, Empty, Modal, Pager } from '../components';

/* ======================== USERS & SALDO ======================== */

export function UsersView({ onToast, onChanged, onInspectUserTx }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('newest');
  const [verifiedFilter, setVerifiedFilter] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ users: [], total: 0, totalPages: 1, summary: {} });
  const [saldoModal, setSaldoModal] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async (p = page) => {
    try {
      const qs = new URLSearchParams({ q, sort, page: String(p), limit: '25' });
      if (verifiedFilter !== '') qs.set('verified', verifiedFilter);
      const res = await api(`/api/users?${qs}`);
      setData(res);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  useEffect(() => { setPage(1); load(1); }, [q, sort, verifiedFilter]);
  useEffect(() => { load(page); }, [page]);

  const toggleVerify = async (u) => {
    const nextVal = !Boolean(u.verified);
    setBusy(true);
    try {
      await api(`/api/users/${encodeURIComponent(u.whatsapp_id)}/verify`, {
        method: 'POST',
        body: { verified: nextVal },
      });
      onToast(`${u.first_name || u.whatsapp_id}: ${nextVal ? 'Diverifikasi manual' : 'Verifikasi direset'}.`);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const previewSaldo = useMemo(() => {
    if (!saldoModal) return 0;
    const cur = Number(saldoModal.user.saldo || 0);
    const amt = Math.max(0, Number(saldoModal.amount || 0));
    if (saldoModal.mode === 'set') return amt;
    if (saldoModal.mode === 'sub') return Math.max(0, cur - amt);
    return cur + amt;
  }, [saldoModal]);

  const submitSaldo = async (e) => {
    e.preventDefault();
    const amt = Number(saldoModal.amount || 0);
    if (!Number.isFinite(amt) || amt < 0 || (saldoModal.mode !== 'set' && amt === 0)) {
      return onToast('Masukkan nominal yang valid.', 'err');
    }
    if (!saldoModal.reason.trim()) return onToast('Alasan perubahan saldo wajib diisi.', 'err');
    setBusy(true);
    try {
      const signedAmount = saldoModal.mode === 'sub' ? -Math.abs(amt) : Math.abs(amt);
      await api(`/api/users/${encodeURIComponent(saldoModal.user.whatsapp_id)}/saldo`, {
        method: 'POST',
        body: {
          mode: saldoModal.mode === 'set' ? 'set' : 'adjust',
          amount: signedAmount,
          reason: saldoModal.reason.trim(),
        },
      });
      onToast(`Saldo user ${saldoModal.user.whatsapp_id} diperbarui menjadi ${idr(previewSaldo)}.`);
      setSaldoModal(null);
      await load();
      onChanged?.();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const sum = data.summary || {};
  return (
    <>
      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><span>User Terfilter</span></div>
          <div className="kpi-val">{num(sum.totalUsers ?? data.total)}</div>
          <div className="kpi-meta">{num(sum.verifiedUsers)} terverifikasi</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Total Saldo Beredar</span><Wallet size={14} /></div>
          <div className="kpi-val">{idr(sum.totalSaldo)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Akumulasi Belanja</span></div>
          <div className="kpi-val">{idr(sum.totalSpend)}</div>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="toolbar">
          <div className="search-box">
            <Search size={14} />
            <input className="input" placeholder="Cari No. WhatsApp atau nama..." value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="pills">
            {[['', 'Semua'], ['1', 'Terverifikasi'], ['0', 'Belum']].map(([val, lbl]) => (
              <button
                type="button"
                key={val}
                className={`pill${verifiedFilter === val ? ' active' : ''}`}
                onClick={() => setVerifiedFilter(val)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <select className="input input-sm" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Urutkan: Terbaru</option>
            <option value="saldo_desc">Urutkan: Saldo Terbesar</option>
            <option value="spend_desc">Urutkan: Belanja Terbanyak</option>
          </select>
          <div className="spacer" />
          <button type="button" className="btn btn-sm" onClick={() => load()}><RefreshCw size={13} /> Refresh</button>
        </div>

        {data.users?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>WhatsApp ID</th>
                  <th>Verifikasi</th>
                  <th className="td-right">Saldo</th>
                  <th className="td-right">Transaksi</th>
                  <th className="td-right">Total Belanja</th>
                  <th className="td-right">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.id || u.whatsapp_id}>
                    <td>
                      <div className="cell-main">{u.first_name || 'Pengguna WA'}</div>
                      <div className="cell-sub">{u.jid || u.whatsapp_id}</div>
                    </td>
                    <td><CopyChip value={String(u.whatsapp_id)} /></td>
                    <td>
                      {u.verified
                        ? <span className="badge badge-ok">Terverifikasi</span>
                        : <span className="badge badge-warn">Belum</span>}
                    </td>
                    <td className="td-right num"><b>{idr(u.saldo)}</b></td>
                    <td className="td-right num">{num(u.trx_count)}</td>
                    <td className="td-right num">{idr(u.total_spend)}</td>
                    <td className="td-right">
                      <div className="td-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => toggleVerify(u)}
                          title={u.verified ? 'Reset verifikasi user ini' : 'Verifikasi manual user ini'}
                        >
                          <ShieldCheck size={13} /> {u.verified ? 'Reset' : 'Verifikasi'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => setSaldoModal({ user: u, mode: 'add', amount: '', reason: '' })}
                        >
                          <Wallet size={13} /> Atur Saldo
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Lihat riwayat transaksi user ini"
                          onClick={() => onInspectUserTx(String(u.whatsapp_id))}
                        >
                          <Receipt size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty text="Tidak ada user yang ditemukan." />}
        <Pager page={data.page || page} totalPages={data.totalPages || 1} total={data.total || 0} onPage={setPage} />
      </div>

      {saldoModal ? (
        <Modal
          title={`Atur Saldo · ${saldoModal.user.first_name || saldoModal.user.whatsapp_id}`}
          onClose={() => setSaldoModal(null)}
          footer={(
            <>
              <button type="button" className="btn" onClick={() => setSaldoModal(null)}>Batal</button>
              <button type="submit" form="saldo-form" className="btn btn-primary" disabled={busy}>
                {busy ? 'Menyimpan...' : 'Simpan Saldo'}
              </button>
            </>
          )}
        >
          <form id="saldo-form" onSubmit={submitSaldo} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="preview-box">
              <div className="toolbar">
                <span className="cell-sub">Saldo Saat Ini: <b>{idr(saldoModal.user.saldo)}</b></span>
                <div className="spacer" />
                <span className="badge badge-ok">Saldo Akhir: {idr(previewSaldo)}</span>
              </div>
            </div>
            <div className="pills">
              {[
                ['add', '+ Tambah Saldo'],
                ['sub', '− Kurangi Saldo'],
                ['set', '= Set Nominal'],
              ].map(([m, lbl]) => (
                <button
                  type="button"
                  key={m}
                  className={`pill${saldoModal.mode === m ? ' active' : ''}`}
                  onClick={() => setSaldoModal({ ...saldoModal, mode: m })}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="field">
              <label>Nominal (Rp) *</label>
              <input
                className="input"
                type="number"
                min="0"
                required
                autoFocus
                placeholder="Contoh: 25000"
                value={saldoModal.amount}
                onChange={(e) => setSaldoModal({ ...saldoModal, amount: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Alasan / Catatan Audit *</label>
              <input
                className="input"
                required
                placeholder="Contoh: Refund manual, bonus reseller, koreksi top up"
                value={saldoModal.reason}
                onChange={(e) => setSaldoModal({ ...saldoModal, reason: e.target.value })}
              />
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}

/* ======================== TRANSACTIONS ======================== */

export function TransactionsView({ initialWhatsappId = '', onClearWhatsappId, onToast }) {
  const [q, setQ] = useState('');
  const [payment, setPayment] = useState('');
  const [month, setMonth] = useState('');
  const [whatsappId, setWhatsappId] = useState(initialWhatsappId);
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ transactions: [], total: 0, totalPages: 1, summary: {} });

  useEffect(() => { setWhatsappId(initialWhatsappId || ''); }, [initialWhatsappId]);

  const queryParams = useMemo(() => {
    const qs = new URLSearchParams({ page: String(page), limit: '40' });
    if (q.trim()) qs.set('q', q.trim());
    if (payment) qs.set('payment', payment);
    if (month) qs.set('month', month);
    if (whatsappId) qs.set('whatsapp_id', whatsappId);
    return qs;
  }, [q, payment, month, whatsappId, page]);

  const load = async () => {
    try {
      const res = await api(`/api/transactions?${queryParams}`);
      setData(res);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  useEffect(() => { load(); }, [queryParams]);

  const sum = data.summary || {};
  const thisMonth = new Date().toISOString().slice(0, 7);

  return (
    <>
      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label"><span>Transaksi Terfilter</span></div>
          <div className="kpi-val">{num(sum.count ?? data.total)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Omzet Terfilter</span></div>
          <div className="kpi-val">{idr(sum.totalOmzet)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Via QRIS</span></div>
          <div className="kpi-val">{idr(sum.qrisOmzet)}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label"><span>Via Saldo</span></div>
          <div className="kpi-val">{idr(sum.saldoOmzet)}</div>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="toolbar">
          <div className="search-box">
            <Search size={14} />
            <input
              className="input"
              placeholder="Cari TRX ID, produk, nama, No. WA..."
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(1); }}
            />
          </div>
          <select className="input input-sm" value={payment} onChange={(e) => { setPayment(e.target.value); setPage(1); }}>
            <option value="">Semua Metode</option>
            <option value="qris">QRIS</option>
            <option value="saldo">Saldo</option>
            <option value="topup">Top Up</option>
          </select>
          <input
            className="input input-sm"
            type="month"
            value={month}
            onChange={(e) => { setMonth(e.target.value); setPage(1); }}
            title="Filter bulan (kosongkan untuk semua waktu)"
          />
          {month ? (
            <button type="button" className="btn btn-sm" onClick={() => { setMonth(''); setPage(1); }}>Semua Waktu</button>
          ) : (
            <button type="button" className="btn btn-sm" onClick={() => { setMonth(thisMonth); setPage(1); }}>Bulan Ini</button>
          )}
          {whatsappId ? (
            <button
              type="button"
              className="badge badge-accent"
              style={{ cursor: 'pointer' }}
              onClick={() => { setWhatsappId(''); onClearWhatsappId?.(); setPage(1); }}
            >
              User: {whatsappId} <X size={11} />
            </button>
          ) : null}
          <div className="spacer" />
          <a className="btn btn-sm" href={`/api/transactions/export.csv?${queryParams}`}>
            <Download size={13} /> Export CSV
          </a>
        </div>

        {data.transactions?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>TRX ID</th>
                  <th>Pembeli</th>
                  <th>Produk</th>
                  <th className="td-right">Total</th>
                  <th>Metode</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.transactions.map((t) => (
                  <tr key={t.id}>
                    <td className="cell-sub" style={{ whiteSpace: 'nowrap' }}>{fmtDate(t.tanggal)}</td>
                    <td><CopyChip value={t.trxid} /></td>
                    <td>
                      <div className="cell-main">{t.first_name || t.username || 'Pengguna WA'}</div>
                      <div className="cell-sub mono">{t.whatsapp_id}</div>
                    </td>
                    <td>
                      <div className="cell-main">{t.nama} <span className="cell-sub">×{t.jumlah}</span></div>
                      <div className="cell-sub mono">{t.kode}</div>
                    </td>
                    <td className="td-right num"><b>{idr(t.harga)}</b></td>
                    <td><span className="badge">{String(t.payment || '-').toUpperCase()}</span></td>
                    <td><span className="badge badge-ok">{t.status || 'success'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty text="Belum ada transaksi untuk filter ini." />}
        <Pager page={data.page || page} totalPages={data.totalPages || 1} total={data.total || 0} onPage={setPage} />
      </div>
    </>
  );
}

/* ======================== DATABASE, PAYMENT, & SETTINGS ======================== */

const SETTING_GROUPS = [
  {
    title: 'Identitas & Grup WhatsApp',
    fields: [
      { key: 'BOT_NAME', label: 'Nama Toko / Bot' },
      { key: 'WA_GROUP_INVITE_URL', label: 'Link Invite Grup Resmi Toko (https://chat.whatsapp.com/...)' },
      {
        key: 'WA_GROUP_MODE',
        label: 'Mode Grup Belanja',
        type: 'select',
        options: [
          ['allowlist', 'Allowlist (Hanya grup yang diaktifkan — Disarankan)'],
          ['all', 'Semua Grup (kecuali Log & Testimoni)'],
          ['off', 'Nonaktif (Belanja lewat DM saja)'],
        ],
      },
      { key: 'WA_LOG_GROUP', label: 'Grup WA Log Transaksi (JID ...@g.us, ketik /getid di grup)' },
      { key: 'WA_TESTIMONI_GROUP', label: 'Grup WA Testimoni (opsional, kosong = kirim ke Grup Resmi)' },
      { key: 'CUSTOMER_SERVICE', label: 'Teks Kontak CS / Admin' },
      { key: 'OWNER_CONTACT_URL', label: 'Link Hubungi Admin (https://wa.me/62...)' },
      { key: 'CHANNEL_STORE', label: 'Info Saluran / Sosial Media Toko (opsional)', type: 'textarea' },
      { key: 'ADMIN_WEB_URL', label: 'URL Publik Web Admin (untuk Webhook SHOMERCH)' },
    ],
  },
  {
    title: 'Keamanan Akses Member & Maintenance',
    fields: [
      { key: 'WA_REQUIRE_GROUP_MEMBER', label: 'Wajib Member Grup Resmi (non-member diarahkan gabung grup dulu)', type: 'bool' },
      { key: 'WA_REQUIRE_VERIFICATION', label: 'Wajib Verifikasi Matematika 1x di CP (pendataan & anti-bot)', type: 'bool' },
      { key: 'MAINTENANCE_MODE', label: 'Aktifkan Mode Maintenance (hanya owner bisa akses)', type: 'bool' },
      { key: 'MAINTENANCE_MESSAGE', label: 'Pesan Maintenance', type: 'textarea' },
    ],
  },
  {
    title: 'Teks Bot Utama',
    fields: [
      { key: 'BOT_START_TEMPLATE', label: 'Catatan Tambahan di Menu Utama (opsional)', type: 'textarea' },
      { key: 'PRODUCT_CATEGORY_CAPTION', label: 'Catatan Bawah Daftar Kategori' },
      { key: 'BOT_ACCOUNT_TEMPLATE', label: 'Teks Ajakan Top Up di Dompet' },
      { key: 'BOT_PAYMENT_QRIS_TEXT', label: 'Petunjuk Bayar QRIS' },
      { key: 'BOT_PAYMENT_SALDO_TEXT', label: 'Petunjuk Bayar Saldo' },
      { key: 'BOT_DELIVERY_TERMS', label: 'S&K Default Pengiriman Produk', type: 'textarea' },
      { key: 'BOT_ERROR_GENERAL', label: 'Pesan Kendala Umum', type: 'textarea' },
    ],
  },
];

export function SystemView({ initialTab = 'db', payment, onRefreshPayment, onChanged, onToast }) {
  const [tab, setTab] = useState(initialTab);
  const [dbInfo, setDbInfo] = useState(null);
  const [settings, setSettings] = useState({});
  const [groups, setGroups] = useState([]);
  const [newGroupJid, setNewGroupJid] = useState('');
  const [reviews, setReviews] = useState([]);
  const [reviewStatus, setReviewStatus] = useState('open');
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);
  const imgRef = useRef(null);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const loadDb = async () => {
    try {
      const res = await api('/api/database/overview');
      setDbInfo(res);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  const loadSettings = async () => {
    try {
      const [sRes, gRes] = await Promise.all([api('/api/settings'), api('/api/groups')]);
      setSettings(sRes.settings || {});
      setGroups(gRes.groups || []);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  const loadReviews = async (st = reviewStatus) => {
    try {
      const res = await api(`/api/payment/reviews?status=${encodeURIComponent(st)}`);
      setReviews(res.reviews || []);
    } catch (e) {
      onToast(e.message, 'err');
    }
  };

  useEffect(() => {
    if (tab === 'db') loadDb();
    if (tab === 'settings') loadSettings();
    if (tab === 'payment') {
      onRefreshPayment?.();
      loadReviews(reviewStatus);
    }
  }, [tab, reviewStatus]);

  const runBackup = async () => {
    setBusy(true);
    try {
      const res = await api('/api/backup', { method: 'POST' });
      onToast(`Backup tersimpan: ${res.file}`);
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const pingPayment = async () => {
    setBusy(true);
    try {
      await api('/api/payment/ping', { method: 'POST' });
      await onRefreshPayment?.();
      onToast('Koneksi SHOMERCH berhasil dicek.');
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const resolveReview = async (trxid) => {
    setBusy(true);
    try {
      await api(`/api/payment/reviews/${encodeURIComponent(trxid)}/resolve`, { method: 'POST' });
      onToast(`Tinjauan manual ${trxid} ditandai selesai.`);
      await loadReviews(reviewStatus);
      onChanged?.();
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const addAllowedGroup = async () => {
    const jid = newGroupJid.trim();
    if (!jid) return;
    setBusy(true);
    try {
      const res = await api('/api/groups', { method: 'POST', body: { jid } });
      setGroups(res.groups || []);
      setNewGroupJid('');
      onToast(`Grup ${jid} diaktifkan sebagai Grup Resmi.`);
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeAllowedGroup = async (jid) => {
    setBusy(true);
    try {
      const res = await api(`/api/groups/${encodeURIComponent(jid)}`, { method: 'DELETE' });
      setGroups(res.groups || []);
      onToast(`Grup ${jid} dinonaktifkan.`);
    } catch (e) {
      onToast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api('/api/settings', { method: 'PUT', body: settings });
      setSettings(res.settings || settings);
      onToast('Pengaturan bot berhasil disimpan.');
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    if (!pwForm.currentPassword || pwForm.newPassword.length < 8) {
      return onToast('Password baru minimal 8 karakter.', 'err');
    }
    setBusy(true);
    try {
      await api('/api/auth/password', { method: 'POST', body: pwForm });
      setPwForm({ currentPassword: '', newPassword: '' });
      onToast('Password admin berhasil diperbarui.');
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const uploadBanner = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setBusy(true);
      try {
        const res = await api('/api/settings/upload', { method: 'POST', body: { dataUrl: reader.result } });
        setSettings(res.settings || settings);
        onToast('Banner bot berhasil diperbarui.');
      } catch (e) {
        onToast(e.message, 'err');
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const ov = dbInfo?.overview;
  const hl = dbInfo?.health;

  return (
    <div className="card">
      <div className="tabs">
        <button type="button" className={`tab${tab === 'db' ? ' active' : ''}`} onClick={() => setTab('db')}>Database & Log</button>
        <button type="button" className={`tab${tab === 'payment' ? ' active' : ''}`} onClick={() => setTab('payment')}>Payment & Review</button>
        <button type="button" className={`tab${tab === 'settings' ? ' active' : ''}`} onClick={() => setTab('settings')}>Pengaturan Bot</button>
      </div>

      {tab === 'db' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="toolbar">
            <span className={`badge ${hl?.ready ? 'badge-ok' : 'badge-danger'}`}>
              <span className="dot" /> SQLite {hl?.ready ? 'Sehat' : 'Maintenance'} ({hl?.integrity || 'ok'})
            </span>
            {ov ? <span className="badge">Ukuran DB: {fmtBytes(ov.totalBytes)}</span> : null}
            {hl?.diskFreeBytes ? <span className="badge">Disk Kosong: {fmtBytes(hl.diskFreeBytes)}</span> : null}
            <div className="spacer" />
            <button type="button" className="btn btn-sm" onClick={loadDb}><RefreshCw size={13} /> Refresh</button>
            <button type="button" className="btn btn-sm" onClick={runBackup} disabled={busy}><Database size={13} /> Backup Server</button>
            <a className="btn btn-sm btn-primary" href="/api/backup/download"><Download size={13} /> Download .sqlite</a>
          </div>

          {ov?.tables?.length ? (
            <div>
              <div className="card-sub" style={{ marginBottom: 8, fontWeight: 600 }}>Ringkasan Seluruh Tabel Database</div>
              <div className="db-grid">
                {ov.tables.map((t) => (
                  <div className="db-tile" key={t.key}>
                    <span>{t.label}</span>
                    <strong>{num(t.count)}</strong>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="grid-2">
            <div>
              <div className="card-sub" style={{ marginBottom: 8, fontWeight: 600 }}>Tagihan Pending Aktif ({(ov?.pendingOrders?.length || 0) + (ov?.pendingTopups?.length || 0)})</div>
              {(ov?.pendingOrders?.length || ov?.pendingTopups?.length) ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>TRX ID</th>
                        <th>Item</th>
                        <th className="td-right">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...(ov?.pendingOrders || []), ...(ov?.pendingTopups || [])].map((p, idx) => (
                        <tr key={`${p.trxid}-${idx}`}>
                          <td className="mono">{p.trxid}</td>
                          <td>
                            <div className="cell-main">{p.nama}</div>
                            <div className="cell-sub mono">WA {p.whatsapp_id}</div>
                          </td>
                          <td className="td-right num">{idr(p.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty text="Tidak ada tagihan QRIS yang sedang menunggu bayar." />}
            </div>

            <div>
              <div className="card-sub" style={{ marginBottom: 8, fontWeight: 600 }}>Log Aktivitas Admin (30 Terakhir)</div>
              {ov?.auditLogs?.length ? (
                <div className="table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Waktu</th>
                        <th>Aksi</th>
                        <th>Admin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ov.auditLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="cell-sub" style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.created_at)}</td>
                          <td>
                            <div className="cell-main">{l.action}</div>
                            <div className="cell-sub mono">{l.entity} #{l.entity_id || '-'}</div>
                          </td>
                          <td className="cell-sub">{l.admin_username || 'system'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty text="Belum ada aktivitas tercatat." />}
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'payment' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="toolbar">
            <div>
              <h3 className="card-title"><ShieldCheck size={16} /> Status Gateway SHOMERCH</h3>
              <p className="card-sub">QRIS otomatis dengan batas waktu {Math.round(Number(payment?.qrExpiresIn || 720) / 60)} menit (tanpa auto-refund).</p>
            </div>
            <div className="spacer" />
            <button type="button" className="btn btn-primary btn-sm" onClick={pingPayment} disabled={busy}>
              <RefreshCw size={13} /> {busy ? 'Mengecek...' : 'Tes Koneksi SHOMERCH'}
            </button>
          </div>
          <div className="kpi-grid">
            <div className="kpi">
              <div className="kpi-label"><span>API Key</span></div>
              <div className="kpi-val" style={{ fontSize: 15 }}>
                {payment?.configured ? <span className="badge badge-ok">Terpasang</span> : <span className="badge badge-danger">Belum Diset</span>}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><span>Status Merchant / Plan</span></div>
              <div className="kpi-val" style={{ fontSize: 15 }}>
                {payment?.ping?.plan_active ? <span className="badge badge-ok">Aktif ({payment.ping.merchant_status || 'ok'})</span> : <span className="badge badge-warn">{payment?.error || 'Tidak Aktif'}</span>}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><span>Webhook Secret</span></div>
              <div className="kpi-val" style={{ fontSize: 15 }}>
                {payment?.webhookEnabled ? <span className="badge badge-ok">Aktif (Real-time)</span> : <span className="badge">Polling Mode</span>}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label"><span>Sisa Rate Limit</span></div>
              <div className="kpi-val" style={{ fontSize: 15 }}>
                {payment?.rateLimit?.remaining != null ? `${payment.rateLimit.remaining} / ${payment.rateLimit.limit}` : '—'}
              </div>
            </div>
          </div>
          <div className="preview-box">
            <div className="cell-main" style={{ fontSize: 12.5 }}>Webhook URL (Tempel di Dashboard SHOMERCH)</div>
            <div><CopyChip value={payment?.webhookUrl || '/api/webhooks/shomerch'} /></div>
            {payment?.error ? <div className="badge badge-danger" style={{ alignSelf: 'flex-start' }}>{payment.error}</div> : null}
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="toolbar">
              <div>
                <h3 className="card-title">Antrean Tinjauan Pembayaran Manual</h3>
                <p className="card-sub">Pembayaran terlambat (late payment) atau gagal fulfill stok dicatat di sini tanpa auto-refund.</p>
              </div>
              <div className="spacer" />
              <div className="pills">
                {[['open', 'Menunggu'], ['all', 'Semua']].map(([st, lbl]) => (
                  <button
                    type="button"
                    key={st}
                    className={`pill${reviewStatus === st ? ' active' : ''}`}
                    onClick={() => setReviewStatus(st)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-sm" onClick={() => loadReviews(reviewStatus)}>
                <RefreshCw size={13} />
              </button>
            </div>
            {reviews.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>TRX ID</th>
                      <th>Pembeli (WA)</th>
                      <th>Alasan</th>
                      <th className="td-right">Nominal</th>
                      <th>Status</th>
                      <th className="td-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviews.map((r) => (
                      <tr key={r.id || r.trxid}>
                        <td className="cell-sub" style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.created_at)}</td>
                        <td><CopyChip value={r.trxid} /></td>
                        <td className="mono">{r.whatsapp_id}</td>
                        <td className="cell-sub">{r.reason}</td>
                        <td className="td-right num"><b>{idr(r.amount)}</b></td>
                        <td>
                          {r.status === 'resolved'
                            ? <span className="badge badge-ok">Selesai</span>
                            : <span className="badge badge-warn">Menunggu</span>}
                        </td>
                        <td className="td-right">
                          {r.status !== 'resolved' ? (
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={busy}
                              onClick={() => resolveReview(r.trxid)}
                            >
                              Tandai Selesai
                            </button>
                          ) : <span className="cell-sub">{r.resolved_by || 'Admin'}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty text="Tidak ada pembayaran yang perlu ditinjau manual." />}
          </div>
        </div>
      ) : null}

      {tab === 'settings' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <form onSubmit={saveSettings} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div className="preview-box">
              <div className="toolbar">
                <div>
                  <div className="cell-main">Banner Utama Bot</div>
                  <div className="cell-sub mono">{settings.BOT_IMAGE_PATH || 'Default banner'}</div>
                </div>
                <div className="spacer" />
                <input ref={imgRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: 'none' }} onChange={(e) => { uploadBanner(e.target.files?.[0]); e.target.value = ''; }} />
                <button type="button" className="btn btn-sm" onClick={() => imgRef.current?.click()} disabled={busy}>
                  <Upload size={13} /> Upload Banner Baru
                </button>
              </div>
            </div>

            {SETTING_GROUPS.map((group) => (
              <div key={group.title} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="cell-main" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 6 }}>{group.title}</div>
                <div className="grid-2">
                  {group.fields.map((f) => {
                    const val = settings[f.key] ?? '';
                    if (f.type === 'bool') {
                      const checked = ['1', 'true', 'yes', 'on'].includes(String(val).toLowerCase());
                      return (
                        <label className="check-row" key={f.key} style={{ padding: '6px 0' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => setSettings({ ...settings, [f.key]: e.target.checked ? 'true' : 'false' })}
                          />
                          <span>{f.label}</span>
                        </label>
                      );
                    }
                    if (f.type === 'select') {
                      return (
                        <div className="field" key={f.key}>
                          <label>{f.label}</label>
                          <select className="input" value={val} onChange={(e) => setSettings({ ...settings, [f.key]: e.target.value })}>
                            {(f.options || []).map(([optVal, optLbl]) => (
                              <option key={optVal} value={optVal}>{optLbl}</option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    return (
                      <div className="field" key={f.key} style={f.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
                        <label>{f.label}</label>
                        {f.type === 'textarea' ? (
                          <textarea className="input" rows={2} value={val} onChange={(e) => setSettings({ ...settings, [f.key]: e.target.value })} />
                        ) : (
                          <input className="input" value={val} onChange={(e) => setSettings({ ...settings, [f.key]: e.target.value })} />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            <div className="toolbar">
              <span className="hint">Perubahan langsung aktif di bot tanpa perlu restart server.</span>
              <div className="spacer" />
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Menyimpan...' : 'Simpan Pengaturan'}
              </button>
            </div>
          </form>

          <div className="grid-2" style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="cell-main">Grup Belanja Resmi Aktif ({groups.length})</div>
              <div className="hint">Grup di bawah menerima perintah belanja, notifikasi @tag, dan pengumuman restock. Bisa juga diaktifkan langsung lewat <code>/enablegroup</code> di grup.</div>
              <div className="toolbar">
                <input
                  className="input"
                  placeholder="120363...@g.us (cek pakai /getid di grup)"
                  value={newGroupJid}
                  onChange={(e) => setNewGroupJid(e.target.value)}
                />
                <button type="button" className="btn btn-sm btn-primary" disabled={busy || !newGroupJid.trim()} onClick={addAllowedGroup}>
                  Tambah
                </button>
              </div>
              {groups.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {groups.map((jid) => (
                    <div key={jid} className="preview-box" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: '7px 10px' }}>
                      <span className="mono" style={{ fontSize: 12 }}>{jid}</span>
                      <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => removeAllowedGroup(jid)}>
                        <X size={13} /> Hapus
                      </button>
                    </div>
                  ))}
                </div>
              ) : <span className="cell-sub">Belum ada grup belanja aktif.</span>}
            </div>

            <form onSubmit={changePassword} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="cell-main">Keamanan Akun · Ubah Password Admin</div>
              <div className="field">
                <label>Password Lama</label>
                <input
                  className="input"
                  type="password"
                  required
                  value={pwForm.currentPassword}
                  onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Password Baru (min. 8 karakter)</label>
                <input
                  className="input"
                  type="password"
                  required
                  minLength={8}
                  value={pwForm.newPassword}
                  onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                />
              </div>
              <div className="toolbar">
                <div className="spacer" />
                <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
                  Simpan Password Baru
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
