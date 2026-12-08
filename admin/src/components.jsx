import React, { useEffect, useState } from 'react';
import { X, ChevronLeft, ChevronRight, Copy, Check } from 'lucide-react';
import { copyText } from './api';

export function Modal({ title, onClose, wide = false, footer = null, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Tutup">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Drawer({ title, subtitle = '', onClose, footer = null, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className="drawer" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h3>
            {subtitle ? <div className="card-sub">{subtitle}</div> : null}
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Tutup">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ flex: 1 }}>{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmModal({ title = 'Konfirmasi', message, confirmLabel = 'Ya, Lanjutkan', danger = true, busy = false, onConfirm, onClose }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Batal</button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Memproses...' : confirmLabel}
          </button>
        </>
      )}
    >
      <p style={{ margin: 0, color: 'var(--muted)' }}>{message}</p>
    </Modal>
  );
}

export function Pager({ page = 1, totalPages = 1, total = 0, onPage }) {
  if (totalPages <= 1 && total <= 0) return null;
  return (
    <div className="pager">
      <span>Total <b>{total}</b> data · Halaman <b>{page}</b> / {Math.max(1, totalPages)}</span>
      {totalPages > 1 ? (
        <div className="toolbar">
          <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            <ChevronLeft size={14} /> Sebelumnya
          </button>
          <button type="button" className="btn btn-sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
            Berikutnya <ChevronRight size={14} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function CopyChip({ value, label }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="cell-sub">-</span>;
  const onCopy = async () => {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };
  return (
    <button type="button" className="copy-chip" onClick={onCopy} title="Klik untuk salin">
      <span>{label || value}</span>
      {copied ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
    </button>
  );
}

export function StockBadge({ count = 0 }) {
  const n = Number(count || 0);
  if (n <= 0) return <span className="badge badge-danger">Habis</span>;
  if (n <= 3) return <span className="badge badge-warn">{n} pcs</span>;
  return <span className="badge badge-ok">{n} pcs</span>;
}

export function Empty({ text = 'Belum ada data.' }) {
  return <div className="empty">{text}</div>;
}
