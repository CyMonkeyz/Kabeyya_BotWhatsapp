import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Database, LayoutDashboard, LogOut, Menu, Package,
  Receipt, Tags, TicketPercent, Users, Zap,
} from 'lucide-react';
import './styles.css';
import { api, setCsrfToken } from './api';
import { BulkRestockView, DashboardView } from './views/DashboardAndRestock';
import { CategoriesView, ProductsView, PromoView } from './views/CatalogViews';
import { SystemView, TransactionsView, UsersView } from './views/OperationsViews';

const NAV_GROUPS = [
  {
    label: 'Utama',
    items: [
      { id: 'dashboard', label: 'Ringkasan', icon: LayoutDashboard },
      { id: 'restock', label: 'Bulk Restock', icon: Zap, badgeKey: 'lowStock' },
    ],
  },
  {
    label: 'Katalog & Promo',
    items: [
      { id: 'products', label: 'Produk & Stok', icon: Package },
      { id: 'categories', label: 'Kategori', icon: Tags },
      { id: 'promo', label: 'Promo', icon: TicketPercent },
    ],
  },
  {
    label: 'Operasional',
    items: [
      { id: 'users', label: 'User & Saldo', icon: Users },
      { id: 'transactions', label: 'Transaksi', icon: Receipt },
      { id: 'system', label: 'Database & Pengaturan', icon: Database },
    ],
  },
];

const PAGE_TITLES = Object.fromEntries(NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label])));

function LoginView({ onSuccess }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await api('/api/auth/login', { method: 'POST', body: { username, password } });
      onSuccess(res.admin);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="brand" style={{ borderBottom: 'none', padding: 0, marginBottom: 4 }}>
          <div className="brand-mark">🍓</div>
          <div>
            <h1>Kabeyya WA Admin</h1>
            <span>Panel Manajemen Bot WhatsApp & Stok</span>
          </div>
        </div>
        {error ? <div className="badge badge-danger" style={{ padding: '7px 10px', borderRadius: 7 }}>{error}</div> : null}
        <div className="field">
          <label>Username</label>
          <input className="input" required autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="field">
          <label>Password</label>
          <input className="input" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy} style={{ padding: '9px 14px' }}>
          {busy ? 'Masuk...' : 'Masuk ke Panel'}
        </button>
      </form>
    </div>
  );
}

