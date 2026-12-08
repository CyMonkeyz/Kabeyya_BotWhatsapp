const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

function parseIDR(value) {
  const numeric = Number(String(value ?? '').replace(/[^\d]/g, ''));
  return Number.isFinite(numeric) ? numeric : 0;
}

function parseWaktuWIB(input) {
  if (input == null) return NaN;
  if (typeof input === 'number') {
    return input < 1e12 ? Math.round(input * 1000) : Math.round(input);
  }

  const str = String(input).trim();
  if (!str) return NaN;

  const FORMATS = [
    'DD/MM/YYYY HH:mm:ss', 'DD/MM/YYYY HH:mm',
    'YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD HH:mm',
    'YYYY/MM/DD HH:mm:ss', 'YYYY/MM/DD HH:mm',
    'DD-MM-YYYY HH:mm:ss', 'DD-MM-YYYY HH:mm',
  ];

  for (const format of FORMATS) {
    try {
      const parsed = dayjs.tz(str, format, 'Asia/Jakarta');
      if (parsed.isValid() && parsed.format(format) === str) return parsed.valueOf();
    } catch {}
  }

  try {
    const fallback = dayjs.tz(str, 'Asia/Jakarta');
    if (fallback.isValid()) return fallback.valueOf();
  } catch {}
  return NaN;
}

module.exports = {
  parseIDR,
  parseWaktuWIB,
};
