let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export async function api(url, options = {}) {
  const { method = 'GET', body, isFormData = false } = options;
  const headers = {};
  if (!isFormData && body !== undefined) headers['Content-Type'] = 'application/json';
  if (!['GET', 'HEAD'].includes(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const res = await fetch(url, {
    method,
    credentials: 'include',
    headers,
    body: body === undefined ? undefined : (isFormData ? body : JSON.stringify(body)),
  });
  const data = await res.json().catch(() => ({ ok: false, message: 'Respons server tidak valid.' }));
  if (data.csrfToken) csrfToken = data.csrfToken;
  if (!res.ok || data.ok === false) {
    const err = new Error(data.message || `Request gagal (${res.status})`);
    err.status = res.status;
    err.details = data.details;
    throw err;
  }
  return data;
}

export function idr(value = 0) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

export function num(value = 0) {
  return new Intl.NumberFormat('id-ID').format(Number(value || 0));
}

export function fmtDate(raw) {
  if (!raw) return '-';
  const d = new Date(String(raw).includes('T') ? raw : `${String(raw).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtBytes(bytes = 0) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function copyText(text) {
  const val = String(text ?? '');
  if (!val) return false;
  try {
    await navigator.clipboard.writeText(val);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}
