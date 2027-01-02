export const cores = [1, 2, 4, 6, 12, 24],
  ratios = [2, 4, 8, 16];
export const colors = [
  "Blue",
  "Orange",
  "Green",
  "Brown",
  "Slate",
  "White",
  "Red",
  "Black",
  "Yellow",
  "Violet",
  "Rose",
  "Aqua",
];
export const tags = [
  "client_code",
  "name",
  "mobile",
  "address",
  "zone",
  "package",
  "expiry_date",
  "billing_status",
] as const;
export const presetChoiceCategories = {
  district: "district",
  upazila: "upazila",
  clientType: "client-type",
  connectionType: "connection-type",
} as const;
export type PresetChoice = keyof typeof presetChoiceCategories;
export const extendedPresets = ["district","upazila","clientType","connectionType","activationDate","billingMonth"] as const;
/** ON fills the field with the staff member who opens the form; it stays editable. */
export const staffPresets = ["connectedBy","assignedTo"] as const;
export const presetNames = [
  "code",
  "username",
  "password",
  "email",
  "status",
  "package",
  "zone",
  ...extendedPresets,
  ...staffPresets,
] as const;
export type Presets = {
  revision: number;
  clean: boolean;
  enabled: Partial<Record<(typeof presetNames)[number], boolean>>;
  prefix: string;
  sequence: number;
  pattern: string;
  loginPrefix: string;
  rule: string;
  fixedSaved: boolean;
  email: string;
  status: string;
  package: string;
  zone: string;
  district: string;
  upazila: string;
  clientType: string;
  connectionType: string;
  activationDate: string;
  billingMonth: string;
  sync: boolean;
  template: string;
};
export const defaults: Presets = {
  revision: 0,
  clean: false,
  enabled: {},
  prefix: "",
  sequence: 1,
  pattern: "prefix",
  loginPrefix: "",
  rule: "random",
  fixedSaved: false,
  email: "",
  status: "",
  package: "",
  zone: "",
  district: "",
  upazila: "",
  clientType: "",
  connectionType: "",
  activationDate: "today",
  billingMonth: "current",
  sync: false,
  template: "{client_code} · {name}",
};
export function validPresetDate(value: string) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function validPresetMonth(value:string) {
  return /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
}
export function presetSuggestion(
  preset:Pick<Presets,"enabled"|"clean"|typeof extendedPresets[number]>|null,
  field:typeof extendedPresets[number],fallback:string,choices:readonly {value:string;label:string}[]=[]
) {
  let value=preset?.enabled[field]===true&&typeof preset[field]==="string"?preset[field]:"";
  if(field==="activationDate")value=value==="today"?fallback:validPresetDate(value)?value:"";
  else if(field==="billingMonth")value=value==="current"?fallback:validPresetMonth(value)?value:"";
  else if(!choices.some(choice=>choice.value===value))value="";
  const label=choices.find(choice=>choice.value===value)?.label??value;
  return {initial:value?(preset?.clean?"":value):fallback,suggestion:preset?.clean&&value?{value,label}:null};
}
/** Only lifecycles that are safe as a starting point for a new client. */
export function presetLifecycle(preset:Pick<Presets,"enabled"|"clean"|"status">|null) {
  if(!preset?.enabled.status||preset.clean)return null;
  const value=preset.status.trim().toLowerCase();
  return (["pending","active","inactive","free"] as const).find(item=>item===value)??null;
}
export function packageSpeedOrder<T extends {name:string;speed_mbps?:number|null;price?:number|null}>(items:readonly T[]) {
  const speed=(item:T)=>Number.isFinite(Number(item.speed_mbps))&&Number(item.speed_mbps)>0?Number(item.speed_mbps):Number.MAX_SAFE_INTEGER;
  return [...items].sort((a,b)=>speed(a)-speed(b)||Number(a.price??0)-Number(b.price??0)||a.name.localeCompare(b.name));
}
export function packageMatches(item:{name:string;speed_mbps?:number|null;price?:number|null},query:string) {
  const words=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text=[item.name,item.speed_mbps!=null?item.speed_mbps+" mbps":"",item.price!=null?String(item.price):""].join(" ").toLocaleLowerCase();
  const numbers:string[]=text.match(/\d+(?:\.\d+)?/g)??[];
  // A typed number means that exact speed or price, so 10 does not also list 100.
  return words.every(word=>/^\d+(?:\.\d+)?$/.test(word)?numbers.includes(word):text.includes(word));
}
export function renderComment(template: string, data: Record<string, unknown>) {
  return template
    .replace(/\{([a-z_]+)\}/g, (_, tag) =>
      tags.includes(tag) ? String(data[tag] ?? "") : "",
    )
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
}
export function firstBill(
  start: string,
  day: number,
  rate: string,
  prorate: boolean,
) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(start) ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31 ||
    !rate ||
    !Number.isFinite(+rate) ||
    +rate < 0
  )
    return null;
  const [y, m] = start.split("-").map(Number),
    joined = Date.parse(start + "T00:00:00Z");
  if (
    !Number.isFinite(joined) ||
    new Date(joined).toISOString().slice(0, 10) !== start
  )
    return null;
  const anchor = (month: number) =>
    Date.UTC(
      y,
      month,
      Math.min(day, new Date(Date.UTC(y, month + 1, 0)).getUTCDate()),
    );
  const i = joined < anchor(m - 1) ? m - 2 : m - 1,
    end = anchor(i + 1),
    days = (end - joined) / 86400000;
  const paisa = Math.round(+rate * 100);
  return {
    days,
    end: new Date(end).toISOString().slice(0, 10),
    amount:
      (prorate
        ? Math.round((paisa * days) / ((end - anchor(i)) / 86400000))
        : paisa) / 100,
  };
}
export type FirstServicePolicy = {
  today: string;
  enabled: boolean;
  history: "none" | "existing" | "unavailable";
  editing: boolean;
};
export function firstServiceQuote(policy: FirstServicePolicy, input: {
  status: string; billingStatus: string; clientType: string; joining: string;
  billingMonth: string; day: number; rate: string;
}) {
  const lower = (v: string) => v.trim().toLowerCase();
  if (!policy.enabled) return {state: "paused" as const};
  if (policy.history === "existing") return {state: "existing" as const};
  if (policy.history === "unavailable") return {state: "unavailable" as const};
  if (lower(input.status) !== "active" || lower(input.billingStatus) !== "active")
    return {state: "deferred" as const};
  if (["free", "personal"].includes(lower(input.clientType))) return {state: "exempt" as const};
  if (!validPresetDate(policy.today) || (input.joining && !validPresetDate(input.joining)) ||
      (input.billingMonth && !validPresetMonth(input.billingMonth))) return {state: "unavailable" as const};
  if ((input.joining && input.joining > policy.today) || input.billingMonth > policy.today.slice(0, 7))
    return {state: "deferred" as const};
  // The permanent writer prorates the current activation cycle, not a
  // backdated joining date or the optional legacy proration flag.
  const estimate = firstBill(policy.today, input.day, input.rate, true);
  if (!estimate) return {state: "unavailable" as const};
  if (estimate.amount <= 0) return {state: "exempt" as const};
  const last = new Date(Date.parse(estimate.end + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  return {state: "estimate" as const, start: policy.today, last, ...estimate};
}
export type Trace = {
  source_label: string;
  upstream_cores: number | null;
  splitter_ratio: number | null;
  splitter_name: string;
  splitter_port: number | null;
  revision: number;
};
export type EntryTools = {
  trace: Trace | null;
  sources: string[];
  splitters: string[];
  day: number;
  individual: boolean;
  prorate: boolean;
  firstService?: FirstServicePolicy;
  invoice: string | null;
};
export function readTrace(f: FormData): Trace {
  const read = (key: string) => String(f.get(key) ?? "").trim();
  const source_label = read("source_label"),
    splitter_name = read("splitter_name"),
    upstream_cores = read("upstream_cores")
      ? Number(read("upstream_cores"))
      : null,
    splitter_ratio = read("splitter_ratio")
      ? Number(read("splitter_ratio"))
      : null,
    splitter_port = read("splitter_port")
      ? Number(read("splitter_port"))
      : null,
    revision = Number(read("trace_revision"));
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    source_label.length > 180 ||
    splitter_name.length > 100 ||
    /[\x00-\x1f]/.test(source_label + splitter_name) ||
    (upstream_cores !== null && !cores.includes(upstream_cores)) ||
    (splitter_ratio !== null && !ratios.includes(splitter_ratio)) ||
    (splitter_port !== null &&
      (!Number.isInteger(splitter_port) ||
        !splitter_name ||
        !splitter_ratio ||
        splitter_port < 1 ||
        splitter_port > splitter_ratio))
  )
    throw Error(
      "Invalid fiber details. Choose a splitter, ratio and a port within its range.",
    );
  return {
    source_label,
    splitter_name,
    upstream_cores,
    splitter_ratio,
    splitter_port,
    revision,
  };
}
