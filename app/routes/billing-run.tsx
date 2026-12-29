import {displayBdt} from "../lib/display-format";
import {vatSchemaReady} from "../lib/billing-discount";
import {discountSchemaReady,discountedTotalSql} from "../lib/permanent-discount.server";
import { ACTIVE_BILLING_CUSTOMER_SQL } from "../lib/billing-eligibility";
import { useEffect, useState } from "react";
import { Form, useFetcher, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { dhakaCalendarParts } from "../lib/invoice-generation-calendar";
import { billingDate } from "../lib/billing-calendar";
import { billingRunCustomerScope } from "../lib/monthly-billing.server";
import { headquarters } from "../lib/package-network.server";

import {activationCycleSql,prorateActivation,permanentAutoBilling} from "../lib/billing-proration.server";
import {readBillingSchedule} from "../lib/billing-schedule.server";
function currentPeriod() {
  const today = dhakaCalendarParts(new Date());
  return `${today.year}-${String(today.month).padStart(2,"0")}`;
}

function validPeriod(value: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 2000 && Number(value.slice(0, 4)) <= 2100;
}

function lastDayOfPeriod(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

const money = (value: unknown) => displayBdt(value || 0, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "billing.view")) throw new Response("Billing view permission required", { status: 403 });
  const url = new URL(request.url);
  const requested = url.searchParams.get("period") || currentPeriod();
  const period = validPeriod(requested) ? requested : currentPeriod();
  const db = env.DB;
  const current=await readBillingSchedule(db).catch(()=>null);
  const legacySettings=current?null:await db.prepare("SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email FROM monthly_billing_settings WHERE id=1").first<any>();
  // Legacy installations retain preview access without submitting an unversioned schedule.
  const settings=current??{...legacySettings,generation_mode:"monthly_fixed_date",fixed_billing_day:Number(legacySettings?.billing_day||1),invoice_due_day:Number(legacySettings?.due_day||10),revision:null};
  const mode: "monthly_fixed_date" | "client_billing_date" = settings.generation_mode === "client_billing_date" ? "client_billing_date" : "monthly_fixed_date";
  const today = dhakaCalendarParts(new Date());
  const asOfDate = `${today.year}-${String(today.month).padStart(2,"0")}-${String(today.day).padStart(2,"0")}`;
  const fallbackBillingDay = Number(settings.fixed_billing_day || settings.billing_day || 1);
  const [year,month] = period.split("-").map(Number);
  const fixedIssueDate = billingDate(year, month, fallbackBillingDay);
  const issueDateExpr = `('${period}' || '-' || printf('%02d', min(coalesce(c.billing_day,${fallbackBillingDay}), CAST(strftime('%d', date('${period}-01', '+1 month', '-1 day')) AS INTEGER))))`;
  const dueEligibility = mode === "client_billing_date" ? `AND (c.billing_start_month IS NULL OR c.billing_start_month <= '${period}') AND ${issueDateExpr} <= ?` : "";
  const permanent=current?.permanent??await permanentAutoBilling(db);
  const prorate=current?.prorate??await prorateActivation(db);
  const canManageSchedule = !!current&&hasPermission(session, "billing.create_invoice") && await headquarters(db, session);
  const scope = billingRunCustomerScope(session.staffId, session.role);
  const issue=mode==="client_billing_date"?issueDateExpr:"('"+period+"-'||printf('%02d',min("+fallbackBillingDay+",cast(strftime('%d',date('"+period+"-01','+1 month','-1 day')) as integer))))";
  const cycle=activationCycleSql(issue,mode==="client_billing_date"?"coalesce(c.billing_day,"+fallbackBillingDay+")":String(fallbackBillingDay),"'"+asOfDate+"'");
  const amount=prorate?cycle.amount:"round(c.monthly_bill,2)";
  const payable=await discountSchemaReady(db)?discountedTotalSql(amount,await vatSchemaReady(db)):amount;
  const preview = await db.prepare(`
    SELECT
      COUNT(CASE WHEN (${amount})>0
        ${dueEligibility}
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?))) THEN 1 END) AS eligible,
      COUNT(CASE WHEN (${amount})>0
        AND EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?))) THEN 1 END) AS already_billed,
      COUNT(CASE WHEN round(coalesce(c.monthly_bill,0),2)<=0 THEN 1 END) AS no_monthly_charge,
      coalesce(SUM(CASE WHEN (${amount})>0
        ${dueEligibility}
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=c.id AND (i.billing_period=? OR (i.billing_period IS NULL AND substr(i.issue_date,1,7)=?)))
        THEN (${payable}) ELSE 0 END),0) AS total_amount
    FROM customers c
    WHERE ${ACTIVE_BILLING_CUSTOMER_SQL}
      ${permanent?`AND (nullif(c.billing_start_month,'') IS NULL OR c.billing_start_month<='${period}')
      AND (nullif(c.connection_date,'') IS NULL OR date(c.connection_date)<='${asOfDate}')`:""}
      ${scope.sql}
  `).bind(...(mode === "client_billing_date" ? [asOfDate] : []),period,period,period,period,
    ...(mode === "client_billing_date" ? [asOfDate] : []),period,period,...scope.args).first();
  return { permanent,prorate,canManageSchedule,period,fixedIssueDate, defaultDueDate: lastDayOfPeriod(period), preview, settings, mode, canCreate: hasPermission(session, "billing.create_invoice") };
}

