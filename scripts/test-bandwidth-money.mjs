import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calculateBandwidthLine,
  formatBandwidthMoney,
  parseBandwidthMoney,
  parseBandwidthQuantity,
  parseBandwidthRate,
  parseBandwidthVat,
} from '../app/lib/bandwidth-money.ts';

const line = {
  quantityMilli: 10_000,
  rateMinor: 10_000,
  vatBps: 500,
  period: '2026-12',
  daily: true,
};

test('observed 15/31 daily rate with 5% VAT is exact and balances', () => {
  const charge = calculateBandwidthLine({ ...line, fromDate: '2026-12-01', toDate: '2026-12-15' });
  assert.deepEqual(charge, {
    baseMinor: 48_387, vatMinor: 2_419, totalMinor: 50_806, days: 15, monthDays: 31,
  });
  assert.equal(charge.totalMinor, charge.baseMinor + charge.vatMinor);
});

test('no dates, or non-daily billing with a partial range, charge the full month', () => {
  const expected = { baseMinor: 100_000, vatMinor: 5_000, totalMinor: 105_000, days: 31, monthDays: 31 };
  assert.deepEqual(calculateBandwidthLine(line), expected);
  assert.deepEqual(calculateBandwidthLine({ ...line, fromDate: null, toDate: null }), expected);
  assert.deepEqual(calculateBandwidthLine({ ...line, daily: false, fromDate: '2026-12-01', toDate: '2026-12-15' }), expected);
});

test('inclusive dates, leap years, century rule, and 30-day months', () => {
  assert.equal(calculateBandwidthLine({ ...line, period: '2024-02', fromDate: '2024-02-29', toDate: '2024-02-29' }).days, 1);
  assert.equal(calculateBandwidthLine({ ...line, period: '2024-02' }).monthDays, 29);
  assert.equal(calculateBandwidthLine({ ...line, period: '2000-02' }).monthDays, 29);
  assert.equal(calculateBandwidthLine({ ...line, period: '1900-02' }).monthDays, 28);
  assert.equal(calculateBandwidthLine({ ...line, period: '2026-02' }).monthDays, 28);
  assert.equal(calculateBandwidthLine({ ...line, period: '2026-04' }).monthDays, 30);
  assert.equal(calculateBandwidthLine({ ...line, period: '2026-04', fromDate: '2026-04-29', toDate: '2026-04-30' }).days, 2);
});

test('fractional quantity and VAT use one final half-up rounding step', () => {
  assert.deepEqual(calculateBandwidthLine({ ...line, quantityMilli: 500, rateMinor: 1, vatBps: 10_000 }), {
    baseMinor: 1, vatMinor: 0, totalMinor: 1, days: 31, monthDays: 31,
  });
  const fractional = calculateBandwidthLine({ ...line, quantityMilli: 1_250, rateMinor: 1_001, vatBps: 750 });
  assert.equal(fractional.baseMinor, 1_251);
  assert.equal(fractional.vatMinor, 94);
  assert.equal(fractional.totalMinor, 1_345);
  assert.equal(calculateBandwidthLine({ ...line, quantityMilli: 500, rateMinor: 1, vatBps: 0 }).totalMinor, 1);
  assert.equal(calculateBandwidthLine({ ...line, rateMinor: 0 }).totalMinor, 0);
});

test('strict decimal parsing and exact minor-unit display', () => {
  assert.equal(parseBandwidthQuantity('10.125'), 10_125);
  assert.equal(parseBandwidthQuantity('0.001'), 1);
  assert.equal(parseBandwidthQuantity('1000000.000'), 1_000_000_000);
  assert.equal(parseBandwidthRate('100.05'), 10_005);
  assert.equal(parseBandwidthRate('0'), 0);
  assert.equal(parseBandwidthVat('5.25'), 525);
  assert.equal(parseBandwidthVat('100.00'), 10_000);
  assert.equal(parseBandwidthMoney('90071992547409.91'), Number.MAX_SAFE_INTEGER);
  assert.equal(formatBandwidthMoney(Number.MAX_SAFE_INTEGER), '90071992547409.91');
  assert.equal(formatBandwidthMoney(50_806), '508.06');
  assert.equal(formatBandwidthMoney(-5), '-0.05');
  assert.equal(formatBandwidthMoney(0), '0.00');
});

