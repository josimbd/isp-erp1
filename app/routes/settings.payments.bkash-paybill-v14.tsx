import {PaymentGatewayRules} from "../components/PaymentGatewayRules";
import {PaybillSourcesForm} from "../components/PaybillSourcesForm";import {PaybillLoginPanel} from "../components/PaybillLoginPanel";
import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { data, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";
import { settingsTabAccess } from "../lib/payment-settings-access.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { installationTenant } from "../lib/installation-identity.server";
import { bkashV14ReviewQueue, type V14Env } from "../lib/bkash-paybill-v14.server";
import "../styles/bkash-paybill-v14-settings.css";

const settingsApi = "/api/bkash-paybill-v14/settings";
const privateHeaders = { "Cache-Control": "private, no-store" };
type Status = { enabled:boolean; ingress:boolean; configured: boolean; ready: boolean };
type PageState = { status: Status | null; unavailable: boolean };

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) throw new Response("Staff login required", { status: 401, headers: privateHeaders });
  if (!(await settingsTabAccess(context.cloudflare.env, staff)).mfs) {
    throw new Response("Payment configuration permission required", { status: 403, headers: privateHeaders });
  }
  const v14 = env as V14Env;
  const review = v14.BKASH_V14_ENVIRONMENT === "live" && v14.BKASH_V14_INGRESS === "explicit-v1"
    ? await bkashV14ReviewQueue(v14, await installationTenant(v14)).catch(() => null)
    : undefined;
  return data({review}, { headers: privateHeaders });
}

export function headers() {
  return privateHeaders;
}

