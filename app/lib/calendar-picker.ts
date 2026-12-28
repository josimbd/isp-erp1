// Calendar operations are date-only and use UTC internally for arithmetic.
// Selected HTML values remain local date/datetime strings, without timezone conversion.
export type CalendarDate = { year: number; month: number; day: number };
const MIN_YEAR = 1;
const MAX_YEAR = 9999;
const pad = (n: number, length = 2) => String(n).padStart(length, "0");
export function utcCalendarDate(date: CalendarDate): Date {
  const value = new Date(0);
  value.setUTCFullYear(date.year, date.month - 1, date.day);
  value.setUTCHours(0, 0, 0, 0);
  return value;
}
export function formatCalendarDate(date: CalendarDate): string {
  return `${pad(date.year, 4)}-${pad(date.month)}-${pad(date.day)}`;
}
export function parseCalendarDate(value: string): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(value);
  if (!match) return null;
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const utc = utcCalendarDate(date);
  return date.year >= MIN_YEAR && date.year <= MAX_YEAR &&
    utc.getUTCFullYear() === date.year && utc.getUTCMonth() + 1 === date.month &&
    utc.getUTCDate() === date.day ? date : null;
}
export function todayCalendarDate(now = new Date()): CalendarDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}
export function daysInCalendarMonth(year: number, month: number): number {
  return utcCalendarDate({year, month: month + 1, day: 0}).getUTCDate();
}
export function addCalendarDays(date: CalendarDate, days: number): CalendarDate | null {
  const next = utcCalendarDate(date);
  next.setUTCDate(next.getUTCDate() + days);
  const result = {year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate()};
  return result.year >= MIN_YEAR && result.year <= MAX_YEAR ? result : null;
}
export function addCalendarMonths(date: CalendarDate, months: number): CalendarDate | null {
  const first = utcCalendarDate({...date, day: 1});
  first.setUTCMonth(first.getUTCMonth() + months);
  const year = first.getUTCFullYear(), month = first.getUTCMonth() + 1;
  return year >= MIN_YEAR && year <= MAX_YEAR
    ? {year, month, day: Math.min(date.day, daysInCalendarMonth(year, month))} : null;
}
export function withinCalendarBounds(date: CalendarDate, min: string, max: string): boolean {
  const key = formatCalendarDate(date);
  const lower = parseCalendarDate(min), upper = parseCalendarDate(max);
  return (!lower || key >= formatCalendarDate(lower)) && (!upper || key <= formatCalendarDate(upper));
}
export function calendarYearChoices(year: number, min: string, max: string, now: CalendarDate) {
  const lower = parseCalendarDate(min)?.year ?? Math.max(MIN_YEAR, Math.min(year, now.year) - 100);
  const upper = parseCalendarDate(max)?.year ?? Math.min(MAX_YEAR, Math.max(year, now.year) + 100);
  const first = Math.max(MIN_YEAR, Math.min(year, lower), year - 100);
  const last = Math.min(MAX_YEAR, Math.max(year, upper), year + 100);
  // Limit option count even if a tenant provides extremely distant bounds.
  const choices = Array.from({length: Math.max(0, last - first + 1)}, (_, n) => first + n);
  return Array.from(new Set([lower, ...choices, year, upper].filter(n => n >= MIN_YEAR && n <= MAX_YEAR))).sort((a,b) => a-b);
}
export function localClockTime(now = new Date()): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
