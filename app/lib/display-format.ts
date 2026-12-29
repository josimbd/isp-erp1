/** Presentation only: never use these helpers to parse input or alter ledger values. */
export function displayBdt(value: unknown, options: Intl.NumberFormatOptions = {}): string {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim()) || typeof value === "boolean") return "—";
  const amount = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(amount) ? `৳ ${amount.toLocaleString("en-BD", options)}` : "—";
}

/** Reformat a calendar date without shifting time zones or changing the input/storage value. */
export function displayCalendarDate(value: unknown, withTime = false): string {
  if (typeof value !== "string") return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value.trim());
  if (!match) return "—";
  const [,year,month,day] = match;
  const instant = Date.parse(`${year}-${month}-${day}T00:00:00Z`);
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return "—";
  const date = `${day}-${month}-${year}`;
  const time = withTime ? /^[\d-]{10}[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.|Z|[+-]|$)/.exec(value.trim())?.[1] : undefined;
  return time ? `${date} ${time}` : date;
}

/** Format only values the existing permission checks already authorize. Never unmask a value. */
export function displayMobile(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 64) return "—";
  const phone = value.trim().replace(/[০-৯]/g, digit => String(digit.charCodeAt(0) - 0x09e6));
  if (!/^[+\d\s()\-•●*xX]+$/u.test(phone)) return "—";
  if (/[•●*xX]/u.test(phone)) return phone;
  const compact = phone.replace(/[\s()-]/g, "");
  if (/^01[3-9]\d{8}$/.test(compact)) return `${compact.slice(0, 5)}-${compact.slice(5)}`;
  if (/^\+?8801[3-9]\d{8}$/.test(compact)) {
    const local = compact.replace(/^\+?880/, "");
    return `${compact.startsWith("+") ? "+" : ""}880 ${local.slice(0, 4)}-${local.slice(4)}`;
  }
  return phone;
}
