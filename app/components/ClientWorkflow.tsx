import { useUiLanguage } from "../lib/use-ui-language";
import { ClientFieldIcon } from "./ClientFormPresentation";
import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  colors,
  cores,
  ratios,
  firstBill,
  firstServiceQuote,
  type EntryTools,
  type Trace,
} from "../lib/client-workflow";
import { clientLifecycle, clientLifecycleOptions, displayedLifecycle, lifecyclePair, lifecycleSnapshot, lifecycleTransition, type LifecyclePair, type ClientLifecycle } from "../lib/client-lifecycle";
import type { entryPresets } from "../lib/onboarding-settings.server";
type Choice = { value: string; label: string };
export function Chips({
  items,
  active,
  onPick,
}: {
  items: Choice[];
  active: string;
  onPick: (v: string) => void;
}) {
  return (
    <div className="workflow-chips">
      {items.map((i) => (
        <button
          type="button"
          key={i.value}
          aria-pressed={i.value === active}
          onClick={() => onPick(i.value)}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}
export function FiberTrace({
  value: t,
  sources,
  splitters,
}: {
  value: Trace;
  sources: string[];
  splitters: string[];
}) {
  const { t:translate } = useUiLanguage();
  const [core, setCore] = useState(String(t.upstream_cores ?? "")),
    [ratio, setRatio] = useState(String(t.splitter_ratio ?? ""));
  return (
    <fieldset className="workflow-block" data-field="fiber-trace">
      <legend>{translate("Optical fiber trace")}</legend>
      <input type="hidden" name="trace_revision" value={t.revision} />
      <label className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="fiber_code"/>{translate("Fiber Source / Previous Link")}</span>
        <input
          name="source_label"
          list="fiber-sources"
          placeholder={translate("OLT / PON, TJ box or parent link")}
          maxLength={180}
          defaultValue={t.source_label}
        />
        <datalist id="fiber-sources">
          {sources.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </label>
      <div className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="fiber_code"/>{translate("Upstream Link Core Count")}</span>
        <input name="upstream_cores" type="hidden" value={core} />
        <Chips
          items={cores.map((n) => ({ value: String(n), label: n + " " + translate("Core") }))}
          active={core}
          onPick={(v) => setCore(v === core ? "" : v)}
        />
      </div>
      <div className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="network"/>{translate("Splitter ratio")}</span>
        <input name="splitter_ratio" type="hidden" value={ratio} />
        <Chips
          items={ratios.map((n) => ({ value: String(n), label: "1:" + n }))}
          active={ratio}
          onPick={(v) => setRatio(v === ratio ? "" : v)}
        />
      </div>
      <label className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="network"/>{translate("Splitter Name / ID")}</span>
        <input
          name="splitter_name"
          list="splitter-names"
          defaultValue={t.splitter_name}
          maxLength={100}
        />
        <datalist id="splitter-names">
          {splitters.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </label>
      <label className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="network"/>{translate("Splitter Port")}</span>
        <input
          name="splitter_port"
          type="number"
          min={1}
          max={ratio || undefined}
          defaultValue={t.splitter_port ?? ""}
        />
      </label>
    </fieldset>
  );
}
export function CoreColor({
  value,
  label,
  required,
}: {
  value?: string;
  label: string;
  required: boolean;
}) {
  return (
    <label className="client-form-field">
      <span className="jos-field-caption">
        <ClientFieldIcon field="core_color"/>{label}
        {required && <em className="client-required" aria-hidden="true">*</em>}
      </span>
      <input
        name="core_color"
        required={required}
        defaultValue={value ?? ""}
        list="core-colors"
        placeholder="Select or type"
      />
      <datalist id="core-colors">
        {colors.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </label>
  );
}
export function ClientStatus({
  name,
  items,
  initial,
  required,
  invoice,
  onPick,
}: {
  items: Choice[];
  name: "billing_status";
  initial: string;
  required: boolean;
  invoice: string | null;
  onPick: (s: string) => void;
}) {
  const { t } = useUiLanguage();
  const [value, set] = useState(initial);
  return (
    <div className="client-form-field workflow-wide">
      <span className="jos-field-caption">
        <ClientFieldIcon field="client_type"/>{t("Client Status")}{required && <em className="client-required" aria-hidden="true">*</em>}
      </span>
      <Chips
        items={items.map(item=>({...item,label:t(item.label)}))}
        active={value}
        onPick={(v) => {
          set(v);
          onPick(v);
        }}
      />
      <select
        className="workflow-native"
        aria-label={t("Client Status")}
        name={name}
        required={required}
        value={value}
        onChange={(e) => {
          set(e.target.value);
          onPick(e.target.value);
        }}
      >
        <option value="">Select status</option>
        {value && !items.some((x) => x.value === value) && (
          <option hidden value={value}>
            Keep saved value
          </option>
        )}
        {items.map((x) => (
          <option key={x.value} value={x.value}>
            {x.label}
          </option>
        ))}
      </select>
      {invoice && (
        <span className="workflow-invoice">
          {t("Billing Status")} · {t("Latest invoice")} <strong>{t(invoice)}</strong>
        </span>
      )}
    </div>
  );
}
export function ClientLifecycleStatus({ initial, creating=false, start, required, invoice, items, onPick, suggestActivation=false }: {
  initial: LifecyclePair; creating?:boolean; start?:ClientLifecycle; required:boolean; invoice:string|null;
  items:Choice[]; onPick:(pair:LifecyclePair)=>void; suggestActivation?:boolean;
}) {
  const {t,language}=useUiLanguage();
  const actual=displayedLifecycle(initial);
  const [chosen,setChosen]=useState<ClientLifecycle|null>(creating?start??"pending":null);
  const selected=chosen??actual;
  const next=chosen?lifecycleTransition(chosen,creating?undefined:initial):initial;
  const available=(value:ClientLifecycle)=>{
    if(!creating&&actual==="left"&&value!=="left"&&value!=="active")return false;
    const target=lifecycleTransition(value,creating?undefined:initial).billing_status;
    return !creating&&target===initial.billing_status || items.some(item=>item.value===target);
  };
  const pick=(value:ClientLifecycle)=>{
    if(!available(value))return;
    setChosen(value);onPick(lifecycleTransition(value,creating?undefined:initial));
  };
  return <div className="client-form-field workflow-wide client-lifecycle">
    <span className="jos-field-caption"><ClientFieldIcon field="client_type"/>{t("Client Status")}{required&&<em className="client-required" aria-hidden="true">*</em>}</span>
    <div className="client-lifecycle-options" role="group" aria-label={t("Client Status")}>
      {clientLifecycleOptions.map(item=><button type="button" key={item.value} data-lifecycle={item.value}
        aria-pressed={selected===item.value} disabled={!available(item.value)} onClick={()=>pick(item.value)}>{t(item.label)}</button>)}
    </div>
    {!creating&&!chosen&&(!actual||!["pending","active","inactive","left","free"].includes(initial.billing_status.trim().toLowerCase()))&&<small role="status">{language==="bn"?"সংরক্ষিত অবস্থা":"Saved status"}: {t(initial.status||"—")} · {t(initial.billing_status||"—")}. {language==="bn"?"আগের মান অপরিবর্তিত থাকবে।":"The saved values will stay unchanged."}</small>}
    {suggestActivation&&selected==="pending"&&<small>{language==="bn"?"গ্রাহক অনুমোদন করতে Active নির্বাচন করুন।":"Select Active to approve this client."}</small>}
    {!creating&&chosen&&<small>{language==="bn"?"ইন্টারনেট চালু/বন্ধ আলাদা নিয়ন্ত্রণে রয়েছে; সংযোগের অবস্থা যাচাই করুন।":"Internet ON/OFF has its own control; verify the connection separately."}</small>}
    <select className="workflow-native" aria-label={t("Client Status")} value={selected??""}
      onChange={e=>{const value=clientLifecycle(e.target.value);if(value)pick(value);}}>
      <option value="">{t("Keep saved value")}</option>
      {clientLifecycleOptions.map(item=><option key={item.value} value={item.value} disabled={!available(item.value)}>{t(item.label)}</option>)}
    </select>
    <input type="hidden" name="client_lifecycle" value={chosen??""}/>
    {!creating&&<input type="hidden" name="client_lifecycle_previous" value={lifecycleSnapshot(lifecyclePair(initial))}/>}
    <input type="hidden" name="billing_status" value={next.billing_status}/>
    {invoice&&<span className="workflow-invoice">{t("Billing Status")} · {t("Latest invoice")} <strong>{t(invoice)}</strong></span>}
  </div>;
}
export function Cycle({
  tools,
  initial,
  required,
  rate,
  joining,
  status = "active",
  billingStatus = "",
  clientType = "",
  billingMonth = "",
  savedBillingStatus = "pending",
  savedClientType = "",
}: {
  tools: EntryTools;
  initial?: string;
  required: boolean;
  rate: string;
  joining: string;
  status?: string;
  billingStatus?: string;
  clientType?: string;
  billingMonth?: string;
  savedBillingStatus?: string;
  savedClientType?: string;
}) {
  const { t } = useUiLanguage();
  const root = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState(joining),
    [price, setPrice] = useState(rate),
    [expiry, setExpiry] = useState(""),
    [month, setMonth] = useState(billingMonth),
    [serviceStatus, setServiceStatus] = useState(status),
    [serviceBilling, setServiceBilling] = useState(savedBillingStatus),
    [serviceType, setServiceType] = useState(savedClientType),
    [formReady, setFormReady] = useState(false);
  const [mode, setMode] = useState(tools.individual ? "client" : "month"),
    [day, setDay] = useState(
      initial ??
        (tools.individual
          ? joining.slice(-2).replace(/^0/, "")
          : String(tools.day)),
    );
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    const read = (name: string) =>
      (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
    const update = () => {
      setStart(form.elements.namedItem("connection_date") ? read("connection_date") : tools.firstService ? joining : "");
      setExpiry(read("expire_date"));
      setMonth(form.elements.namedItem("billing_start_month") ? read("billing_start_month") : billingMonth);
      setServiceStatus(form.elements.namedItem("status") ? read("status") : status);
      setServiceBilling(form.elements.namedItem("billing_status") ? read("billing_status") : savedBillingStatus);
      setServiceType(form.elements.namedItem("client_type") ? read("client_type") : savedClientType);
      setFormReady(true);
      setPrice(
        form.querySelector<HTMLInputElement>(
          "#new-client-monthly-bill,#edit-client-monthly-bill",
        )?.value ?? (tools.firstService ? rate : ""),
      );
    };
    update();
    form.addEventListener("input", update);
    form.addEventListener("change", update);
    return () => {
      form.removeEventListener("input", update);
      form.removeEventListener("change", update);
    };
  }, [rate,joining,billingMonth,status,billingStatus,clientType,savedBillingStatus,savedClientType,tools.firstService]);
  const chosen = Number(day || expiry.slice(8) || tools.day),
    effective = tools.individual ? chosen : tools.day;
  const estimate = firstBill(start, effective, price, tools.prorate);
  const firstService = tools.firstService;
  const serviceDay = tools.individual
    ? Number(day || (firstService?.editing ? "" : expiry.slice(8)) || tools.day) : tools.day;
  const quote = firstService ? firstServiceQuote(firstService, {
    status: formReady ? serviceStatus : "", billingStatus: serviceBilling, clientType: serviceType,
    joining: start, billingMonth: month, day: serviceDay, rate: price
  }) : undefined;
  const quoteLabels = {
    paused: "Automatic billing is not active",
    existing: "Invoice history exists; no new first bill",
    unavailable: "First bill estimate unavailable",
    deferred: "Estimate available at eligible activation",
    exempt: "No first service charge"
  };
  return (
    <div ref={root} className="workflow-wide client-form-field">
      <label className="client-form-field">
        <span className="jos-field-caption"><ClientFieldIcon field="billing_day"/>{t("Billing Day")}{required && <em className="client-required" aria-hidden="true">*</em>}</span>
        <select
          name="billing_day"
          required={required}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        >
          <option value="">{t(firstService?.editing ? "Use default billing day" : "Use day from Expire Date")}</option>
          {Array.from({ length: 31 }, (_, i) => (
            <option key={i + 1}>{i + 1}</option>
          ))}
        </select>
      </label>
      <div className="client-form-field client-cycle" role="group" aria-label={t("Billing Cycle")}>
        <span className="jos-field-caption"><ClientFieldIcon field="billing_day"/>{t("Billing Cycle")}</span>
      <Chips
        active={mode}
        items={[
          { value: "month", label: t("Month to Month") },
          { value: "client", label: t("Day to Day") },
        ]}
        onPick={(v) => {
          setMode(v);
          setDay(
            v === "month"
              ? String(tools.day)
              : String(Number(start.slice(8)) || ""),
          );
        }}
      />
      </div>
      <div className="client-form-field client-first-bill">
        <span className="jos-field-caption"><ClientFieldIcon field="bill"/>{t("First Bill Estimate")}</span>
        <output aria-live="polite">
          {quote ? quote.state === "estimate" ? <>
            <span>{quote.start.split("-").reverse().join("-")} → {quote.last.split("-").reverse().join("-")}</span>
            <b>{quote.days} {t("days")} · ৳ {quote.amount.toLocaleString("en-BD",{minimumFractionDigits:2,maximumFractionDigits:2})}</b>
            <span>{t("Base estimate at activation, before discount and VAT")}</span>
          </> : t(quoteLabels[quote.state]) : estimate ? <>
            <span>{start} → {estimate.end}</span>
            <b>{estimate.days} {t("days")} · ৳{estimate.amount.toFixed(2)}{!tools.prorate && " · "+t("Full month")}</b>
          </> : "—"}
        </output>
      </div>
      {!tools.individual && chosen !== tools.day && (
        <small>{t("Fixed schedule bills all clients on day")} {tools.day}. {t("The selected day applies in Day to Day mode.")}</small>
      )}
    </div>
  );
}
type P = Awaited<ReturnType<typeof entryPresets>>;
export function useEntryDefaults(
  p: P,
  originalCode: string,
  originalUser: string,
) {
  const [fields, setFields] = useState<Record<string, string>>({}),
    [random, setRandom] = useState("");
  function change(k: string, v: string) {
    setFields((old) => ({ ...old, [k]: v }));
  }
  const generate = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
  useEffect(() => {
    if (p?.enabled.password && p.rule === "random") setRandom(generate());
  }, [p?.revision]);
  const choose = (name: string, preset: string, fallback = "") =>
    fields[name] ?? (p?.clean ? "" : p ? preset : fallback);
  const code = choose(
    "client_code",
    p?.enabled.code ? p.next : "",
    originalCode,
  );
  const digits = (fields.mobile_number || "").replace(/\D/g, "");
  const username =
    p?.pattern === "mobile"
      ? digits
      : p?.pattern === "name"
        ? (fields.name || "").replace(/\s/g, "") + code
        : code
          ? p?.loginPrefix + code
          : "";
  const secret =
    p?.rule === "mobile"
      ? digits.length >= 6
        ? digits.slice(-6)
        : ""
      : random;
  const fixed =
    !!p?.enabled.password &&
    p.rule === "fixed" &&
    fields.pppoe_secret === undefined &&
    (!p.clean || fields.use_fixed === "yes");
  const hint = (name: string, label: string, value: string): ReactNode =>
    p?.clean && value ? (
      <div className="workflow-chips">
        <button type="button" onClick={() => change(name, value)}>
          {label}
        </button>
      </div>
    ) : null;
  const props = (name: string, value: string) => ({
    name,
    value,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      change(name, e.target.value),
  });
  return {
    change,
    code: props("client_code", code),
    login: props(
      "username",
      choose("username", p?.enabled.username ? username : "", originalUser),
    ),
    email: props("email", choose("email", p?.enabled.email ? p.email : "")),
    password: props(
      "pppoe_secret",
      choose("pppoe_secret", p?.enabled.password ? secret : ""),
    ),
    fixed,
    generate: () => change("pppoe_secret", generate()),
    codeHint: p?.enabled.code && hint("client_code", p.next, p.next),
    userHint: p?.enabled.username && hint("username", username, username),
    emailHint: p?.enabled.email && hint("email", p.email, p.email),
    passHint:
      p?.enabled.password &&
      (p.rule === "fixed"
        ? hint("use_fixed", "Use default", "yes")
        : hint("pppoe_secret", "Use preset", secret)),
  };
}