async function getStatus(signal: AbortSignal): Promise<Status> {
  const response = await fetch(settingsApi, {
    cache: "no-store", credentials: "same-origin", redirect: "error", signal,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Settings unavailable");
  const status = await response.json() as {success?: unknown; enabled?:unknown; ingress?:unknown; configured?: unknown; ready?: unknown};
  if (status?.success !== true ||
      typeof status.enabled !== "boolean" || typeof status.ingress !== "boolean" || typeof status.configured !== "boolean" || typeof status.ready !== "boolean") {
    throw new Error("Settings unavailable");
  }
  return { enabled:status.enabled, ingress:status.ingress, configured: status.configured, ready: status.ready };
}

export default function BkashPayBillV14Settings() {
  const { language } = useUiLanguage();
  const { review } = useLoaderData<typeof loader>() ?? {};
  const label = (en: string, bn: string) => language === "bn" ? bn : en;
  const [page, setPage] = useState<PageState>({ status: null, unavailable: false });
  const [feedback, setFeedback] = useState<"failed" | "saved" | null>(null);
  const [busy, setBusy] = useState(false);
  const activeSave = useRef<AbortController | null>(null);

  useEffect(() => {
    const load = new AbortController();
    void getStatus(load.signal).then(
      status => { if (!load.signal.aborted) setPage({ status, unavailable: false }); },
      () => { if (!load.signal.aborted) setPage({ status: null, unavailable: true }); },
    );
    return () => {
      load.abort();
      activeSave.current?.abort();
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeSave.current || !page.status?.ready) return;
    const form = event.currentTarget;
    const inputs = new FormData(form);
    const username = String(inputs.get("username") ?? "").trim();
    const password = String(inputs.get("password") ?? "");
    const keyValue = String(inputs.get("keyValue") ?? "");
    setFeedback(null);
    if (!username || password.length < 8 || keyValue.length < 8) {
      setFeedback("failed");
      return;
    }

    const pending = new AbortController();
    activeSave.current = pending;
    setBusy(true);
    // Values are neither rendered from server data nor retained in React state.
    form.reset();
    try {
      const response = await fetch(settingsApi, {
        method: "POST", credentials: "same-origin", cache: "no-store",
        redirect: "error", signal: pending.signal,
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, keyValue }),
      });
      if (!response.ok || (await response.json() as {success?: unknown})?.success !== true) {
        throw new Error("Save not confirmed");
      }
      if (!pending.signal.aborted) {
        setPage({ status: await getStatus(pending.signal), unavailable: false });
        setFeedback("saved");
      }
    } catch {
      if (!pending.signal.aborted) setFeedback("failed");
    } finally {
      if (activeSave.current === pending) activeSave.current = null;
      if (!pending.signal.aborted) setBusy(false);
    }
  }

  async function check(enabled?:boolean){
    if(activeSave.current)return;
    const pending=new AbortController();
    activeSave.current=pending;
    setBusy(true);
    setFeedback(null);
    try{
      if(enabled!==undefined){
        const response=await fetch(settingsApi,{method:"POST",credentials:"same-origin",redirect:"error",signal:pending.signal,
          headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled})});
        if(!response.ok)throw Error("Switch unavailable");
      }
      const status=await getStatus(pending.signal);
      if(!pending.signal.aborted)setPage({status,unavailable:false});
    }catch{if(!pending.signal.aborted)setFeedback("failed");}
    finally{if(activeSave.current===pending)activeSave.current=null;if(!pending.signal.aborted)setBusy(false);}
  }
  const status = page.status;
  return (
    <section className="bkash-paybill-v14-settings" aria-labelledby="bkash-paybill-v14-heading">
      <h1 id="bkash-paybill-v14-heading">bKash PayBill Outbound API</h1>
      <PaymentGatewayRules gateway="paybill"/>
      <PaybillLoginPanel/><PaybillSourcesForm/>
      <p>{label(
        "Use this separate v1.4 adapter to store the credentials bKash sends to the ERP. Saving does not activate payment processing or change another gateway.",
        "আলাদা v1.4 অ্যাডাপ্টারে ERP-তে পাঠানো bKash-এর ক্রেডেনশিয়াল সেভ করুন। সেভ করলে পেমেন্ট চালু হবে না বা অন্য গেটওয়ে বদলাবে না।",
      )}</p>
      <p role={page.unavailable ? "alert" : "status"}>
        {page.unavailable
          ? label("Unable to load settings. Reload this page to retry.", "সেটিংস লোড হয়নি। আবার চেষ্টা করতে পেজ রিলোড করুন।")
          : !status
            ? label("Loading settings…", "সেটিংস লোড হচ্ছে…")
            : !status.ready
              ? label("Credential storage is not ready.", "ক্রেডেনশিয়াল সংরক্ষণের ব্যবস্থা প্রস্তুত নয়।")
              : status.configured
                ? label("Credentials saved. This is not proof of gateway activation.", "ক্রেডেনশিয়াল সেভ আছে। এটি গেটওয়ে চালু থাকার প্রমাণ নয়।")
                : label("No credentials saved.", "কোনো ক্রেডেনশিয়াল সেভ নেই।")}
      </p>
      <button type="button" disabled={busy} onClick={()=>void check()}>{label("Check local setup","সেটআপ যাচাই")}</button>
      {status&&<>
        <RestoreSectionDefaults busy={busy} description={["Turn off PayBill. Keep credentials and previous transactions.","পেবিল বন্ধ হবে। সংরক্ষিত তথ্য ও লেনদেন থাকবে।"]} restore={()=>check(false)}/>
        <button type="button" role="switch" aria-checked={status.enabled} disabled={busy} onClick={()=>void check(!status.enabled)}>PayBill {status.enabled?"ON":"OFF"}</button>
        <p>{status.ingress?label("Inbound route configured","ইনবাউন্ড রুট সেট করা আছে"):label("Inbound route unavailable","ইনবাউন্ড রুট সেট করা নেই")}</p>
      </>}
      {status?.ready && (
        <>
          <form method="post" autoComplete="off" onSubmit={save}>
            <fieldset disabled={busy}>
              <legend>{label("Adapter credentials", "অ্যাডাপ্টার ক্রেডেনশিয়াল")}</legend>
              <label htmlFor="bkash-paybill-v14-username">UserName{status.configured&&<span className="pg-badge pg-sv-good" style={{marginInlineStart:6}}>Configured</span>}</label>
              <input id="bkash-paybill-v14-username" name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128} required />
              <label htmlFor="bkash-paybill-v14-password">Password{status.configured&&<span className="pg-badge pg-sv-good" style={{marginInlineStart:6}}>Configured</span>}</label>
              <input id="bkash-paybill-v14-password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={256} required />
              <label htmlFor="bkash-paybill-v14-key">keyValue{status.configured&&<span className="pg-badge pg-sv-good" style={{marginInlineStart:6}}>Configured</span>}</label>
              <input id="bkash-paybill-v14-key" name="keyValue" type="password" autoComplete="new-password" minLength={8} maxLength={256} required />
              <p>{label("Saved values are never shown here. To replace them, re-enter all three fields.", "সেভ করা তথ্য এখানে দেখানো হয় না। বদলাতে তিনটি ঘরই আবার পূরণ করুন।")}</p>
              <button type="submit">
                {busy
                  ? label("Saving…", "সেভ হচ্ছে…")
                  : status.configured
                    ? label("Replace credentials", "ক্রেডেনশিয়াল বদলান")
                    : label("Save credentials", "ক্রেডেনশিয়াল সেভ করুন")}
              </button>
            </fieldset>
          </form>
          {feedback === "saved" && <p role="status">{label("Credentials saved.", "ক্রেডেনশিয়াল সেভ হয়েছে।")}</p>}
          {feedback === "failed" && <p role="alert">{label("Save could not be confirmed. Reload to check the status before trying again.", "সেভ নিশ্চিত হয়নি। আবার চেষ্টা করার আগে পেজ রিলোড করে স্ট্যাটাস দেখুন।")}</p>}
        </>
      )}
      {review !== undefined && (
        <section aria-labelledby="bkash-v14-review">
          <h2 id="bkash-v14-review">{label("Payments awaiting review", "রিভিউয়ের অপেক্ষায় পেমেন্ট")}</h2>
          {review === null ? <p role="alert">{label("Review queue unavailable.", "রিভিউ তালিকা লোড হয়নি।")}</p> :
            review.length === 0 ? <p>{label("No pending items.", "রিভিউয়ের অপেক্ষায় কোনো পেমেন্ট নেই।")}</p> :
              <ul>{review.map(item => <li key={item.trx_id + ":" + item.invoice_id}>
                <strong>{item.trx_id}</strong>{" · "}{label("Invoice", "ইনভয়েস")} {item.invoice_id}{" · ৳"}{(item.amount_minor / 100).toFixed(2)}
                {" · "}{item.billing_period}{" · "}{item.reason === "verification_unavailable" ? label("Verification unavailable", "যাচাই করা যায়নি") :
                  item.reason === "verification_mismatch" ? label("Verification did not match", "যাচাইয়ের তথ্য মেলেনি") :
                    label("Settlement not confirmed", "সেটেলমেন্ট নিশ্চিত হয়নি")}
              </li>)}</ul>}
          <p>{label("Latest 100 items. Review against the merchant record before using the existing finance approval process.", "সর্বশেষ ১০০টি। প্রচলিত ফাইন্যান্স অনুমোদন ব্যবহারের আগে মার্চেন্ট রেকর্ডের সঙ্গে মিলিয়ে দেখুন।")}</p>
        </section>
      )}
    </section>
  );
}
