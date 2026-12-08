'use strict';

const fs = require('fs');
const QRCode = require('qrcode');
const { PNG } = require('pngjs');

const WIDTH = 760;
const HEIGHT = 980;

// 5x7 crisp bitmap font (uppercase, digits, punctuation)
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '0': [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  '1': [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  '2': [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  '3': [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
  '4': [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  '5': [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  '6': [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
  '7': [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  '8': [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  '9': [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11100, 0b10010, 0b10001, 0b10001, 0b10001, 0b10010, 0b11100],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  J: [0b00111, 0b00010, 0b00010, 0b00010, 0b00010, 0b10010, 0b01100],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
  '.': [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
  ':': [0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000],
  '-': [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
  '_': [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b11111],
  '/': [0b00001, 0b00010, 0b00010, 0b00100, 0b01000, 0b01000, 0b10000],
  '&': [0b01100, 0b10010, 0b10100, 0b01000, 0b10101, 0b10010, 0b01101],
  '+': [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
  '|': [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  '•': [0b00000, 0b00000, 0b01100, 0b01100, 0b00000, 0b00000, 0b00000],
  '·': [0b00000, 0b00000, 0b00100, 0b00100, 0b00000, 0b00000, 0b00000],
};

function setPixel(png, x, y, r, g, b, a = 255) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= png.width || iy >= png.height) return;
  const idx = (png.width * iy + ix) << 2;
  if (a >= 255) {
    png.data[idx] = r;
    png.data[idx + 1] = g;
    png.data[idx + 2] = b;
    png.data[idx + 3] = 255;
    return;
  }
  const alpha = a / 255;
  const inv = 1 - alpha;
  png.data[idx] = Math.round(r * alpha + png.data[idx] * inv);
  png.data[idx + 1] = Math.round(g * alpha + png.data[idx + 1] * inv);
  png.data[idx + 2] = Math.round(b * alpha + png.data[idx + 2] * inv);
  png.data[idx + 3] = 255;
}

function fillRect(png, x, y, w, h, color) {
  const [r, g, b, a = 255] = color;
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(png.width, Math.ceil(x + w));
  const y1 = Math.min(png.height, Math.ceil(y + h));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      setPixel(png, px, py, r, g, b, a);
    }
  }
}

function insideRoundedRect(px, py, x, y, w, h, r) {
  if (px < x || py < y || px >= x + w || py >= y + h) return false;
  if (r <= 0) return true;
  const left = x + r;
  const right = x + w - r - 1;
  const top = y + r;
  const bottom = y + h - r - 1;
  if (px >= left && px <= right) return true;
  if (py >= top && py <= bottom) return true;
  const cx = px < left ? left : right;
  const cy = py < top ? top : bottom;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

function fillRoundedRect(png, x, y, w, h, radius, color) {
  const [r, g, b, a = 255] = color;
  const rad = Math.min(radius, Math.floor(w / 2), Math.floor(h / 2));
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(png.width, Math.ceil(x + w));
  const y1 = Math.min(png.height, Math.ceil(y + h));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      if (insideRoundedRect(px, py, x, y, w, h, rad)) {
        setPixel(png, px, py, r, g, b, a);
      }
    }
  }
}

function strokeRoundedRect(png, x, y, w, h, radius, thickness, color) {
  const [r, g, b, a = 255] = color;
  const rad = Math.min(radius, Math.floor(w / 2), Math.floor(h / 2));
  const innerRad = Math.max(0, rad - thickness);
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(png.width, Math.ceil(x + w));
  const y1 = Math.min(png.height, Math.ceil(y + h));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      if (
        insideRoundedRect(px, py, x, y, w, h, rad)
        && !insideRoundedRect(px, py, x + thickness, y + thickness, w - thickness * 2, h - thickness * 2, innerRad)
      ) {
        setPixel(png, px, py, r, g, b, a);
      }
    }
  }
}

function fillCircle(png, cx, cy, radius, color) {
  const [r, g, b, a = 255] = color;
  const r2 = radius * radius;
  for (let py = Math.floor(cy - radius); py <= Math.ceil(cy + radius); py += 1) {
    for (let px = Math.floor(cx - radius); px <= Math.ceil(cx + radius); px += 1) {
      const dx = px - cx;
      const dy = py - cy;
      if (dx * dx + dy * dy <= r2) setPixel(png, px, py, r, g, b, a);
    }
  }
}

function drawStrawberryBadge(png, cx, cy) {
  // Soft cream circular medallion
  fillCircle(png, cx, cy, 34, [255, 245, 248, 245]);
  // Berry body (tapered heart-ish berry shape)
  for (let dy = -14; dy <= 18; dy += 1) {
    const t = (dy + 14) / 32;
    const halfW = t < 0.35
      ? 11 + t * 24
      : Math.max(2, (1 - (t - 0.35) / 0.65) * 19);
    for (let dx = -Math.ceil(halfW); dx <= Math.ceil(halfW); dx += 1) {
      const shade = dx < -4 ? [244, 63, 94] : [225, 29, 72];
      setPixel(png, cx + dx, cy + dy + 2, shade[0], shade[1], shade[2]);
    }
  }
  // Green leafy crown
  fillCircle(png, cx, cy - 13, 6, [34, 197, 94]);
  fillCircle(png, cx - 9, cy - 11, 5, [22, 163, 74]);
  fillCircle(png, cx + 9, cy - 11, 5, [22, 163, 74]);
  fillRect(png, cx - 2, cy - 21, 4, 8, [21, 128, 61]);
  // Cream seeds
  const seeds = [[-7, -2], [0, -1], [7, -2], [-5, 6], [3, 6], [-1, 13]];
  for (const [sx, sy] of seeds) {
    fillRect(png, cx + sx, cy + sy, 2, 3, [254, 240, 138]);
  }
}

function measureText(text, scale, letterSpacing = 1) {
  const str = String(text || '').toUpperCase();
  if (!str.length) return 0;
  return str.length * (5 * scale) + Math.max(0, str.length - 1) * (letterSpacing * scale);
}

function drawText(png, text, x, y, { scale = 3, color = [15, 23, 42], bold = false, letterSpacing = 1, align = 'left' } = {}) {
  const str = String(text || '').toUpperCase();
  const totalWidth = measureText(str, scale, letterSpacing);
  let cursorX = align === 'center' ? Math.round(x - totalWidth / 2) : (align === 'right' ? Math.round(x - totalWidth) : Math.round(x));
  const [r, g, b, a = 255] = color;

  for (let i = 0; i < str.length; i += 1) {
    const glyph = FONT_5X7[str[i]] || FONT_5X7[' '];
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col += 1) {
        if ((bits >> (4 - col)) & 1) {
          const px = cursorX + col * scale;
          const py = Math.round(y) + row * scale;
          fillRect(png, px, py, scale + (bold ? 1 : 0), scale, [r, g, b, a]);
        }
      }
    }
    cursorX += (5 + letterSpacing) * scale;
  }
}

function formatRupiahFrame(amount) {
  const n = Math.max(0, Math.round(Number(amount || 0)));
  return 'RP ' + n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function renderStrawberryQrisFrame({
  qrString,
  totalAmount,
  refId = '',
  merchantName = 'KABEYYA B2B STORE',
  expiresMinutes = 12,
} = {}) {
  const payload = String(qrString || '').trim();
  if (!payload) throw new Error('QR_STRING_REQUIRED');

  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const moduleCount = qr.modules.size;
  const png = new PNG({ width: WIDTH, height: HEIGHT });

  // 1. Soft strawberry cream backdrop
  fillRect(png, 0, 0, WIDTH, HEIGHT, [255, 241, 245]);
  // Subtle polka dots on outer backdrop
  for (let dy = 24; dy < HEIGHT; dy += 48) {
    for (let dx = 24; dx < WIDTH; dx += 48) {
      fillCircle(png, dx + ((dy / 48) % 2 ? 20 : 0), dy, 4, [253, 164, 175, 70]);
    }
  }

  // 2. Main white card with soft berry border
  const cardX = 24;
  const cardY = 20;
  const cardW = WIDTH - 48;
  const cardH = HEIGHT - 40;
  fillRoundedRect(png, cardX, cardY, cardW, cardH, 32, [255, 255, 255]);
  strokeRoundedRect(png, cardX, cardY, cardW, cardH, 32, 3, [251, 207, 232]);

  // 3. Strawberry gradient top header (rounded top corners, flat bottom)
  const headerH = 136;
  for (let py = cardY; py < cardY + headerH; py += 1) {
    const ty = (py - cardY) / headerH;
    for (let px = cardX; px < cardX + cardW; px += 1) {
      if (py < cardY + 32 && !insideRoundedRect(px, py, cardX, cardY, cardW, cardH, 32)) continue;
      const tx = (px - cardX) / cardW;
      const mix = Math.min(1, tx * 0.65 + ty * 0.35);
      const r = Math.round(190 + (244 - 190) * mix);
      const g = Math.round(18 + (63 - 18) * mix);
      const b = Math.round(60 + (94 - 60) * mix);
      setPixel(png, px, py, r, g, b);
    }
  }
  // Subtle berry dots inside header
  for (let py = cardY + 20; py < cardY + headerH - 12; py += 28) {
    for (let px = cardX + 26; px < cardX + cardW - 20; px += 34) {
      fillCircle(png, px + ((py % 56) ? 14 : 0), py, 2, [255, 255, 255, 38]);
    }
  }
  // Soft mint-cream divider bar beneath header
  fillRect(png, cardX, cardY + headerH, cardW, 6, [253, 164, 175]);

  // Header brand elements
  drawStrawberryBadge(png, cardX + 64, cardY + 68);
  drawText(png, 'QRIS', cardX + 114, cardY + 34, { scale: 6, color: [255, 255, 255], bold: true, letterSpacing: 1 });
  drawText(png, 'KABEYYA B2B • AUTO PAYMENT', cardX + 114, cardY + 86, { scale: 2, color: [255, 228, 236], letterSpacing: 1 });

  // Right header pill: IDR · 12 MENIT
  const badgeW = 196;
  const badgeH = 48;
  const badgeX = cardX + cardW - badgeW - 28;
  const badgeY = cardY + 44;
  fillRoundedRect(png, badgeX, badgeY, badgeW, badgeH, 22, [255, 255, 255]);
  drawText(png, `IDR • ${Math.max(1, Math.round(Number(expiresMinutes || 12)))} MNT`, badgeX + badgeW / 2, badgeY + 17, {
    scale: 2,
    color: [190, 18, 60],
    bold: true,
    align: 'center',
  });

  // 4. Merchant title & ref subtitle
  const cleanMerchant = String(merchantName || 'KABEYYA B2B STORE').replace(/[^a-zA-Z0-9 .\-_&]/g, '').trim().slice(0, 26) || 'KABEYYA B2B STORE';
  const cleanRef = String(refId || '').replace(/[^a-zA-Z0-9 .\-_]/g, '').trim().slice(0, 24);
  drawText(png, cleanMerchant, WIDTH / 2, 186, { scale: 4, color: [136, 19, 55], bold: true, align: 'center' });
  if (cleanRef) {
    drawText(png, `REF: ${cleanRef}`, WIDTH / 2, 226, { scale: 2, color: [100, 116, 139], align: 'center' });
  }

  // 5. High-contrast QR box (strict ISO/IEC 18004 quiet zone >= 4 modules)
  const qrBoxSize = 496;
  const qrBoxX = Math.round((WIDTH - qrBoxSize) / 2);
  const qrBoxY = 256;
  fillRoundedRect(png, qrBoxX - 6, qrBoxY - 6, qrBoxSize + 12, qrBoxSize + 12, 26, [255, 241, 245]);
  strokeRoundedRect(png, qrBoxX - 6, qrBoxY - 6, qrBoxSize + 12, qrBoxSize + 12, 26, 2, [251, 207, 232]);
  fillRect(png, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, [255, 255, 255]);

  const maxQrPx = qrBoxSize - 76;
  const cellSize = Math.max(4, Math.floor(maxQrPx / moduleCount));
  const qrPixelSize = cellSize * moduleCount;
  const qrX = qrBoxX + Math.floor((qrBoxSize - qrPixelSize) / 2);
  const qrY = qrBoxY + Math.floor((qrBoxSize - qrPixelSize) / 2);
  const quietZonePx = Math.min(qrX - qrBoxX, qrY - qrBoxY);

  // Decorative strawberry corner brackets strictly outside the quiet zone
  const bLen = 28;
  const bThick = 5;
  const bColor = [225, 29, 72];
  const bx0 = qrBoxX - 4;
  const by0 = qrBoxY - 4;
  const bx1 = qrBoxX + qrBoxSize + 4;
  const by1 = qrBoxY + qrBoxSize + 4;
  fillRect(png, bx0, by0, bLen, bThick, bColor);
  fillRect(png, bx0, by0, bThick, bLen, bColor);
  fillRect(png, bx1 - bLen, by0, bLen, bThick, bColor);
  fillRect(png, bx1 - bThick, by0, bThick, bLen, bColor);
  fillRect(png, bx0, by1 - bThick, bLen, bThick, bColor);
  fillRect(png, bx0, by1 - bLen, bThick, bLen, bColor);
  fillRect(png, bx1 - bLen, by1 - bThick, bLen, bThick, bColor);
  fillRect(png, bx1 - bThick, by1 - bLen, bThick, bLen, bColor);

  // Draw pixel-exact dark modules (#0F172A on #FFFFFF) — NO logo, NO pastel modules
  const darkModule = [15, 23, 42];
  for (let row = 0; row < moduleCount; row += 1) {
    for (let col = 0; col < moduleCount; col += 1) {
      if (qr.modules.get(row, col)) {
        fillRect(png, qrX + col * cellSize, qrY + row * cellSize, cellSize, cellSize, darkModule);
      }
    }
  }

  // 6. Total amount highlight pill
  const pillW = 620;
  const pillH = 104;
  const pillX = Math.round((WIDTH - pillW) / 2);
  const pillY = 768;
  fillRoundedRect(png, pillX, pillY, pillW, pillH, 22, [255, 241, 245]);
  strokeRoundedRect(png, pillX, pillY, pillW, pillH, 22, 3, [251, 113, 133]);
  drawText(png, 'NOMINAL PEMBAYARAN PAS', WIDTH / 2, pillY + 18, {
    scale: 2,
    color: [159, 18, 57],
    bold: true,
    align: 'center',
  });
  drawText(png, formatRupiahFrame(totalAmount), WIDTH / 2, pillY + 48, {
    scale: 5,
    color: [190, 18, 60],
    bold: true,
    align: 'center',
  });

  // 7. Footer
  drawText(png, 'SEMUA BANK & E-WALLET INDONESIA', WIDTH / 2, 894, {
    scale: 2,
    color: [51, 65, 85],
    bold: true,
    align: 'center',
  });
  drawText(png, 'DANA • OVO • GOPAY • SHOPEEPAY • BCA • BRI • MANDIRI', WIDTH / 2, 922, {
    scale: 2,
    color: [100, 116, 139],
    align: 'center',
  });

  // Bottom berry accent strip inside card
  fillRoundedRect(png, cardX + 180, cardY + cardH - 10, cardW - 360, 6, 3, [244, 63, 94]);

  const buffer = PNG.sync.write(png, { colorType: 2, deflateLevel: 6 });
  return {
    buffer,
    meta: {
      width: WIDTH,
      height: HEIGHT,
      moduleCount,
      cellSize,
      qrRect: { x: qrX, y: qrY, size: qrPixelSize },
      qrBox: { x: qrBoxX, y: qrBoxY, size: qrBoxSize },
      quietZonePx,
      quietZoneModules: quietZonePx / cellSize,
      matrix: qr.modules,
    },
  };
}

function writeStrawberryQrisFrame(params, outPath) {
  const result = renderStrawberryQrisFrame(params);
  fs.writeFileSync(outPath, result.buffer);
  return { outPath, ...result };
}

module.exports = {
  renderStrawberryQrisFrame,
  writeStrawberryQrisFrame,
  formatRupiahFrame,
};
