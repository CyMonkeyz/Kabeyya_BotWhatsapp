const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const { execFileSync } = require('child_process');
const path = require('path');

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

const { parseIDR, parseWaktuWIB } = require('../lib/parsers');
const { createGetProdukBySelection } = require('../lib/produk');
const { PER_PAGE } = require('../lib/config');

describe('parseIDR', () => {
  test('removes non-digit characters and parses value', () => {
    expect(parseIDR('Rp 1.234.567,-')).toBe(1234567);
  });

  test('handles falsy and already numeric inputs', () => {
    expect(parseIDR(null)).toBe(0);
    expect(parseIDR(89000)).toBe(89000);
  });
});

describe('parseWaktuWIB', () => {
  test('parses DD/MM/YYYY format to WIB timestamp', () => {
    const expected = Date.parse('2024-09-12T08:30:00.000Z');
    expect(parseWaktuWIB('12/09/2024 15:30:00')).toBe(expected);
  });

  test('parses ISO-like strings and trims input', () => {
    const expected = Date.parse('2024-11-05T02:45:00.000Z');
    expect(parseWaktuWIB(' 2024-11-05 09:45 ')).toBe(expected);
  });

  test('handles numeric seconds and milliseconds', () => {
    expect(parseWaktuWIB(1700000000)).toBe(1700000000 * 1000);
    expect(parseWaktuWIB(1700000000000)).toBe(1700000000000);
  });

  test('returns NaN for invalid input', () => {
    const result = parseWaktuWIB('not a date');
    expect(Number.isNaN(result)).toBe(true);
  });

  test('keeps OrderKuota time in WIB when the VPS timezone is UTC', () => {
    const parserPath = path.resolve(__dirname, '..', 'lib', 'parsers.js');
    const output = execFileSync(
      process.execPath,
      ['-e', `const {parseWaktuWIB}=require(${JSON.stringify(parserPath)});process.stdout.write(String(parseWaktuWIB('12/09/2024 15:30:00')));`],
      { env: { ...process.env, TZ: 'UTC' }, encoding: 'utf8' }
    );
    expect(Number(output)).toBe(Date.parse('2024-09-12T08:30:00.000Z'));
  });
});

describe('getProdukBySelection', () => {
  test('returns item from current page according to selection', () => {
    const session = new Map();
    const products = Array.from({ length: 12 }, (_, i) => ({ kode: `P${i + 1}` }));
    const getProdukList = () => products;
    session.set('chat-1', { page: 0 });
    const getProdukBySelection = createGetProdukBySelection({ session, perPage: PER_PAGE, getProdukList });

    expect(getProdukBySelection('chat-1', 1)).toEqual(products[0]);
  });

  test('applies page offset using PER_PAGE', () => {
    const session = new Map();
    const products = Array.from({ length: 25 }, (_, i) => ({ kode: `P${i + 1}` }));
    const getProdukList = () => products;
    session.set('chat-99', { page: 1 });
    const getProdukBySelection = createGetProdukBySelection({ session, perPage: PER_PAGE, getProdukList });

    expect(getProdukBySelection('chat-99', 3)).toEqual(products[PER_PAGE + 2]);
  });

  test('returns null when selection is out of range for page', () => {
    const session = new Map();
    const products = Array.from({ length: 5 }, (_, i) => ({ kode: `P${i + 1}` }));
    const getProdukList = () => products;
    session.set('chat-x', { page: 0 });
    const getProdukBySelection = createGetProdukBySelection({ session, perPage: PER_PAGE, getProdukList });

    expect(getProdukBySelection('chat-x', 6)).toBeNull();
    expect(getProdukBySelection('chat-x', 0)).toBeNull();
  });

  test('uses active category before applying page selection', () => {
    const session = new Map();
    const products = [
      { kode: 'N1', category: 'Netflix' },
      { kode: 'C1', category: 'Canva' },
      { kode: 'C2', category: 'Canva' },
    ];
    const getProdukList = () => products;
    session.set('chat-cat', { page: 0, category: 'Canva' });
    const getProdukBySelection = createGetProdukBySelection({ session, perPage: PER_PAGE, getProdukList });

    expect(getProdukBySelection('chat-cat', 1)).toEqual(products[1]);
  });
});
