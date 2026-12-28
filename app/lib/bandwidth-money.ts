/** Exact Bandwidth Buy/Sale line arithmetic. Amounts are integer BDT paisa. */
export interface BandwidthLineInput {
  quantityMilli: number;
  rateMinor: number;
  vatBps: number;
  period: string;
  fromDate?: string | null;
  toDate?: string | null;
  daily: boolean;
}

export interface BandwidthLineAmounts {
  baseMinor: number;
  vatMinor: number;
  totalMinor: number;
  days: number;
  monthDays: number;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
// A deliberately bounded quantity avoids unrealistic service-line inputs.
const MAX_QUANTITY_MILLI = 1_000_000_000;
const MAX_VAT_BPS = 10_000;

function requireInteger(value: number, label: string, min: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`Invalid ${label}`);
  }
}

/** Parse exact unsigned ASCII decimals, with no implicit number conversion. */
function parseDecimal(value: string, scale: 2 | 3, label: string, max: number): number {
  if (typeof value !== 'string' || value.length > 20) {
    throw new RangeError(`Invalid ${label}`);
  }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || match[0] !== value || (match[2]?.length ?? 0) > scale) {
    throw new RangeError(`Invalid ${label}`);
  }
  const factor = BigInt(10 ** scale);
  const fraction = (match[2] ?? '').padEnd(scale, '0');
  const result = BigInt(match[1]!) * factor + BigInt(fraction);
  if (result > BigInt(max)) {
    throw new RangeError(`Invalid ${label}`);
  }
  return Number(result);
}

export function parseBandwidthQuantity(value: string): number {
  const result = parseDecimal(value, 3, 'quantity', MAX_QUANTITY_MILLI);
  if (result === 0) throw new RangeError('Quantity must be positive');
  return result;
}

export function parseBandwidthRate(value: string): number {
  return parseDecimal(value, 2, 'rate', Number.MAX_SAFE_INTEGER);
}

export function parseBandwidthVat(value: string): number {
  return parseDecimal(value, 2, 'VAT', MAX_VAT_BPS);
}

export function parseBandwidthMoney(value: string): number {
  return parseDecimal(value, 2, 'amount', Number.MAX_SAFE_INTEGER);
}

/** Format exact minor units for display or editable form defaults (no grouping). */
export function formatBandwidthMoney(minor: number): string {
  requireInteger(minor, 'amount', -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const magnitude = BigInt(Math.abs(minor));
  return `${minor < 0 ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

function parsePeriod(period: string): { year: number; month: number; monthDays: number } {
  if (typeof period !== 'string' || period.length !== 7) throw new RangeError('Invalid billing period');
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) throw new RangeError('Invalid billing period');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 1 || month < 1 || month > 12) throw new RangeError('Invalid billing period');
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return { year, month, monthDays };
}

function parseDay(date: string, period: string, monthDays: number): number {
  if (typeof date !== 'string' || date.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.slice(0, 7) !== period) {
    throw new RangeError('Service dates must be ISO dates within the billing month');
  }
  const day = Number(date.slice(8));
  if (day < 1 || day > monthDays) throw new RangeError('Invalid service date');
  return day;
}

function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  // Both numerator and denominator are nonnegative, with denominator positive.
  const quotient = numerator / denominator;
  return quotient + (numerator % denominator * 2n >= denominator ? 1n : 0n);
}

function checkedMinor(value: bigint): number {
  if (value < 0n || value > MAX_SAFE) throw new RangeError('Bandwidth amount exceeds safe integer range');
  return Number(value);
}

/**
 * VAT is applied to the prorated exact quantity × rate. Round the combined
 * line total once, then allocate the rounded base and the remaining paisa to
 * VAT. This guarantees that displayed base + tax == posted line total.
 *
 * Daily amounts use inclusive dates and the actual billing month's days.
 * When neither date is provided the whole month is used. Dates supplied for
 * a non-daily line are checked, but that line remains a full-month charge.
 */
export function calculateBandwidthLine(input: BandwidthLineInput): BandwidthLineAmounts {
  if (!input || typeof input !== 'object') throw new RangeError('Invalid bandwidth line');
  const { quantityMilli, rateMinor, vatBps, period, fromDate, toDate, daily } = input;
  requireInteger(quantityMilli, 'quantity', 1, MAX_QUANTITY_MILLI);
  requireInteger(rateMinor, 'rate', 0, Number.MAX_SAFE_INTEGER);
  requireInteger(vatBps, 'VAT', 0, MAX_VAT_BPS);
  if (typeof daily !== 'boolean') throw new RangeError('Invalid daily billing flag');
  const { monthDays } = parsePeriod(period);

  const hasFrom = fromDate !== undefined && fromDate !== null;
  const hasTo = toDate !== undefined && toDate !== null;
  if (hasFrom !== hasTo) throw new RangeError('Provide both service dates or neither');
  let days = monthDays;
  if (hasFrom && hasTo) {
    const first = parseDay(fromDate as string, period, monthDays);
    const last = parseDay(toDate as string, period, monthDays);
    if (last < first) throw new RangeError('Service end date precedes start date');
    if (daily) days = last - first + 1;
  }

  const numerator = BigInt(quantityMilli) * BigInt(rateMinor) * BigInt(days);
  const denominator = 1000n * BigInt(monthDays);
  const base = roundHalfUp(numerator, denominator);
  const total = roundHalfUp(numerator * BigInt(MAX_VAT_BPS + vatBps), denominator * BigInt(MAX_VAT_BPS));
  return {
    baseMinor: checkedMinor(base),
    vatMinor: checkedMinor(total - base),
    totalMinor: checkedMinor(total),
    days,
    monthDays,
  };
}
