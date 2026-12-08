'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { PNG } = require('pngjs');
const { renderStrawberryQrisFrame, writeStrawberryQrisFrame } = require('../lib/qrisFrame');

const SAMPLE_QRIS_PAYLOADS = [
  {
    name: 'standard ShopeePay dynamic QRIS',
    qrString: '00020101021226610016ID.CO.SHOPEE.WWW01189360091800222638650208222638650303UMI51440014ID.CO.QRIS.WWW0215ID102026674312640303UMI5204549953033605405150815802ID5915KABEYYA B2B6007JAKARTA6105123456304ABCD',
    totalAmount: 15081,
    refId: 'INV-364708',
  },
  {
    name: 'large nominal GoPay exact QRIS',
    qrString: '00020101021226680016ID.CO.GOPAY.WWW01189360091400001234560210G1234567890303UMI51440014ID.CO.QRIS.WWW0215ID20261234567890303UMI520458165303360540712500005802ID5915KABEYYA B2B6007JAKARTA63049F12',
    totalAmount: 1250000,
    refId: 'TOPUP-99AB12',
  },
];

function hasZbar() {
  try {
    execFileSync('which', ['zbarimg'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('Strawberry QRIS Frame Generator & Scannability Audit', () => {
  test('renders lightweight PNG with >=4 module pure-white quiet zone and pixel-exact QR modules', () => {
    for (const sample of SAMPLE_QRIS_PAYLOADS) {
      const result = renderStrawberryQrisFrame({
        qrString: sample.qrString,
        totalAmount: sample.totalAmount,
        refId: sample.refId,
        merchantName: 'KABEYYA B2B STORE',
        expiresMinutes: 12,
      });

      expect(result.buffer.length > 5_000).toBe(true);
      expect(result.buffer.length < 90_000).toBe(true);
      expect(result.meta.quietZoneModules >= 4).toBe(true);

      const png = PNG.sync.read(result.buffer);
      expect(png.width).toBe(result.meta.width);
      expect(png.height).toBe(result.meta.height);

      const { qrRect, cellSize, moduleCount, matrix } = result.meta;

      for (let row = 0; row < moduleCount; row += 1) {
        for (let col = 0; col < moduleCount; col += 1) {
          const px = qrRect.x + col * cellSize + Math.floor(cellSize / 2);
          const py = qrRect.y + row * cellSize + Math.floor(cellSize / 2);
          const idx = (png.width * py + px) << 2;
          const lum = (png.data[idx] + png.data[idx + 1] + png.data[idx + 2]) / 3;
          const expectedDark = Boolean(matrix.get(row, col));
          if (expectedDark) {
            expect(lum < 40).toBe(true);
          } else {
            expect(lum > 245).toBe(true);
          }
        }
      }

      // 2. Verify 4-module pure white quiet zone around all 4 edges of the QR matrix
      const qz = cellSize * 4;
      for (let x = qrRect.x - qz; x < qrRect.x + qrRect.size + qz; x += 2) {
        for (const y of [qrRect.y - qz + 1, qrRect.y - 2, qrRect.y + qrRect.size + 1, qrRect.y + qrRect.size + qz - 2]) {
          const idx = (png.width * y + x) << 2;
          expect(png.data[idx]).toBe(255);
          expect(png.data[idx + 1]).toBe(255);
          expect(png.data[idx + 2]).toBe(255);
        }
      }
    }
  });

  test('decodes back to the exact original QRIS string using zbarimg when available', () => {
    if (!hasZbar()) return;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-qr-scan-'));
    try {
      for (let i = 0; i < SAMPLE_QRIS_PAYLOADS.length; i += 1) {
        const sample = SAMPLE_QRIS_PAYLOADS[i];
        const outPath = path.join(tempDir, `qr-${i}.png`);
        writeStrawberryQrisFrame({
          qrString: sample.qrString,
          totalAmount: sample.totalAmount,
          refId: sample.refId,
          expiresMinutes: 12,
        }, outPath);
        const decoded = execFileSync('zbarimg', ['--raw', '-q', outPath], { encoding: 'utf8' }).trim();
        expect(decoded).toBe(sample.qrString);
      }
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
  });
});