export default function BillingRunPage() {
  const { t } = useUiLanguage();
  const data = useLoaderData<typeof loader>();
  const mode = data.mode;
  const fetcher = useFetcher<{ success?: boolean; error?: string; message?: string; period?: string; created?: number; total_amount?: number; sms_queued?: number; email_queued?: number }>();
  const settingsFetcher = useFetcher<{ success?: boolean; error?: string; message?: string }>();
  const [dueDate, setDueDate] = useState(data.defaultDueDate);
  const initialSettings = data.settings as {enabled:number;billing_day:number;billing_hour:number;billing_minute:number;due_day:number;notify_sms:number;notify_email:number;generation_mode:string;fixed_billing_day:number;invoice_due_day:number;revision:string|null};
  const [scheduleRevision,setScheduleRevision]=useState(initialSettings?.revision??null);
  const [scheduleEnabled, setScheduleEnabled] = useState(Boolean(initialSettings?.enabled));
  const [generationMode, setGenerationMode] = useState<"monthly_fixed_date"|"client_billing_date">(data.mode);
  const [billingDay, setBillingDay] = useState(Number(initialSettings?.fixed_billing_day || initialSettings?.billing_day || 1));
  const [billingHour, setBillingHour] = useState(Number(initialSettings?.billing_hour ?? 8));
  const [billingMinute, setBillingMinute] = useState(Number(initialSettings?.billing_minute ?? 0));
  const [dueDay, setDueDay] = useState(Number(initialSettings?.invoice_due_day || initialSettings?.due_day || 10));
  const [prorate,setProrate]=useState(data.prorate);
  const [notifySms, setNotifySms] = useState(Boolean(initialSettings?.notify_sms));
  const [notifyEmail, setNotifyEmail] = useState(Boolean(initialSettings?.notify_email));
  const [scheduleSms, setScheduleSms] = useState(Boolean(initialSettings?.notify_sms));
  const [scheduleEmail, setScheduleEmail] = useState(Boolean(initialSettings?.notify_email));
  useEffect(() => {
    setDueDate(data.defaultDueDate);
  }, [data.defaultDueDate]);
  useEffect(() => {
    setProrate(data.prorate);
    const s = initialSettings;
    setScheduleRevision(s?.revision??null);
    setScheduleEnabled(Boolean(s?.enabled));setGenerationMode(data.mode);setBillingDay(Number(s?.fixed_billing_day||s?.billing_day||1));setBillingHour(Number(s?.billing_hour??8));setBillingMinute(Number(s?.billing_minute??0));
    setDueDay(Number(s?.invoice_due_day||s?.due_day||10));setScheduleSms(Boolean(s?.notify_sms));setScheduleEmail(Boolean(s?.notify_email));
  }, [data.mode, data.prorate, initialSettings?.enabled, initialSettings?.fixed_billing_day, initialSettings?.billing_day,
    initialSettings?.billing_hour, initialSettings?.billing_minute, initialSettings?.invoice_due_day, initialSettings?.due_day,
    initialSettings?.notify_sms, initialSettings?.notify_email, initialSettings?.revision]);
  const result = fetcher.state === "idle" ? fetcher.data : undefined;
  const notice = result && (result.success
    ? `${result.message}: ${Number(result.created || 0).toLocaleString("en-BD")} invoice(s), ${money(result.total_amount)}. SMS queued: ${Number(result.sms_queued||0)} · Email queued: ${Number(result.email_queued||0)}.`
    : result.error || "Monthly bill run failed.");
  const saved = settingsFetcher.state === "idle" ? settingsFetcher.data : undefined;
  const settingsNotice = saved && (saved.success ? t("Automatic billing schedule saved.") : t(saved.error || "Settings could not be saved."));

  const preview = data.preview as { eligible?: number; already_billed?: number; no_monthly_charge?: number; total_amount?: number };
  const validDueDate = Boolean(dueDate) && (mode === "client_billing_date" || dueDate >= data.fixedIssueDate);
  const createRun = () => {
    if (!Number(preview.eligible || 0) || !validDueDate) return;
    if (!window.confirm(`Generate ${Number(preview.eligible).toLocaleString("en-BD")} invoice(s) for ${data.period}?${notifySms||notifyEmail?" Selected SMS/email notifications will be queued for automatic delivery.":" No notifications will be queued."}`)) return;
    fetcher.submit({ period: data.period, due_date: dueDate, notify_sms: notifySms, notify_email: notifyEmail }, { method: "post", action: "/api/billing-runs", encType: "application/json" });
  };
  const saveSchedule = (event:React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if(!scheduleRevision)return;
    settingsFetcher.submit({expected_revision:scheduleRevision,prorate_activation:prorate,enabled:data.permanent||scheduleEnabled,generation_mode:generationMode,billing_day:billingDay,billing_hour:billingHour,billing_minute:billingMinute,due_day:dueDay,notify_sms:scheduleSms,notify_email:scheduleEmail},{method:"post",action:"/api/monthly-billing-settings",encType:"application/json"});
  };

  return <main className="run-page">
    <style>{`
      .run-page{max-width:1100px;margin:auto;color:#1e293b}.run-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.run-head h1{font-size:24px;margin:0}.run-muted{color:#64748b;font-size:13px;line-height:1.55}.run-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin-top:16px}.run-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:end}.run-form label{display:block;font-size:12px;font-weight:700;margin-bottom:5px}.run-form input,.run-form select{width:100%;min-width:0;border:1px solid #cbd5e1;border-radius:7px;padding:10px;background:white}.run-checks{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.run-checks label{display:flex;gap:7px;align-items:center;font-weight:500}.run-checks input{width:auto}.run-button{border:0;border-radius:8px;padding:11px 15px;background:#941b81;color:white;font-weight:700;cursor:pointer;min-height:42px}.run-button:disabled{opacity:.55;cursor:not-allowed}.run-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:16px}.run-stat{border:1px solid #e2e8f0;border-radius:9px;padding:13px}.run-stat small{display:block;color:#64748b}.run-stat strong{display:block;font-size:20px;margin-top:5px;overflow-wrap:anywhere}.run-notice{margin-top:14px;padding:11px;border-radius:8px;background:#eff6ff;color:#1e40af}.run-warning{border-left:4px solid #f59e0b;padding:10px 12px;background:#fffbeb;color:#713f12;margin-top:14px;font-size:13px;line-height:1.5}@media(max-width:740px){.run-form{grid-template-columns:1fr 1fr}.run-stats{grid-template-columns:1fr 1fr}}@media(max-width:450px){.run-form,.run-stats{grid-template-columns:1fr}.run-card{padding:13px}}
    `}</style>
    <header className="run-head"><div><h1>{t("Monthly Bill Generation")}</h1><p className="run-muted">{t("Preview the active customer cycle, then create one monthly invoice per eligible customer.")}</p></div><a href="/billing" className="run-button" style={{textDecoration:"none"}}>{t("Invoice Management")}</a></header>
    <section className="run-card">
      <Form method="get" action="/billing/run" className="run-form">
        <div><label htmlFor="billing-period">{t("Billing month")}</label><input id="billing-period" type="month" name="period" defaultValue={data.period} min="2000-01" max="2100-12" required /></div>
        <div><label htmlFor="billing-due-preview">{t("Due date preview")}</label><input id="billing-due-preview" type="date" value={data.defaultDueDate} readOnly /></div>
        <button className="run-button" type="submit">{t("Preview Month")}</button>
      </Form>
      <div className="run-stats">
        <div className="run-stat"><small>{t("Eligible invoices")}</small><strong>{Number(preview.eligible || 0).toLocaleString("en-BD")}</strong></div>
        <div className="run-stat"><small>{t("Preview total (BDT)")}</small><strong>{money(preview.total_amount)}</strong></div>
        <div className="run-stat"><small>{t("Already billed this month")}</small><strong>{Number(preview.already_billed || 0).toLocaleString("en-BD")}</strong></div>
        <div className="run-stat"><small>{t("Active customers without monthly charge")}</small><strong>{Number(preview.no_monthly_charge || 0).toLocaleString("en-BD")}</strong></div>
      </div>
      <div className="run-warning">{t("Only active, non-archived customers with a positive monthly bill are included. Customers already invoiced for this billing month are skipped, including cancelled invoices. Old invoices, due balances and payment records are not changed.")}</div>
    </section>
    {data.canCreate&&<section className="run-card">
      <h2 style={{fontSize:17,marginTop:0}}>{t("Confirm invoice cycle")}</h2>
      <p className="run-muted">{t("Billing month:")} <b>{data.period}</b> · {t("Issue date:")} <b>{mode==="client_billing_date"?t("Each eligible client’s billing date"):data.fixedIssueDate}</b>. {mode==="client_billing_date"?t("Each invoice uses the saved due-day setting, on the same month or the next month when needed."):t("The default due date is the last day of the month; adjust it if your billing policy uses a different date.")}</p>
      <div className="run-form">
        <div><label htmlFor="billing-due-date">{t("Invoice due date")}</label><input id="billing-due-date" type="date" value={dueDate} min={mode==="monthly_fixed_date" ? data.fixedIssueDate : undefined} onChange={event => setDueDate(event.currentTarget.value)} required disabled={mode==="client_billing_date"}/>{mode==="client_billing_date"&&<small className="run-muted">Each client invoice uses the saved due-day setting, on the same month or the next month when needed.</small>}</div>
        <div className="run-checks"><label><input type="checkbox" checked={notifySms} onChange={event=>setNotifySms(event.currentTarget.checked)}/> {t("Queue SMS")}</label><label><input type="checkbox" checked={notifyEmail} onChange={event=>setNotifyEmail(event.currentTarget.checked)}/> {t("Queue email")}</label></div>
        <button type="button" className="run-button" disabled={!Number(preview.eligible || 0) || fetcher.state !== "idle" || !validDueDate} onClick={createRun}>{fetcher.state !== "idle" ? t("Generating.") : t("Generate Monthly Invoices")}</button>
      </div>
      {notice && <div className="run-notice" role="status">{notice}</div>}
    </section>}
    {data.canManageSchedule&&<section className="run-card">
      <h2 style={{fontSize:17,marginTop:0}}>{t("Automatic monthly schedule")} · {t("Bangladesh time")}</h2>
      <p className="run-muted">Scheduled SMS/email is queued and delivered in small background batches. The schedule uses Asia/Dhaka time. Monthly Fixed Date retains the existing all-client cycle; Client Billing Date issues each invoice on that client’s date. A missing client date uses the saved fallback day. Days 29–31 are clamped to each month’s last day.</p>
      <Form className="run-form" onSubmit={saveSchedule}>
        {data.permanent?<div data-section-key="automatic-billing"><strong>{t("Automatic invoice generation")} · {t("Always on")}</strong><p>{t("First bill covers activation through the day before the next billing date.")}</p></div>:<div><label htmlFor="schedule-enabled">{t("Automatic invoice generation")}</label><select id="schedule-enabled" value={scheduleEnabled?"on":"off"} onChange={event=>setScheduleEnabled(event.currentTarget.value==="on")}><option value="off">{t("Disabled")}</option><option value="on">{t("Enabled")}</option></select></div>}
        <div><label htmlFor="schedule-mode">{t("Invoice generation mode")}</label><select id="schedule-mode" value={generationMode} onChange={event=>setGenerationMode(event.currentTarget.value as typeof generationMode)}><option value="monthly_fixed_date">{t("Monthly Fixed Date")}</option><option value="client_billing_date">{t("Client Billing Date")}</option></select></div>
        <div><label htmlFor="schedule-day">{t(generationMode==="monthly_fixed_date"?"Generate on day":"Fallback billing day")}</label><select id="schedule-day" value={billingDay} onChange={event=>setBillingDay(Number(event.currentTarget.value))}>{Array.from({length:31},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></div>
        <div><label htmlFor="schedule-hour">{t("Generate at (Asia/Dhaka)")}</label><select id="schedule-hour" value={billingHour} onChange={event=>setBillingHour(Number(event.currentTarget.value))}>{Array.from({length:24},(_,i)=><option key={i} value={i}>{String(i).padStart(2,"0")}:00</option>)}</select></div>
        <div><label htmlFor="schedule-minute">{t("Minute")}</label><select id="schedule-minute" value={billingMinute} onChange={event=>setBillingMinute(Number(event.currentTarget.value))}>{Array.from({length:12},(_,i)=><option key={i*5} value={i*5}>{String(i*5).padStart(2,"0")}</option>)}</select></div>
        <div><label htmlFor="schedule-due-day">{t("Due day each month")}</label><select id="schedule-due-day" value={dueDay} onChange={event=>setDueDay(Number(event.currentTarget.value))}>{Array.from({length:31},(_,i)=><option key={i+1} value={i+1}>{i+1}</option>)}</select></div>
        <div className="run-checks"><label><input type="checkbox" checked={scheduleSms} onChange={event=>setScheduleSms(event.currentTarget.checked)}/> {t("Automatic SMS")}</label><label><input type="checkbox" checked={scheduleEmail} onChange={event=>setScheduleEmail(event.currentTarget.checked)}/> {t("Automatic email")}</label></div>
        <label><input type="checkbox" checked={prorate} onChange={e=>setProrate(e.target.checked)}/> {data.permanent?t("Prorate late connections found by the monthly scheduler"):t("Prorate the first service cycle from the activation date")}</label>
        <nav aria-label="Billing lifecycle"><a href="/settings/automatic-activity">Automatic disconnection</a> · <a href="/settings/expired-access">Promise-to-pay settings</a></nav>
        {prorate&&<p>New connections are billed for the remaining calendar days up to their next billing date. The scheduler checks late activations daily.</p>}
        <button className="run-button" type="submit" disabled={!scheduleRevision||settingsFetcher.state!=="idle"}>{settingsFetcher.state!=="idle"?t("Saving."):t("Save Schedule")}</button>
      </Form>
      {settingsNotice&&<div className="run-notice" role="status">{settingsNotice}</div>}
    </section>}
  </main>;
}

