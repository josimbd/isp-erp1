import { useRef, useState } from "react";
import {
  newDesign,
  renderDesign,
  tags,
  textDefaults,
  themes,
  visibility,
  type Design,
  type Facts,
} from "../lib/expiry-design";
import { fieldLabels, type Template } from "../lib/expired-portal";
import { ExpiredPortal } from "./ExpiredPortal";
const labels = {
  title: "শিরোনাম",
  message: "মূল মেসেজ",
  payment: "কীভাবে বিল দেবেন",
  notice: "উপরের নোটিশ বা অফার",
  footer: "নিচের লেখা",
};
type TextKey = keyof typeof labels;
const sample: Facts = {
  name: "নমুনা গ্রাহক",
  customer_code: "DEMO-01",
  username: "demo-user",
  package: "Home 20 Mbps",
  monthly_bill: "500",
  due: "500",
  expiry_date: "28 Dec 2026",
  lastPaid: "28 Nov 2026",
  invoices: [{ number: "INV-DEMO", amount: "500.00" }],
  reseller: "Demo Reseller",
};
export function ExpiryDesigner({
  template,
  update,
  sampleOnly,
  lookup = true,
}: {
  template: Template;
  update?: (v: Template) => void;
  sampleOnly?: "demo" | "blank";
  lookup?: boolean;
}) {
  const [desktop, setDesktop] = useState(false),
    [known, setKnown] = useState(sampleOnly !== "blank"),
    [reset, setReset] = useState(false);
  const active = useRef<TextKey>("message");
  const inputs = useRef<Partial<Record<TextKey, HTMLTextAreaElement | null>>>({});
  const d = template.design ?? newDesign();
  const patch = (v: Partial<Design>) => update?.({ ...template, design: { ...d, ...v } });
  function insert(tag: string) {
    const key = active.current,
      el = inputs.current[key] ?? inputs.current.message;
    if (!el) return;
    const start = el.selectionStart,
      token = "{" + tag + "}",
      value = el.value.slice(0, start) + token + el.value.slice(el.selectionEnd);
    if (value.length > el.maxLength) return;
    patch({ [el.name]: value });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }
  const visible = template.blocks.filter((b) => b.enabled),
    fields = new Set(visible.flatMap((b) => (b.kind === "info" ? b.fields : [])));
  const facts: Facts = { company: template.identity.name || "Demo ISP" };
  if (known) {
    Object.assign(facts, sample);
    if (!fields.has("due")) {
      delete facts.due;
      delete facts.monthly_bill;
      delete facts.lastPaid;
      delete facts.invoices;
    }
    if (!fields.has("username")) delete facts.username;
    if (!fields.has("client")) delete facts.customer_code;
    if (!fields.has("expiry")) delete facts.expiry_date;
    if (!fields.has("package") || !d.showPackage) delete facts.package;
  }
  const values = {
    mobile: "01*****0000",
    client: facts.customer_code,
    username: facts.username,
    package: facts.package,
    expiry: facts.expiry_date,
    due: facts.due,
  };
  const contact = known ? d.phone || template.identity.helplines.split(",")[0] : "";
  const display = known
    ? { ...d, phone: contact, payment: visible.some((b) => b.kind === "manual") ? d.payment : "" }
    : { ...d, phone: "", whatsapp: "", hours: "", notice: "", footer: "", payment: "" };
  const message = renderDesign(display, facts, known);
  return (
    <div className={sampleOnly ? "ep-static" : "ep-split"}>
      {!sampleOnly && (
        <div className="ep-controls">
          <fieldset>
            <legend>Theme ও রং</legend>
            <div className="ep-swatches">
              {(Object.keys(themes) as Design["theme"][]).map((theme) => (
                <button
                  key={theme}
                  type="button"
                  aria-pressed={theme === d.theme}
                  onClick={() => patch({ theme })}
                >
                  <span style={{ background: "linear-gradient(120deg," + themes[theme].join(",") + ")" }} />
                  {theme}
                </button>
              ))}
            </div>
            <div className="ep-row">
              <input
                type="color"
                aria-label="মূল রং"
                value={d.custom ? d.color : themes[d.theme][0]}
                onChange={(e) => patch({ color: e.target.value, custom: true })}
              />
              <label>
                <input
                  type="checkbox"
                  checked={!d.custom}
                  onChange={(e) => patch({ custom: !e.target.checked })}
                />
                থিমের নিজস্ব রং
              </label>
            </div>
          </fieldset>
          <fieldset>
            <legend>লেখা</legend>
            <small>লেখার ঘরে কার্সর রেখে তথ্য বেছে নিন। অনুমোদিত তথ্য না থাকলে — দেখাবে।</small>
            <div className="ep-row">
              {Object.entries(tags).map(([tag, label]) => (
                <button key={tag} type="button" title={"{" + tag + "}"} onClick={() => insert(tag)}>
                  + {label}
                </button>
              ))}
            </div>
            {(Object.keys(labels) as TextKey[]).map((k) => (
              <div key={k}>
                {k === "notice" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={d.showNotice}
                      onChange={(e) => patch({ showNotice: e.target.checked })}
                    />
                    নোটিশ দেখান
                  </label>
                )}
                {(k !== "notice" || d.showNotice) && (
                  <label>
                    {labels[k]}
                    <textarea
                      name={k}
                      ref={(el) => {
                        inputs.current[k] = el;
                      }}
                      onFocus={() => (active.current = k)}
                      maxLength={k === "title" || k === "footer" ? 180 : 1200}
                      rows={k === "title" || k === "footer" ? 1 : 3}
                      value={d[k]}
                      onChange={(e) => patch({ [k]: e.target.value })}
                    />
                  </label>
                )}
                {k === "payment" && (
                  <small>অনুমোদিত Manual Payment ব্লক চালু থাকলে নির্দেশনা ও bKash/Nagad লোগো দেখা যাবে।</small>
                )}
              </div>
            ))}
            {reset ? (
              <div className="ep-row">
                শুধু খসড়ার লেখা বদলাবেন?
                <button
                  type="button"
                  onClick={() => {
                    patch(textDefaults);
                    setReset(false);
                  }}
                >
                  হ্যাঁ
                </button>
                <button type="button" onClick={() => setReset(false)}>
                  বাতিল
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setReset(true)}>
                Default লেখা
              </button>
            )}
          </fieldset>
          <fieldset>
            <legend>যোগাযোগ</legend>
            <label>
              সাপোর্ট নম্বর
              <input
                type="tel"
                maxLength={25}
                value={d.phone}
                placeholder="ISP হেল্পলাইন"
                onChange={(e) => patch({ phone: e.target.value })}
              />
            </label>
            <label>
              WhatsApp
              <input
                type="tel"
                maxLength={25}
                value={d.whatsapp}
                onChange={(e) => patch({ whatsapp: e.target.value })}
              />
            </label>
            <label>
              সাপোর্টের সময়
              <input value={d.hours} maxLength={180} onChange={(e) => patch({ hours: e.target.value })} />
            </label>
          </fieldset>
          <fieldset>
            <legend>কী দেখাবে</legend>
            {(Object.keys(visibility) as (keyof typeof visibility)[]).map((k) => (
              <label key={k}>
                <input type="checkbox" checked={d[k]} onChange={(e) => patch({ [k]: e.target.checked })} />
                {visibility[k]}
              </label>
            ))}
            <small>
              অতিরিক্ত সেটিংসের Info ব্লকে অনুমতি দেওয়া ফিল্ডগুলোই দেখাবে। পেমেন্টের ইতিহাস শুধু লগইন করা গ্রাহকের জন্য।
            </small>
          </fieldset>
        </div>
      )}
      <aside className="ep-sample" aria-label="Local preview">
        <div className="ep-row">
          {[false, true].map((v) => (
            <button type="button" key={String(v)} aria-pressed={desktop === v} onClick={() => setDesktop(v)}>
              {v ? "Desktop" : "Mobile"}
            </button>
          ))}
          {!sampleOnly &&
            [true, false].map((v) => (
              <button type="button" key={String(v)} aria-pressed={known === v} onClick={() => setKnown(v)}>
                {v ? "গ্রাহক চেনা গেলে" : "না চেনা গেলে"}
              </button>
            ))}
        </div>
        {!sampleOnly && <small>নমুনা তথ্য · Save করার আগে গ্রাহক পরিবর্তন দেখবেন না।</small>}
        <div className={desktop ? "ep-wide" : "ep-phone"}>
          <ExpiredPortal
            preview
            portal={{
              identity: { ...template.identity, name: facts.company || "" },
              design: template.design ? message : undefined,
              blocks: visible.flatMap((b) => {
                if (!known && b.kind !== "heading" && !(b.kind === "notice" && b.shared)) return [];
                return [
                  {
                    ...b,
                    items:
                      b.kind === "info"
                        ? b.fields.flatMap((f) =>
                            values[f] ? [{ label: fieldLabels[f], value: String(values[f]) }] : [],
                          )
                        : undefined,
                    text: b.kind === "manual" ? b.value : undefined,
                    links:
                      b.kind === "links"
                        ? template.links.filter((l) => l.enabled).map((l) => ({ label: l.label, url: "#" }))
                        : undefined,
                  },
                ];
              }),
            }}
          />
          {!known && lookup && (
            <div className="ep-lookup">
              <input disabled placeholder="Customer Code" />
              <input disabled placeholder="নিবন্ধিত মোবাইল" />
              <button type="button" disabled>
                বিল অনুসন্ধান
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
