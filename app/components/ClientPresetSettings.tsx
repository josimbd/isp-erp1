import { Form, Link, useFetcher } from "react-router";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { tags, renderComment, presetChoiceCategories, type PresetChoice, type Presets } from "../lib/client-workflow";
import type { presetOptions } from "../lib/onboarding-settings.server";
import {useUiLanguage} from "../lib/use-ui-language";
import { Chips } from "./ClientWorkflow";
type Options = NonNullable<Awaited<ReturnType<typeof presetOptions>>>;
function SyncButton({ revision }: { revision: number }) {
  const fetcher = useFetcher<{
      done?: boolean;
      state?: string;
      cursor?: number;
    }>(),
    [running, setRunning] = useState(false),
    [counts, setCounts] = useState({ updated: 0, unchanged: 0, failed: 0 });
  const last = useRef(0);
  const submit = (cursor: number) =>
    fetcher.submit(
      {
        intent: "sync-comments",
        revision: String(revision),
        cursor: String(cursor),
      },
      { method: "post" },
    );
  useEffect(() => {
    if (!running || fetcher.state !== "idle" || !fetcher.data) return;
    const { done, state, cursor } = fetcher.data;
    if (done || !cursor) {
      setRunning(false);
      return;
    }
    if (cursor <= last.current) return;
    last.current = cursor;
    const key = state === "updated" || state === "unchanged" ? state : "failed";
    setCounts((c) => ({ ...c, [key]: c[key] + 1 }));
    submit(cursor);
  }, [running, fetcher.state, fetcher.data]);
  return (
    <section>
      <button
        type="button"
        onClick={() => {
          if (running) {
            setRunning(false);
            return;
          }
          last.current = 0;
          setCounts({ updated: 0, unchanged: 0, failed: 0 });
          setRunning(true);
          submit(0);
        }}
      >
        {running
          ? "Stop after this client"
          : "Sync All Comments to MikroTik Now"}
      </button>
      <p role="status">
        {running ? "Keep this page open · " : ""}Updated {counts.updated} ·
        Unchanged {counts.unchanged} · Skipped or unconfirmed {counts.failed}
      </p>
    </section>
  );
}
export function PresetSettings({ data }: { data: Options }) {
  const {t}=useUiLanguage();
  const { p, allow } = data;
  const [active, setActive] = useState(p.enabled),
    [template, setTemplate] = useState(p.template),
    [sync, setSync] = useState(p.sync),
    [rule, setRule] = useState(p.rule),
    [pattern, setPattern] = useState(p.pattern),
    [activation,setActivation]=useState(p.activationDate==="today"?"today":"fixed"),
    [billingMonth,setBillingMonth]=useState(p.billingMonth==="current"?"current":"fixed");
  function row(
    key: keyof Presets["enabled"],
    label: string,
    children: ReactNode,
  ) {
    return (
      <section data-field={"preset-" + key}>
        <label className="preset-toggle">
          <input
            type="checkbox"
            name={"on_" + key}
            checked={!!active[key]}
            onChange={(e) => setActive({ ...active, [key]: e.target.checked })}
          />
          {label}
          <strong>{active[key] ? "ON" : "OFF"}</strong>
        </label>
        <div hidden={!active[key]}>{children}</div>
      </section>
    );
  }
  return (
    <div className="preset-panel">
      <Form method="post" autoComplete="off">
        <input type="hidden" name="intent" value="presets" />
        <input type="hidden" name="revision" value={p.revision} />
        <input type="hidden" name="extended_presets" value="1"/>
        <h2>Client Form Presets</h2>
        <label>
          <input type="checkbox" name="clean" defaultChecked={p.clean} /> Start
          empty and show preset chips
        </label>
        <div className="preset-grid">
          {row(
            "code",
            "Client Code",
            <>
              <label>
                Prefix
                <input name="prefix" maxLength={32} defaultValue={p.prefix} />
              </label>
              <label>
                Starting number
                <input
                  type="number"
                  name="sequence"
                  min={0}
                  defaultValue={p.sequence}
                />
              </label>
            </>,
          )}
          {row(
            "username",
            "PPPoE Username",
            <>
              <label>
                Pattern
                <select
                  name="pattern"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                >
                  <option value="prefix">Prefix + Code</option>
                  <option value="mobile">Mobile</option>
                  <option value="name">Name + Code</option>
                </select>
              </label>
              <label hidden={pattern !== "prefix"}>
                Prefix
                <input
                  name="loginPrefix"
                  maxLength={32}
                  defaultValue={p.loginPrefix}
                />
              </label>
              {pattern === "prefix" && <small>{t("Leave the prefix empty to use the Client Code exactly as typed.")}</small>}
            </>,
          )}
          {row(
            "password",
            "PPPoE Password",
            <>
              <label>
                Rule
                <select
                  name="rule"
                  value={rule}
                  onChange={(e) => setRule(e.target.value)}
                >
                  <option value="random">Auto Random</option>
                  <option value="fixed">Fixed Default</option>
                  <option value="mobile">Mobile Last 6 Digits</option>
                </select>
              </label>
              {rule === "fixed" && (
                <label>
                  Encrypted default
                  <input
                    name="fixed"
                    autoComplete="new-password"
                    type="password"
                    maxLength={256}
                    placeholder={
                      p.fixedSaved ? "Leave blank to keep current" : ""
                    }
                  />
                </label>
              )}
            </>,
          )}
          {row(
            "email",
            "Default Email",
            <label>
              Email
              <input
                name="email"
                type={active.email ? "email" : "text"}
                defaultValue={p.email}
              />
            </label>,
          )}
          {row(
            "status",
            "Default Client Status",
            <select
              aria-label="Default Client Status"
              name="status"
              defaultValue={p.status}
            >
              <option value="">Select</option>
              {data.statuses.map((i) => (
                <option key={i.value} value={i.value}>
                  {i.label}
                </option>
              ))}
            </select>,
          )}
          {(["package", "zone"] as const).map((k) => (
            <div key={k}>
              {row(
                k,
                k === "package" ? "Default Package" : "Default Zone",
                <select
                  aria-label={"Default " + k}
                  name={k}
                  defaultValue={p[k]}
                >
                  <option value="">Select</option>
                  {(k === "package" ? data.packages : data.zones).map((i) => (
                    <option value={i.id} key={i.id}>
                      {i.name}
                    </option>
                  ))}
                </select>,
              )}
            </div>
          ))}
          {(Object.keys(presetChoiceCategories) as PresetChoice[]).map(key=>{
            const labels={district:"Default District",upazila:"Default Upazila / Thana",clientType:"Default Client Type",connectionType:"Default Connection Type"};
            return <div key={key}>{row(key,t(labels[key]),<select aria-label={t(labels[key])} name={key} defaultValue={p[key]}>
              <option value="">{t("Select")}</option>{data.choices[key].map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
            </select>)}</div>;
          })}
          {([["connectedBy","Default Connected By"],["assignedTo","Default Assign To"]] as const).map(([key,label])=><div key={key}>
            {row(key,t(label),<small>{t("The staff member who opens the form is filled in. It can be changed before saving.")}</small>)}
          </div>)}
          {row("activationDate",t("Default Activation Date"),<>
            <select aria-label={t("Default Activation Date")} value={activation} onChange={e=>setActivation(e.target.value)}>
              <option value="today">{t("Current date")}</option><option value="fixed">{t("Specific date")}</option>
            </select>
            {activation==="today"?<input type="hidden" name="activationDate" value="today"/>:<input aria-label={t("Specific date")} name="activationDate" type="date" defaultValue={p.activationDate==="today"?"":p.activationDate}/>}
          </>)}
          {row("billingMonth",t("Default Billing Start Month"),<>
            <select aria-label={t("Default Billing Start Month")} value={billingMonth} onChange={e=>setBillingMonth(e.target.value)}>
              <option value="current">{t("Current month")}</option><option value="fixed">{t("Specific month")}</option>
            </select>
            {billingMonth==="current"?<input type="hidden" name="billingMonth" value="current"/>:<input aria-label={t("Specific month")} name="billingMonth" type="month" defaultValue={p.billingMonth==="current"?"":p.billingMonth}/>}
          </>)}
        </div>
        {allow && (
          <section data-field="comment-template">
            <h2>MikroTik PPPoE Comments</h2>
            <label>
              <input
                name="sync"
                type="checkbox"
                checked={sync}
                onChange={(e) => setSync(e.target.checked)}
              />{" "}
              Auto-sync on authorized client saves
            </label>
            {sync ? (
              <>
                <label>
                  Template
                  <input
                    name="template"
                    maxLength={256}
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                  />
                </label>
                <Chips
                  active=""
                  items={tags.map((t) => ({ value: t, label: "{" + t + "}" }))}
                  onPick={(tag) =>
                    setTemplate((template + " {" + tag + "}").trim())
                  }
                />
                <output>
                  WinBox preview · JupiterBD ERP customer 101 |{" "}
                  {renderComment(template, {
                    client_code: "101",
                    name: "Sample Client",
                    mobile: "01•••••••••",
                    address: "Sample Road",
                    zone: "North",
                    package: "Home",
                    expiry_date: "2027-01-15",
                    billing_status: "Due",
                  })}{" "}
                  | [signature]
                </output>
                <small>
                  Only verified ERP accounts over API-SSL or HTTPS REST.
                  Selected details will be visible to router administrators.
                </small>
              </>
            ) : (
              <input type="hidden" name="template" value={template} />
            )}
          </section>
        )}
        <button type="submit">Save presets</button>
      </Form>
      {allow && p.sync && sync && template === p.template && (
        <SyncButton revision={p.revision} />
      )}
    </div>
  );
}
export type Schedule = {
  generation_mode: string;
  fixed_billing_day: number;
  invoice_due_day: number;
  enabled: number;
  billing_hour: number;
  billing_minute: number;
  notify_sms: number;
  notify_email: number;
  prorate: boolean;
  free_zero_invoice?: boolean;
  revision: string;
  permanent: boolean;
};
export function BillingPolicy({ data: d }: { data: Schedule }) {
  const {t}=useUiLanguage();
  const f = useFetcher<{ success: boolean; error?: string }>(),
    [mode, setMode] = useState(d.generation_mode),
    [prorate, setProrate] = useState(d.prorate),
    [freeZero, setFreeZero] = useState(!!d.free_zero_invoice),
    [day, setDay] = useState(String(d.fixed_billing_day)),
    [revision,setRevision]=useState(d.revision);
  useEffect(()=>{setMode(d.generation_mode);setProrate(d.prorate);setFreeZero(!!d.free_zero_invoice);setDay(String(d.fixed_billing_day));setRevision(d.revision);},[d.revision]);
  return (
    <section className="preset-panel">
      <h2>Billing Cycle &amp; Proration Policy</h2>
      <Chips
        active={mode}
        items={[
          { value: "monthly_fixed_date", label: "Start of the Month" },
          { value: "client_billing_date", label: "Day to Day" },
        ]}
        onPick={setMode}
      />
      <label>
        {mode === "client_billing_date"
          ? "Fallback day"
          : "Monthly billing day"}
        <select value={day} onChange={(e) => setDay(e.target.value)}>
          {Array.from({ length: 31 }, (_, i) => (
            <option key={i + 1}>{i + 1}</option>
          ))}
        </select>
      </label>
      <Chips
        active={String(prorate)}
        items={[
          { value: "true", label:t(d.permanent?"Prorate late connections found by the monthly scheduler":"Auto-Prorate First Bill") },
          { value: "false", label:t(d.permanent?"Full month for late connections":"Full Month") },
        ]}
        onPick={(v) => setProrate(v === "true")}
      />
      <Chips
        active={String(freeZero)}
        items={[
          { value: "true", label: t("Free clients: ৳0 monthly record") },
          { value: "false", label: t("Free clients: no monthly record") },
        ]}
        onPick={(v) => setFreeZero(v === "true")}
      />
      <button
        type="button"
        disabled={!revision||f.state !== "idle"}
        onClick={() =>
          f.submit(
            {
              expected_revision:revision,
              generation_mode: mode,
              billing_day: Number(day),
              prorate_activation: prorate,
              free_zero_invoice: freeZero,
              enabled: d.permanent||!!d.enabled,
              due_day: d.invoice_due_day,
              billing_hour: d.billing_hour,
              billing_minute: d.billing_minute,
              notify_sms: !!d.notify_sms,
              notify_email: !!d.notify_email,
            },
            {
              method: "post",
              action: "/api/monthly-billing-settings",
              encType: "application/json",
            },
          )
        }
      >
        Save billing policy
      </button>{" "}
      <Link to="/billing/run">Schedule &amp; invoice preview</Link>
      {f.data && (
        <p role="status">
          {f.data.success ? t("Billing policy saved") : t(f.data.error||"Settings could not be saved.")}
        </p>
      )}
    </section>
  );
}

export type Expiration = {
  automatic: boolean;
  time: string;
  grace: number;
  redirect: boolean;
  restrict: boolean;
  profiles: {
    id: number;
    name: string;
    profile_name: string;
    remote_address: string;
  }[];
  saved: {
    router_id: number;
    profile_name: string;
    pool_name: string;
    radius_enabled: number;
    hotspot_enabled: number;
  }[];
};
export function ExpirationPolicy({ data: d }: { data: Expiration }) {
  const [action, setAction] = useState(
    d.automatic
      ? "off"
      : d.restrict && d.saved.length && d.redirect
        ? "profile"
        : "",
  );
  const [router, setRouter] = useState(""),
    [profile, setProfile] = useState("");
  const routers = Array.from(new Map(d.profiles.map((r) => [r.id, r.name])));
  const rows = d.profiles.filter((r) => String(r.id) === router),
    saved = d.saved.find((r) => String(r.router_id) === router);
  const selected = rows.find(
    (r) => r.profile_name === (profile || saved?.profile_name),
  );
  const auto = useFetcher<{ success: boolean; error?: string }>(),
    access = useFetcher<{ saved: boolean }>();
  const [time, setTime] = useState(d.time),
    [grace, setGrace] = useState(d.grace);
  const choices = [
    ...(d.restrict
      ? [
          {
            value: "profile",
            label: "Switch to Expire Pool / Restricted Profile",
          },
        ]
      : []),
    { value: "off", label: "Disable PPPoE Secret" },
  ];
  return (
    <section className="preset-panel" data-field="expired-client">
      <h2>Expired Client MikroTik Action</h2>
      <Chips active={action} items={choices} onPick={setAction} />
      <p>
        Automatic OFF · {d.automatic ? "ON" : "OFF"}
        {d.restrict && " · Bill Due redirect " + (d.redirect ? "ON" : "OFF")}
      </p>
      {action === "profile" && d.restrict && (
        <>
          {d.automatic ? (
            <p>
              Turn off automatic disconnection first.{" "}
              <button
                type="button"
                onClick={() =>
                  auto.submit(
                    {
                      auto_off_enabled: false,
                      auto_off_time_dhaka: d.time,
                      auto_off_grace_days: d.grace,
                    },
                    {
                      method: "post",
                      action: "/settings/automatic-activity",
                      encType: "application/json",
                    },
                  )
                }
              >
                Turn off Automatic OFF
              </button>
            </p>
          ) : d.profiles.length ? (
            <access.Form method="post" action="/settings/expired-access">
              <input type="hidden" name="op" value="access" />
              <label>
                Router
                <select
                  name="router"
                  value={router}
                  required
                  onChange={(e) => {
                    setRouter(e.target.value);
                    setProfile("");
                  }}
                >
                  <option value="">Choose router</option>
                  {routers.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {rows.length > 0 && (
                <label>
                  Restricted profile · IP pool
                  <select
                    name="profile"
                    required
                    value={selected?.profile_name ?? ""}
                    onChange={(e) => setProfile(e.target.value)}
                  >
                    <option value="">Choose profile and pool</option>
                    {rows.map((r) => (
                      <option value={r.profile_name} key={r.profile_name}>
                        {r.profile_name} · {r.remote_address}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {selected && (
                <>
                  <input
                    type="hidden"
                    name="pool"
                    value={selected.remote_address}
                  />
                  {saved?.radius_enabled === 1 && (
                    <input type="hidden" name="radius" value="on" />
                  )}
                  {saved?.hotspot_enabled === 1 && (
                    <input type="hidden" name="hotspot" value="on" />
                  )}
                  <button disabled={access.state !== "idle"}>
                    Save router policy
                  </button>
                </>
              )}
              {access.data?.saved && <output>Router policy saved</output>}
            </access.Form>
          ) : (
            <p>Sync a PPPoE profile with a named IP pool first.</p>
          )}
          <Link to="/settings/expired-access#router-policy">
            {d.redirect
              ? "Review Bill Due access and router setup"
              : "Enable Bill Due redirect and check router setup"}
          </Link>
        </>
      )}
      {action === "off" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            auto.submit(
              {
                auto_off_enabled: true,
                auto_off_time_dhaka: time,
                auto_off_grace_days: grace,
                confirmed: true,
              },
              {
                method: "post",
                action: "/settings/automatic-activity",
                encType: "application/json",
              },
            );
          }}
        >
          <label>
            Grace period in days
            <input
              type="number"
              min={0}
              max={90}
              required
              value={grace}
              onChange={(e) => setGrace(Number(e.target.value))}
            />
          </label>
          <label>
            Dhaka time
            <input
              type="time"
              step={300}
              required
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </label>
          <label>
            <input type="checkbox" required /> I confirm automatic disconnection
            of eligible PPPoE clients after grace.
          </label>
          <button disabled={auto.state !== "idle"}>Save Automatic OFF</button>
          <Link to="/settings/automatic-activity">
            Review eligibility or turn off scheduling
          </Link>
        </form>
      )}
      {auto.data && (
        <output>
          {auto.data.success ? "Schedule saved" : auto.data.error}
        </output>
      )}
    </section>
  );
}
