export const importFields = {
  username: ["PPPoE ID", "ID/IP", "UserName", "PPPoE Username"],
  client_code: ["Customer Code", "C.Code", "Client Code"],
  legacy_client_code: ["Legacy Client Code", "Old Customer ID", "Old Customer Code", "Old Client Code"],
  name: ["Client Name", "Name", "Customer Name"],
  phone: ["Mobile", "Phone", "Mobile Number"],
  zone: ["Zone"],
  package_name: ["Package", "Package Name"],
  package_id: ["Package ID"],
  speed: ["Speed", "Bandwidth"],
  profile: ["Profile", "MikroTik Profile"],
  monthly_bill: ["Monthly Bill", "M.Bill"],
  expire_date: ["Expiry Date", "Ex.Date", "Exp.Date"],
  balance_due: ["Balance Due", "BalanceDue"],
  billing_status: ["Billing Status", "B.Status"],
  billing_day: ["Billing Day", "Billing Date"],
  address: ["Address"],
  email: ["Email"],
  connection_date: ["Connection Date"],
} as const;
export type Field = keyof typeof importFields;
export type ImportRow = Partial<Record<Field, string>>;
export type Table = { headers: string[]; rows: string[][] };
export const chunkSize = 250;
export const scannedPdfError =
  "This PDF has no selectable text. Please upload a text-based PDF, CSV, or Excel file.";
export const clean = (s: unknown) =>
  String(s ?? "")
    .trim()
    .replace(/\s*\(optional\)\s*$/i, "")
    .trim();
export const headerKey = (s: string) =>
  clean(s)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s._/()-]+/g, "");
export function detectField(header: string): Field | "" {
  const key = headerKey(header);
  return (
    (Object.keys(importFields) as Field[]).find((f) =>
      [f, ...importFields[f]].some((a) => headerKey(a) === key),
    ) ?? ""
  );
}
export function suggestMapping(headers: string[]) {
  const used = new Set<Field>();
  return headers.map((h) => {
    const f = detectField(h);
    if (!f || used.has(f)) return "";
    used.add(f);
    return f;
  });
}
export function csvTable(text: string, limit: number): Table {
  const records: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  const endField = () => {
    row.push(field);
    field = "";
    closed = false;
  };
  const endRow = () => {
    endField();
    if (row.some((v) => v.trim())) records.push(row);
    row = [];
    if (records.length > limit + 1)
      throw Error("This file exceeds the configured row limit.");
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (c === ",") endField();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed && !c.trim()) continue;
    else if (closed || c === '"') throw Error("Invalid quote in CSV.");
    else field += c;
  }
  if (quoted) throw Error("CSV contains an unclosed quoted value.");
  endRow();
  return toTable(records, limit);
}
export function toTable(records: string[][], limit: number): Table {
  const [head, ...rows] = records;
  if (!head?.some((h) => h.trim()) || !rows.length)
    throw Error("Include a header row and at least one client.");
  if (rows.length > limit)
    throw Error("This file exceeds the configured row limit.");
  if (
    head.length > 128 ||
    rows.some(
      (v) =>
        v.length > head.length && v.slice(head.length).some((x) => x.trim()),
    )
  )
    throw Error("Check the column count in the source file.");
  return { headers: head.map((v) => clean(v.replace(/^\uFEFF/, ""))), rows };
}
export function mappedRow(
  values: string[],
  mapping: (Field | "")[],
): ImportRow {
  const out: ImportRow = {};
  mapping.forEach((k, i) => {
    if (k && clean(values[i])) out[k] = clean(values[i]);
  });
  return out;
}
function dateValue(v: string) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v),
    local = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/.exec(v);
  if (!iso && !local) return "";
  const [y, m, d] = iso
    ? [+iso[1], +iso[2], +iso[3]]
    : [+local![3], +local![2], +local![1]];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
    ? dt.toISOString().slice(0, 10)
    : "";
}
export function normalizeRow(raw: unknown) {
  const row: ImportRow = {},
    issues: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { row, issues: ["Invalid row."] };
  for (const [key, value] of Object.entries(raw)) {
    const field = detectField(key);
    if (!field || value === null || value === "") continue;
    if (!["string", "number"].includes(typeof value)) {
      issues.push("Invalid " + field);
      continue;
    }
    if (field === "legacy_client_code" && typeof value !== "string") {
      issues.push("Enter Legacy Client Code as text to preserve the exact identifier.");
      continue;
    }
    const v = field === "legacy_client_code" ? String(value).trim() : clean(value);
    if (
      v.length >
      (field === "address"
        ? 500
        : field === "username"
          ? 100
          : field === "client_code"
            ? 60
            : field === "legacy_client_code"
              ? 64
              : 254)
    ) {
      issues.push("Value too long: " + field);
      continue;
    }
    if (v) row[field] = v;
  }
  if (!row.username && !row.name)
    issues.push("Enter a PPPoE ID or client name.");
  if (row.legacy_client_code && !/^[A-Za-z0-9+][A-Za-z0-9._/+-]{0,63}$/.test(row.legacy_client_code))
    issues.push("Enter the exact existing Legacy Client Code.");
  if (row.phone && /^1[3-9]\d{8}$/.test(row.phone)) row.phone = "0" + row.phone;
  for (const k of ["expire_date", "connection_date"] as const)
    if (row[k]) {
      const date = dateValue(row[k]);
      if (date) row[k] = date;
      else
        issues.push(
          "Invalid " + importFields[k][0] + ". Use YYYY-MM-DD or DD/MM/YYYY.",
        );
    }
  for (const k of ["monthly_bill", "balance_due"] as const)
    if (row[k]) {
      if (
        !/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(row[k]) ||
        !Number.isSafeInteger(
          Math.round(Number(row[k].replaceAll(",", "")) * 100),
        )
      )
        issues.push("Invalid " + importFields[k][0] + ".");
      else row[k] = row[k].replaceAll(",", "");
    }
  if (
    row.billing_day &&
    (!/^\d{1,2}$/.test(row.billing_day) ||
      +row.billing_day < 1 ||
      +row.billing_day > 31)
  )
    issues.push("Billing day must be 1–31.");
  if (
    row.package_id &&
    (!/^\d+$/.test(row.package_id) ||
      !Number.isSafeInteger(+row.package_id) ||
      +row.package_id < 1)
  )
    issues.push("Invalid package ID.");
  return { row, issues };
}