function App() {
  const [admin, setAdmin] = useState(undefined);
  const [page, setPage] = useState('dashboard');
  const [systemTab, setSystemTab] = useState('db');
  const [menuOpen, setMenuOpen] = useState(false);
  const [stats, setStats] = useState(null);
  const [payment, setPayment] = useState(null);
  const [restockProductId, setRestockProductId] = useState(null);
  const [txUserFilter, setTxUserFilter] = useState('');
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const showToast = useCallback((message, type = 'ok') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const res = await api('/api/stats');
      setStats(res.stats || null);
    } catch {}
  }, []);

  const loadPayment = useCallback(async () => {
    try {
      const res = await api('/api/payment/status');
      setPayment(res.payment || null);
    } catch {}
  }, []);

  useEffect(() => {
    api('/api/auth/me')
      .then((res) => {
        if (res.csrfToken) setCsrfToken(res.csrfToken);
        setAdmin(res.admin || null);
      })
      .catch(() => setAdmin(null));
    return () => { if (toastTimer.current) clearTimeout(toastTimer.current); };
  }, []);

  useEffect(() => {
    if (!admin) return;
    loadStats();
    loadPayment();
  }, [admin, loadStats, loadPayment]);

  const logout = async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    setAdmin(null);
    setStats(null);
  };

  const navigate = (nextPage, nextTab = null) => {
    if (nextPage === 'system' && nextTab) setSystemTab(nextTab);
    setPage(nextPage);
    setMenuOpen(false);
  };

  const openRestock = (productId = null) => {
    setRestockProductId(productId);
    navigate('restock');
  };

  const inspectUserTx = (whatsappId) => {
    setTxUserFilter(whatsappId);
    navigate('transactions');
  };

  if (admin === undefined) {
    return <div className="login-wrap"><span className="cell-sub">Memuat panel...</span></div>;
  }
  if (!admin) {
    return <LoginView onSuccess={(a) => setAdmin(a)} />;
  }

  const lowCount = Number(stats?.lowStock?.length || 0);
  const openReviews = Number(stats?.openManualReviewsCount || 0);
  const shomerchOk = Boolean(payment?.configured && payment?.ping?.plan_active);

  return (
    <div className="shell">
      <div className={`sidebar-scrim${menuOpen ? ' open' : ''}`} onClick={() => setMenuOpen(false)} />
      <aside className={`sidebar${menuOpen ? ' open' : ''}`}>
        <div className="brand">
          <div className="brand-mark">🍓</div>
          <div>
            <h1>Kabeyya WA</h1>
            <span>Auto Order Control</span>
          </div>
        </div>

        {NAV_GROUPS.map((group) => (
          <div className="nav-group" key={group.label}>
            <div className="nav-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.id}
                  className={`nav-btn${page === item.id ? ' active' : ''}`}
                  onClick={() => navigate(item.id)}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                  {item.badgeKey === 'lowStock' && lowCount > 0 ? <span className="nav-badge">{lowCount}</span> : null}
                  {item.id === 'system' && openReviews > 0 ? <span className="nav-badge">{openReviews}</span> : null}
                </button>
              );
            })}
          </div>
        ))}

        <div className="sidebar-foot">
          <div className="admin-chip">
            <div className="admin-avatar">{String(admin.username || 'A')[0].toUpperCase()}</div>
            <div className="admin-name">{admin.username}</div>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" title="Keluar" onClick={logout}>
            <LogOut size={15} />
          </button>
        </div>
      </aside>

      <div className="main-wrap">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="btn btn-ghost btn-icon mobile-toggle" onClick={() => setMenuOpen((o) => !o)} aria-label="Menu">
              <Menu size={18} />
            </button>
            <h2 className="topbar-title">{PAGE_TITLES[page] || 'Admin'}</h2>
          </div>
          <div className="topbar-right">
            {payment ? (
              <button
                type="button"
                className={`badge ${shomerchOk ? 'badge-ok' : 'badge-danger'}`}
                style={{ cursor: 'pointer' }}
                onClick={() => navigate('system', 'payment')}
                title="Status Payment Gateway SHOMERCH"
              >
                <span className="dot" /> SHOMERCH {shomerchOk ? 'Online' : 'Cek'}
              </button>
            ) : null}
            {page !== 'restock' ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => openRestock(null)}>
                <Zap size={13} /> Bulk Restock
              </button>
            ) : null}
          </div>
        </header>

        <main className="content">
          {page === 'dashboard' ? (
            <DashboardView
              stats={stats}
              payment={payment}
              onRefresh={() => { loadStats(); loadPayment(); showToast('Data diperbarui.'); }}
              onOpenRestock={openRestock}
              onNavigate={navigate}
            />
          ) : null}
          {page === 'restock' ? (
            <BulkRestockView initialProductId={restockProductId} onToast={showToast} onChanged={loadStats} />
          ) : null}
          {page === 'products' ? (
            <ProductsView onToast={showToast} onChanged={loadStats} onOpenRestock={openRestock} />
          ) : null}
          {page === 'categories' ? (
            <CategoriesView onToast={showToast} onChanged={loadStats} />
          ) : null}
          {page === 'promo' ? (
            <PromoView onToast={showToast} />
          ) : null}
          {page === 'users' ? (
            <UsersView onToast={showToast} onChanged={loadStats} onInspectUserTx={inspectUserTx} />
          ) : null}
          {page === 'transactions' ? (
            <TransactionsView
              initialWhatsappId={txUserFilter}
              onClearWhatsappId={() => setTxUserFilter('')}
              onToast={showToast}
            />
          ) : null}
          {page === 'system' ? (
            <SystemView
              initialTab={systemTab}
              payment={payment}
              onRefreshPayment={loadPayment}
              onChanged={loadStats}
              onToast={showToast}
            />
          ) : null}
        </main>
      </div>

      {toast ? <div className={`toast ${toast.type}`}>{toast.message}</div> : null}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
