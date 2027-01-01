import { useEffect,useState } from "react";
import {SoftwareAccountPanel} from "../components/SoftwareAccountPanel";
import type {SoftwareBilling} from "../lib/isp-packages/account";
import {canManageLicenses} from "../lib/commercial-license-registry.server";
import {SupportConsentPanel} from "../components/SupportConsentPanel";
import {supportConsentAvailable,type SupportConsentEnv} from "../lib/tenant-support-consent.server";
import { Form, useActionData, useLoaderData, useNavigation, useLocation, useNavigate, type LoaderFunctionArgs, type ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { readSoftwareSubscription, subscriptionKey, validSubscription } from "../lib/software-subscription";
import { useUiLanguage } from "../lib/use-ui-language";

// Present only for an ISP hosted on JOSLink; its bill comes from there.
const billingOf=(env:AuthEnv)=>(env as AuthEnv&{JOSLINK_BILLING?:SoftwareBilling}).JOSLINK_BILLING;

async function requireManager(env: AuthEnv, request: Request) {
  const actor = await getStaffSession(env, request);
  if (!actor || !hasPermission(actor, "settings.subscription.manage")) {
    throw new Response("Software subscription management permission required", { status: 403 });
  }
  return actor;
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const actor=await getStaffSession(env,request);
  if(!actor)throw new Response("Staff login required",{status:401});
  const licenses=actor.role==="super_admin"&&await canManageLicenses(env,request,actor).catch(()=>false);
  const subscription=hasPermission(actor,"settings.subscription.manage");
  if(!licenses&&!subscription)throw new Response("Software subscription management permission required",{status:403});
  const account=subscription?await billingOf(env)?.summary()??null:null;
  const settings=subscription&&!account?await readSoftwareSubscription(env.DB):null;
  return {settings,account,returnedUnpaid:new URL(request.url).searchParams.get("pay")==="failed",licenses,supportConsent:subscription&&await supportConsentAvailable(env as SupportConsentEnv,request,actor)};
}
export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) throw new Response("Invalid request", { status: 403 });
  const env = context.cloudflare.env as AuthEnv;
  await requireManager(env, request);
  const form = await request.formData();
  if(form.get("intent")==="pay"){
   const checkout=await billingOf(env)?.pay(String(form.get("gateway")),Number(form.get("months")))??null;
   return {field:"",saved:false,checkout,payFailed:!checkout};
  }
  const value = {
    enabled: form.get("enabled") === "on",
    portalUrl: String(form.get("portalUrl") || "").trim(),
    dueDate: String(form.get("dueDate") || "").trim(),
  };
  if (!validSubscription({ ...value, dueDate: "" })) return { field: "portalUrl", saved: false };
  if (!validSubscription(value)) return { field: "dueDate", saved: false };
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP")
    .bind(subscriptionKey, JSON.stringify(value)).run();
  return { field: "", saved: true };
}

export default function SoftwareSubscriptionSettings() {
  const {settings,account,returnedUnpaid,licenses,supportConsent} = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const [enabled, setEnabled] = useState(settings?.enabled??false);
  const { t } = useUiLanguage();
  const location=useLocation(),navigate=useNavigate();
  useEffect(()=>{if(licenses&&location.hash==="#license-manager")void navigate("/system-hub?section=overview#license-manager",{replace:true});},[licenses,location.hash,navigate]);
  return <main>
    {account&&<SoftwareAccountPanel account={account} returnedUnpaid={returnedUnpaid} checkout={result&&"checkout" in result?result.checkout??null:null} failed={!!result&&"payFailed" in result&&!!result.payFailed}/>}
    {account&&supportConsent&&<section className="subscription-settings"><SupportConsentPanel/></section>}
    {settings&&<section className="subscription-settings">
    <h1>{t("Software Subscription")}</h1>
    <p>{t("Open the provider’s CRM to sign in and view your software invoices, balance and account details.")}</p>
    <Form method="post">
      <label className="subscription-switch"><input type="checkbox" name="enabled" checked={enabled} onChange={e => setEnabled(e.target.checked)} />{t("Show monthly software subscription in the header")}</label>
      <label>{t("Provider CRM login URL")} {enabled && <span aria-hidden="true">*</span>}
        <input type="url" name="portalUrl" defaultValue={settings.portalUrl} placeholder="https://" required={enabled} maxLength={2048} aria-invalid={result?.field === "portalUrl"} />
      </label>
      {result?.field === "portalUrl" && <small role="alert">{t("Enter a valid HTTPS login URL without credentials.")}</small>}
      <label>{t("Next software payment date (optional)")}
        <input type="date" name="dueDate" defaultValue={settings.dueDate} aria-invalid={result?.field === "dueDate"} />
      </label>
      {result?.field === "dueDate" && <small role="alert">{t("Enter a valid date.")}</small>}
      <button type="submit" disabled={navigation.state !== "idle"}>{t("Save")}</button>
      {result?.saved && navigation.state === "idle" && <output>{t("Subscription settings saved.")}</output>}
    </Form>
    {supportConsent&&<SupportConsentPanel/>}
    </section>}
  </main>;
}