test('reject invalid decimals, non-strings, extra precision, and overflow', () => {
  const invalid = ['', ' ', '1\n', ' 1', '1 ', '+1', '-1', '1e2', 'Infinity', 'NaN', '.5', '1.', '1,000', '১', 1, null, undefined, {}, []];
  for (const value of invalid) {
    for (const parse of [parseBandwidthQuantity, parseBandwidthRate, parseBandwidthVat, parseBandwidthMoney]) {
      assert.throws(() => parse(value), RangeError, `${parse.name} must reject ${String(value)}`);
    }
  }
  assert.throws(() => parseBandwidthQuantity('0'));
  assert.throws(() => parseBandwidthQuantity('0.0001'));
  assert.throws(() => parseBandwidthQuantity('1000000.001'));
  assert.throws(() => parseBandwidthVat('100.01'));
  assert.throws(() => parseBandwidthMoney('90071992547409.92'));
  assert.throws(() => parseBandwidthMoney('1.001'));
  assert.throws(() => parseBandwidthRate('1.001'));
  assert.throws(() => formatBandwidthMoney(Number.MAX_SAFE_INTEGER + 1));
  assert.throws(() => formatBandwidthMoney(1.5));
});

test('reject malformed period, mismatched date pair, impossible date, and reversed range', () => {
  const invalidInputs = [
    { period: '26-12' }, { period: '2026-13' }, { period: '0000-02' }, { period: '2026-12\n' },
    { fromDate: '2026-12-01' }, { toDate: '2026-12-31' },
    { fromDate: '', toDate: '' },
    { fromDate: '2026-12-01\n', toDate: '2026-12-02' },
    { fromDate: '2026-11-30', toDate: '2026-12-01' },
    { fromDate: '2026-12-01', toDate: '2027-01-01' },
    { fromDate: '2026-12-00', toDate: '2026-12-01' },
    { fromDate: '2026-12-30', toDate: '2026-12-32' },
    { fromDate: '2026-12-10', toDate: '2026-12-01' },
    { period: '2026-02', fromDate: '2026-02-01', toDate: '2026-02-29' },
    { daily: false, fromDate: '2026-12-31', toDate: '2026-12-01' },
  ];
  for (const overrides of invalidInputs) {
    assert.throws(() => calculateBandwidthLine({ ...line, ...overrides }), RangeError, JSON.stringify(overrides));
  }
});

test('line input validation and integer overflow are rejected', () => {
  const invalid = [
    { quantityMilli: 0 }, { quantityMilli: 1.1 }, { quantityMilli: -1 }, { quantityMilli: 1_000_000_001 },
    { quantityMilli: '1000' }, { rateMinor: -1 }, { rateMinor: 1.1 }, { rateMinor: null },
    { rateMinor: Number.MAX_SAFE_INTEGER + 1 }, { vatBps: -1 }, { vatBps: 10_001 },
    { vatBps: 0.5 }, { daily: 1 }, { daily: 'true' },
    { quantityMilli: 2000, rateMinor: Number.MAX_SAFE_INTEGER, vatBps: 0 },
    { quantityMilli: 1000, rateMinor: Number.MAX_SAFE_INTEGER, vatBps: 1 },
  ];
  for (const overrides of invalid) {
    assert.throws(() => calculateBandwidthLine({ ...line, ...overrides }), RangeError, JSON.stringify(overrides));
  }
  assert.throws(() => calculateBandwidthLine(null), RangeError);
  assert.equal(calculateBandwidthLine({ ...line, quantityMilli: 1000, rateMinor: Number.MAX_SAFE_INTEGER, vatBps: 0 }).totalMinor, Number.MAX_SAFE_INTEGER);
});
