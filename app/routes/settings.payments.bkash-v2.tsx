import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import {PaymentGatewayRules} from "../components/PaymentGatewayRules";
import {PaymentTokenPanel,type TokenPanelState} from "../components/PaymentTokenPanel";
import {dateValue,emptyValidity} from "../lib/payment-validity";
import {checkoutMerchant,readPilot,PILOT_MAX_CODES} from "../lib/bkash-v2-live-uat.server";
import {BkashLivePilotPanel} from "../components/BkashLivePilotPanel";
import {testState,testRuntime,type TestEnv} from "../lib/bkash-v2-erp-test-policy.server";
import {activeMode,configuredProfiles,v2ConnectionObservations,readV2Preference,liveEndpoint,readV2Validity,type VaultEnv} from "../lib/bkash-v2-vault.server";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {data,useFetcher,useLoaderData,useRevalidator,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
import {all,one} from "../lib/bkash-v2-token.server";import {BkashEndpointField} from "../components/BkashEndpointField";

type HistoryRun={merchant_invoice_number:string;sandbox_invoice:string;amount_minor:number;status:string;trx_id:string|null;created_at_ms:number};
type ArchiveRecord={kind:"transaction"|"api_log";source_ref:string;record_json:string;created_at_ms:number};
type HistoryLog={id:number;operation:string;request_json:string;response_json:string;http_status:number|null;duration_ms:number;created_at_ms:number};
const pageSize=20;
function pageOffset(value:string|null){const n=Number(value??0);return Number.isSafeInteger(n)&&n>=0&&n<=1000000?n:0;}
async function storedSandboxHistory(e:VaultEnv,t:string,request:Request){
 const q=new URL(request.url).searchParams,runOffset=pageOffset(q.get("runs")),logOffset=pageOffset(q.get("logs"));
 const [runs,logs]=await Promise.all([
  all<HistoryRun>(e,"SELECT merchant_invoice_number,sandbox_invoice,amount_minor,status,trx_id,created_at_ms FROM bkash_v2_transactions WHERE tenant_id=? AND environment='sandbox' AND sandbox_invoice LIKE 'S3-%' AND customer_id IS NULL AND invoice_id IS NULL AND merchant_account_id IS NULL ORDER BY created_at_ms DESC,merchant_invoice_number DESC LIMIT ? OFFSET ?",t,pageSize+1,runOffset),
  all<HistoryLog>(e,"SELECT id,operation,request_json,response_json,http_status,duration_ms,created_at_ms FROM bkash_v2_api_logs WHERE tenant_id=? AND environment='sandbox' ORDER BY id DESC LIMIT ? OFFSET ?",t,pageSize+1,logOffset)
 ]);
 return {runs:runs.slice(0,pageSize),logs:logs.slice(0,pageSize),runOffset,logOffset,moreRuns:runs.length>pageSize,moreLogs:logs.length>pageSize};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as (VaultEnv & {BKASH_V2_TEST001_URL?:string}),s=await getStaffSession(e,request);
 if(!s||!(await settingsTabAccess(e,s)).mfs)throw new Response("Forbidden",{status:403});
 const tenant=paymentPortalTenant(e);
 let environment:string=e.BKASH_V2_ENVIRONMENT??"unconfigured",enabled=false,migrated=false,profiles={sandbox:{configured:false,updatedAt:null as number|null},live:{configured:false,updatedAt:null as number|null}};
 try{if(!tenant)throw Error();environment=await activeMode(e,tenant);const row=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",tenant,environment);const master=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",tenant);enabled=(master?.enabled??row?.enabled)===1;const cfg=await configuredProfiles(e,tenant);profiles={sandbox:cfg.sandbox,live:cfg.live};migrated=true;}catch{/* no migration applied */}
 const history=tenant&&environment==="sandbox"?await storedSandboxHistory(e,tenant,request).catch(()=>null):null;
 const archive=tenant&&environment==="sandbox"?await all<ArchiveRecord>(e,"SELECT kind,source_ref,record_json,created_at_ms FROM bkash_v2_sandbox_history_archive WHERE tenant_id=? AND source='preview_sandbox' ORDER BY kind DESC,created_at_ms DESC,source_ref LIMIT 100",tenant).catch(()=>null):null;
 const scopeEnv={...e,BKASH_V2_ENVIRONMENT:environment} as TestEnv;
 const erpTestAllowed=!!tenant&&testRuntime(scopeEnv,tenant)&&(s.role==="admin"||s.role==="super_admin");
 const erpTest=erpTestAllowed?await testState(scopeEnv,tenant!).catch(()=>({enabled:false,count:0,approved:false})):{enabled:false,count:0,approved:false};
 const connections=tenant&&migrated?await v2ConnectionObservations(e,tenant).catch(()=>({sandbox:null,live:null})):{sandbox:null,live:null};
 const liveMerchants=tenant&&migrated?await all<{id:number;account_name:string;status:string;provider:string;branch_id:number;pop_id:number|null;activation_at_ms:number|null;expiry_at_ms:number|null;branch_name:string|null}>(e,"SELECT m.id,m.account_name,m.status,m.provider,m.branch_id,m.pop_id,m.activation_at_ms,m.expiry_at_ms,b.name AS branch_name FROM payment_merchant_accounts m LEFT JOIN branches b ON b.id=m.branch_id WHERE m.provider IN('BKASH_TOKENIZED_CHECKOUT','bkash') AND m.environment='live' AND NOT EXISTS(SELECT 1 FROM payment_gateway_extended_scopes x WHERE x.merchant_account_id=m.id AND x.tenant_id<>?) ORDER BY m.account_name,m.id",tenant).catch(()=>[]):[];
 const validity=tenant?{sandbox:await readV2Validity(e,tenant,"sandbox").catch(()=>emptyValidity),live:await readV2Validity(e,tenant,"live").catch(()=>emptyValidity)}:{sandbox:emptyValidity,live:emptyValidity};
 const selectedLiveMerchant=tenant&&migrated?await one<{merchant_account_id:number|null}>(e,"SELECT merchant_account_id FROM bkash_v2_settings WHERE tenant_id=? AND environment='live'",tenant).catch(()=>null):null;
 const productionBase=tenant?await liveEndpoint(e,tenant).then(v=>v.baseUrl).catch(()=>""):"";
 const preference=tenant&&migrated?await readV2Preference(e,tenant).catch(()=>null):null;
 if(tenant&&environment==="live"&&enabled)enabled=!!await checkoutMerchant(e,tenant).catch(()=>null);
 const livePilot=tenant&&migrated?await readPilot(e,tenant).catch(()=>null):null;
 return data({livePilot,pilotMaxCodes:PILOT_MAX_CODES,canManagePilot:["admin","super_admin"].includes(s.role),validity,preference,connections,environment,enabled,migrated,profiles,history,archive,erpTestAllowed,erpTest,liveMerchants,selectedLiveMerchant:selectedLiveMerchant?.merchant_account_id??Number(e.BKASH_V2_MERCHANT_ACCOUNT_ID||0),productionBase,liveEndpointReady:!!productionBase,canReveal:hasPermission(s,"payment.reveal_secret"),canResetToken:["admin","super_admin"].includes(s.role),runtimeEnabled:e.BKASH_V2_ENABLED==="true",vaultReady:!!e.BKASH_V2_CREDENTIAL_VAULT_KEY},{headers:{"Cache-Control":"private, no-store"}});
}
type Demo={invoiceId:string;customerCode:string;amount:string};
type InvoiceRow={id:number;invoice_number:string;due:number};
function invoiceRow(value:unknown):value is InvoiceRow{
 if(!value||typeof value!=="object")return false;
 const v=value as Record<string,unknown>;
 return typeof v.id==="number"&&typeof v.invoice_number==="string"&&typeof v.due==="number";
}
export default function BkashV2Settings(){
 const cfg=useLoaderData<typeof loader>(),[enabled,setEnabled]=useState(cfg.enabled),[busy,setBusy]=useState(false),[amount,setAmount]=useState("10.00"),[demo,setDemo]=useState<Demo|null>(null),[order,setOrder]=useState(""),[trx,setTrx]=useState(""),[refundAmount,setRefundAmount]=useState("1.00"),[approvalId,setApprovalId]=useState(""),[output,setOutput]=useState(""),[checkout,setCheckout]=useState(""),[error,setError]=useState("");
 const sandbox=cfg.environment==="sandbox";
 const [editingMode,setEditingMode]=useState<"sandbox"|"live">(cfg.preference?.environment??(sandbox?"sandbox":"live"));

 const [liveMerchant,setLiveMerchant]=useState(String(cfg.selectedLiveMerchant||(cfg.profiles.live.configured?"global":"")));
 const chosenMerchant=cfg.liveMerchants.find(m=>String(m.id)===liveMerchant);
 const [activationDate,setActivationDate]=useState(""),[expiryDate,setExpiryDate]=useState("");
 useEffect(()=>{const window=editingMode==="live"&&chosenMerchant?{activationAtMs:chosenMerchant.activation_at_ms,expiryAtMs:chosenMerchant.expiry_at_ms}:cfg.validity[editingMode];setActivationDate(dateValue(window.activationAtMs));setExpiryDate(dateValue(window.expiryAtMs));},[editingMode,chosenMerchant?.id,chosenMerchant?.activation_at_ms,chosenMerchant?.expiry_at_ms,cfg.validity]);
 // Production Base URL now lives in BkashEndpointField.

 useEffect(()=>setEnabled(cfg.enabled),[cfg.enabled]);
 const historyFetcher=useFetcher<typeof loader>(),revalidator=useRevalidator();
 const history=historyFetcher.data?historyFetcher.data.history:cfg.history;
 function loadHistory(runs:number,logs:number){void historyFetcher.load("/payments/bkash-v2?"+new URLSearchParams({runs:String(runs),logs:String(logs)}));}
 const historyBusy=historyFetcher.state!=="idle";

 const [erpTest,setErpTest]=useState(cfg.erpTest),[customerCode,setCustomerCode]=useState(""),[invoiceRows,setInvoiceRows]=useState<InvoiceRow[]>([]),[invoiceId,setInvoiceId]=useState("");
 const selected=invoiceRows.find(i=>String(i.id)===invoiceId);
 const canTest=sandbox&&enabled&&erpTest.enabled&&cfg.erpTestAllowed;
 const [showSecrets,setShowSecrets]=useState(false);
 type Values={appKey:string;appSecret:string;username:string;password:string};
 const fields=["appKey","appSecret","username","password"] as const;
 const credentialForm=useRef<HTMLFormElement>(null);
 const [profiles,setProfiles]=useState(cfg.profiles);
 useEffect(()=>setProfiles(cfg.profiles),[cfg.profiles]);
 const [saveNotice,setSaveNotice]=useState("");
 const [revealMode,setRevealMode]=useState<"sandbox"|"live"|null>(null);
 const [adminPassword,setAdminPassword]=useState("");
 const [revealed,setRevealed]=useState<"sandbox"|"live"|null>(null);
 const clearRevealed=()=>{if(revealed)credentialForm.current?.reset();setRevealed(null);setShowSecrets(false);setAdminPassword("");setRevealMode(null);};
 useEffect(()=>{if(!revealed)return;const timer=window.setTimeout(()=>{credentialForm.current?.reset();setRevealed(null);setShowSecrets(false);},60000);return()=>window.clearTimeout(timer);},[revealed]);
 async function saveProfile(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy)return;
  setError("");setSaveNotice("");
  if(!cfg.vaultReady||!cfg.migrated){setError("Credential storage is not ready. Check the existing encrypted vault configuration.");return;}
  const mode=editingMode,form=event.currentTarget,formData=new FormData(form);
  // Read the actual visible form at submit time, including pasted/autofilled
  // browser values which may not have dispatched a React change event.
  const values=Object.fromEntries(fields.map(k=>[k,String(formData.get(k)??"")])) as Values;
  if(fields.some(k=>!values[k].trim())){setError("আগে Credentials দিন — all four fields are required ("+fields.filter(k=>!values[k].trim()).join(", ")+")");return;}
  setBusy(true);
  try{
   const res=await fetch("/api/payments/bkash-v2/profile-save",{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"manual",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({...values,environment:mode,formPause:true})});
   if(res.type==="opaqueredirect"||res.status===401){setError("Credential save not confirmed: ERP session expired. Sign in and retry.");return;}
   const obj=await res.json().catch(()=>null) as Record<string,unknown>|null;
   if(!res.ok||obj?.configured!==true){setError(obj?.error==="PENDING_PAYMENT_CREDENTIAL_CHANGE_BLOCKED"?"Resolve the pending order for this profile in Transaction history before replacing its credentials.":"Credential save not confirmed (HTTP "+res.status+"): "+String(obj?.error??obj?.errorMessageEn??"UNKNOWN_RESPONSE"));return;}
   form.reset();setShowSecrets(false);setRevealed(null);setAdminPassword("");
   setProfiles(p=>({...p,[mode]:{configured:true,updatedAt:typeof obj.updatedAt==="number"?obj.updatedAt:p[mode].updatedAt}}));
   if(obj.paused===true)setEnabled(false);
   setSaveNotice((mode==="sandbox"?"Sandbox":"Production")+" credentials saved and verified in encrypted vault. "+(obj.paused===true?"Checkout paused; re-enable only after verification. ":"")+"Test Connection checks the provider separately.");
   void revalidator.revalidate();
  }catch{setError("Credential save not confirmed. Refresh profile status before retrying.");}finally{setBusy(false);void revalidator.revalidate();}
 }
 async function revealProfile(){
  if(!revealMode||!adminPassword||busy)return;const mode=revealMode;
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/payments/bkash-v2/profile-reveal",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({environment:mode,adminPassword})});
   const obj=await res.json() as {environment?:unknown;credentials?:Partial<Values>;error?:unknown};
   const c=obj.credentials;
   if(!res.ok||obj.environment!==mode||!c||typeof c.appKey!=="string"||typeof c.appSecret!=="string"||typeof c.username!=="string"||typeof c.password!=="string"){setError("Reveal not confirmed: "+String(obj.error??"UNKNOWN_RESPONSE"));return;}
   if(mode!==editingMode||!credentialForm.current){setError("Selected environment changed; reveal cancelled.");return;}
   for(const k of fields){const input=credentialForm.current.elements.namedItem(k);if(input instanceof HTMLInputElement)input.value=c[k]!;}
   setRevealed(mode);setShowSecrets(true);setRevealMode(null);
  }catch{setError("Credential reveal not confirmed.");}finally{setAdminPassword("");setBusy(false);}
 }
 const [tokens,setTokens]=useState<Record<"sandbox"|"live",TokenPanelState>|null>(null),[tokenRefresh,setTokenRefresh]=useState(0),[clockMs,setClockMs]=useState(0);
 useEffect(()=>{setClockMs(Date.now());const id=setInterval(()=>setClockMs(Date.now()),30000);return ()=>clearInterval(id);},[]);
 const editingToken=tokens?.[editingMode];
 // Block Test only when no valid saved token is left AND bKash's hourly token limit is spent.
 const testWait=editingToken&&!editingToken.accessTokenValid&&editingToken.nextTokenCallAtMs&&clockMs?Math.max(1,Math.ceil((editingToken.nextTokenCallAtMs-clockMs)/60000)):0;
 const [s3Order,setS3Order]=useState(""),[s3Status,setS3Status]=useState(""),[s3Report,setS3Report]=useState("");
 useEffect(()=>{try{const saved=sessionStorage.getItem("jupiter-bkash-s3-order");if(saved)setS3Order(saved);}catch{}},[]);
 const s3Popup=useRef<Window|null>(null);
 async function runS3(){
  if(!sandbox||!enabled||busy)return;
  setBusy(true);setError("");setS3Status("");
  if(!s3Order){try{s3Popup.current=window.open("about:blank","_blank");if(s3Popup.current)s3Popup.current.opener=null;}catch{}}

  try{
   const op=s3Order?"sandbox-evidence-finish":"sandbox-evidence-start";
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(s3Order?{merchantInvoiceNumber:s3Order}:{amount})});
   const result=await res.json() as Record<string,unknown>;
   if(!res.ok){s3Popup.current?.close();s3Popup.current=null;setError(String(result.errorMessageEn??"S-3 operation not confirmed; check history before retrying."));return;}
   if(op==="sandbox-evidence-start"){
    if(typeof result.merchantInvoiceNumber!=="string"||typeof result.checkoutUrl!=="string")throw Error("Invalid S-3 checkout");
    setS3Order(result.merchantInvoiceNumber);setOrder(result.merchantInvoiceNumber);setCheckout(result.checkoutUrl);
    try{const url=new URL(result.checkoutUrl);if(url.protocol==="https:"&&s3Popup.current)s3Popup.current.location.replace(url.href);else s3Popup.current?.close();}catch{s3Popup.current?.close();}finally{s3Popup.current=null;}
    try{sessionStorage.setItem("jupiter-bkash-s3-order",result.merchantInvoiceNumber);}catch{}
    setS3Status("Open the bKash Sandbox checkout and authorize with the test wallet. Then return here and continue.");
   }else{
    const json=JSON.stringify(result.report??result,null,2);
    setOutput(json);setS3Report(json);
    if(result.needsAuthorization){if(typeof result.checkoutUrl==="string")setCheckout(result.checkoutUrl);setS3Status("Sandbox payment is not yet verified. Complete checkout and continue; do not pay twice.");return;}
    setS3Status("S-3 evidence ready. Refund status: "+String(result.refundStatus??"unknown")+". Check operation coverage before emailing.");
    try{await navigator.clipboard.writeText(json);setS3Status(v=>v+" JSON copied.");}catch{setS3Status(v=>v+" Use Copy JSON below.");}
   }
  }catch{s3Popup.current?.close();s3Popup.current=null;setError("S-3 request not confirmed. Check transaction history; do not repeat an uncertain payment.");}finally{setBusy(false);void revalidator.revalidate();}
 }
 async function call(op:string,body:Record<string,unknown>={}){
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(["query","search","history"].includes(op)?{...body,environment:editingMode}:op==="production-endpoint"?{...body,formPause:true}:body)});
   const raw:unknown=await res.json();setOutput(JSON.stringify(raw,null,2)??"");
   const result=raw!==null&&typeof raw==="object"?raw as Record<string,unknown>:{};
   if(!res.ok){const msg=typeof result.errorMessageEn==="string"&&result.errorMessageEn||"Request failed";setError(msg.includes("V2_NOT_CONFIGURED")||msg.includes("ALL_CREDENTIAL_FIELDS_REQUIRED")?"আগে Credentials দিন":msg.includes("ENVIRONMENT_ENDPOINT_CONFIG_REQUIRED")?"Production endpoint not configured. Credentials remain saved; no Live request was sent.":msg);return;}
   if(op==="sandbox-evidence-export")setS3Report(JSON.stringify(raw,null,2));
   if(op==="settings"){if(typeof result.enabled!=="boolean")throw Error("Unexpected settings response");setEnabled(result.enabled);void revalidator.revalidate();}
   if(result.paused===true)setEnabled(false);
   if(op==="mode"||op==="credentials"||op==="profile-preference"||op==="verify-live-merchant"||op==="production-endpoint"||op==="profile-validity"||op==="merchant-validity")void revalidator.revalidate();
   if(op==="mode")setEnabled(result.enabled===true);
   if(op==="erp-test-control"){
    if(typeof result.enabled!=="boolean"||typeof result.count!=="number"||typeof result.approved!=="boolean")throw Error("Unexpected test control response");
    setErpTest({enabled:result.enabled,count:result.count,approved:result.approved});setInvoiceRows([]);setInvoiceId("");
   }
   if(op==="erp-test-invoices"){
    if(!Array.isArray(result.invoices)||!result.invoices.every(invoiceRow))throw Error("Unexpected invoice response");
    setInvoiceRows(result.invoices);setInvoiceId(String(result.invoices[0]?.id??""));
   }
   if(op==="query"&&typeof result.trxId==="string"&&result.trxId)setTrx(result.trxId);
   if(op==="demo"){
    if(typeof result.invoiceId!=="string"||typeof result.customerCode!=="string"||typeof result.amount!=="string")throw Error("Unexpected demo response");
    setDemo({invoiceId:result.invoiceId,customerCode:result.customerCode,amount:result.amount});setCheckout("");setOrder("");
   }
   if(op==="create"){
    if(typeof result.merchantInvoiceNumber!=="string")throw Error("Unexpected create response");
    setOrder(result.merchantInvoiceNumber);setCheckout(typeof result.checkoutUrl==="string"?result.checkoutUrl:"");
   }
  }catch{setError("Request failed; check payment history before retrying.");}finally{setBusy(false);if(["create","demo","query","search","refund","refund-status","connection","production-endpoint","profile-validity","merchant-validity"].includes(op))void revalidator.revalidate();}
 }
 const button="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <main className="pg-v2-workspace mx-auto max-w-5xl space-y-4 p-4">
  <header><h1 className="text-xl font-semibold">bKash Tokenized Checkout V2</h1><p>Without Agreement · Separate from PayBill v1.4</p></header>
  <div className="pg-workspace grid gap-4 lg:grid-cols-2">
   <section className="pg-panel rounded border p-4 space-y-3">
    <h2 className="font-semibold">Gateway Information</h2>
    <fieldset className="pg-radio flex flex-wrap gap-2"><legend>Environment</legend>
     {(["sandbox","live"] as const).map(mode=><label key={mode}><input type="radio" name="bkash-v2-environment" checked={editingMode===mode} disabled={busy||!cfg.migrated} onChange={()=>{clearRevealed();credentialForm.current?.reset();setSaveNotice("");setEditingMode(mode);}}/>{mode==="sandbox"?"Sandbox":"Live / Production"}</label>)}
    </fieldset>
    <p className="pg-muted">Active environment: {cfg.environment==="sandbox"?"Sandbox":"Live / Production"} · Editing: {editingMode==="sandbox"?"Sandbox":"Live / Production"}</p>
    {editingMode!==cfg.environment&&<div className="space-y-1"><button type="button" className={button} disabled={busy||!cfg.migrated} onClick={()=>{if(!profiles[editingMode].configured){setError("আগে Credentials দিন");return;}void call("mode",{environment:editingMode});}}>Use selected environment</button>{editingMode==="live"&&!cfg.liveEndpointReady&&<p className="pg-muted">Production endpoint configuration is pending. You may select the mode and save credentials now; provider connection and payment remain unavailable until verified.</p>}</div>}
    {editingMode==="live"&&<BkashEndpointField current={cfg.productionBase} enabled={enabled} onSaved={paused=>{if(paused)setEnabled(false);void revalidator.revalidate();}}/>}
    <label className="block">Gateway Type<select className="block w-full rounded border p-2" defaultValue="without"><option value="without">bKash Tokenized API (Without Agreement)</option><option value="with" disabled>With Agreement (not enabled)</option></select></label>
    <form key={editingMode} ref={credentialForm} className="rounded border p-3" aria-label={`${editingMode==="sandbox"?"Sandbox":"Production"} credentials`} autoComplete="off" noValidate onSubmit={saveProfile}>
     <h3 className="font-semibold">{editingMode==="sandbox"?"Sandbox credentials":"Production credentials"} · {profiles[editingMode].configured?"Configured":"Missing"}</h3>
     {profiles[editingMode].configured?<p className="pg-muted">Saved credentials retained. No re-entry needed for Test Connection. {profiles[editingMode].updatedAt&&<>Updated: {new Date(profiles[editingMode].updatedAt!).toISOString().slice(0,10)}</>}</p>:<p className="pg-muted">{cfg.migrated?"No saved credential profile in this ERP environment.":"Credential status unavailable; check storage readiness."}</p>}
     <div className="pg-field-grid grid gap-2 mt-2">
      {([["appKey","App Key"],["appSecret","App Secret"],["username","Username"],["password","Password"]] as const).map(([k,label])=><label key={k} className="block text-sm">{label}{profiles[editingMode].configured&&<span className="pg-badge pg-sv-good" style={{marginInlineStart:6}}>Configured</span>}<input name={k} className="block w-full rounded border p-2" autoComplete="new-password" spellCheck={false} autoCapitalize="none" type={showSecrets?"text":"password"} maxLength={1024} required disabled={busy}/></label>)}
      <div className="pg-full-field"><strong style={{color:cfg.connections[editingMode]?.status==="connected"?"#15803d":"#b91c1c"}}>{cfg.connections[editingMode]?.status==="connected"&&profiles[editingMode].configured?"Connected":profiles[editingMode].configured?"Configured · Pending Verify":"Not Configured"}</strong><p className="pg-muted">{cfg.connections[editingMode]?.checkedAt?"Last checked: "+new Date(cfg.connections[editingMode]!.checkedAt).toLocaleString():"Not checked yet"} · {cfg.connections[editingMode]?.detail??"No provider verification evidence"}{cfg.connections[editingMode]?.providerCheckedAt&&<> · Last remote response: {new Date(cfg.connections[editingMode]!.providerCheckedAt!).toLocaleString()}</>}</p>{cfg.connections[editingMode]&&<button type="button" className={button} onClick={()=>void navigator.clipboard.writeText(JSON.stringify({provider:"bkash",environment:editingMode,connection:cfg.connections[editingMode]},null,2)).catch(()=>setError("Copy failed"))}>Copy connection JSON</button>}</div>
      <div className="pg-full-field flex flex-wrap gap-2"><button type="button" className={button} onClick={()=>{if(showSecrets)clearRevealed();else setShowSecrets(true);}}>{showSecrets?"Hide":"Show"} typed values</button>
      {cfg.canReveal&&profiles[editingMode].configured&&<button type="button" className={button} disabled={busy} onClick={()=>{clearRevealed();setRevealMode(editingMode);}}>Reveal saved credentials</button>}
      <button type="submit" className={button+" pg-primary"} disabled={busy}>{enabled?"Save credentials (pause checkout if changed)":"Save encrypted credentials"}</button>
      <button type="button" className={button} disabled={busy||!!testWait} title={testWait?"bKash ঘণ্টায় ২ বার টোকেন দেয়। "+testWait+" মিনিট পরে চাপুন।":undefined} onClick={()=>{if(!profiles[editingMode].configured){setError("আগে Credentials দিন — save this profile before Test Connection");return;}
       // A test with no valid saved token spends one of bKash's two token calls this hour.
       const t=tokens?.[editingMode];if(t&&!t.accessTokenValid&&!window.confirm("জমা টোকেন নেই, তাই এই টেস্ট bKash থেকে একটা নতুন টোকেন নেবে (ঘণ্টায় ২ বারের একটা)। চালাবেন?"))return;
       void call("connection",{environment:editingMode}).finally(()=>setTokenRefresh(n=>n+1));}}>{testWait?"Test Connection ("+testWait+" মিনিট পরে)":"Test Connection"}</button></div>
      {(!cfg.vaultReady||!cfg.migrated)&&<p className="pg-full-field pg-muted" role="status">Credential storage is not ready. Saving requires the existing vault and database.</p>}
     </div>
    </form>
    {sandbox&&<div className="flex flex-wrap gap-2"><button className={button+" pg-primary"} disabled={busy||!enabled} onClick={()=>{{void runS3();document.getElementById("bkash-s3-evidence")?.scrollIntoView({block:"start"});}}}> {s3Order?"Continue S-3":"Run Sandbox S-3 Tests (6 APIs)"} </button><button className={button} disabled={!s3Report} onClick={()=>navigator.clipboard.writeText(s3Report).catch(()=>setError("Copy failed; select the report manually."))}>Copy S-3 Report</button></div>}
    {saveNotice&&<p role="status" className="pg-muted">{saveNotice}</p>}
    {error&&<p role="alert" className="text-red-700">{error}</p>}
    <PaymentGatewayRules gateway="bkash"/>
    <PaymentTokenPanel canReset={cfg.canResetToken===true} onState={setTokens} refreshKey={tokenRefresh}/>
    {revealMode&&<section className="rounded border p-3 space-y-2" aria-label="Confirm credential reveal"><p>Re-enter your ERP admin password to reveal the saved {revealMode} profile. Values clear after 60 seconds.</p><label>ERP admin password<input type="password" autoComplete="current-password" className="block w-full rounded border p-2" value={adminPassword} onChange={ev=>setAdminPassword(ev.target.value)}/></label><button type="button" className={button} disabled={busy||!adminPassword} onClick={()=>void revealProfile()}>Verify &amp; Reveal</button><button type="button" className={button} onClick={clearRevealed}>Cancel</button></section>}
    <p className="pg-muted">Saving changed credentials or endpoint may pause checkout automatically; pending payments and token limits remain protected. No automatic re-enable. Only re-authenticated admins can reveal saved values.</p>
   </section>
   <div className="pg-right grid gap-3 content-start">
    <section className="pg-panel rounded border p-4 space-y-2">
     <h2 className="font-semibold">Payment Enabling/Disabling Status</h2>
     {editingMode==="live"&&<div className="space-y-2"><label className="block text-sm">Production settlement account<select className="block w-full rounded border p-2" value={liveMerchant} onChange={e=>setLiveMerchant(e.target.value)}><option value="">Select saved merchant account</option>{profiles.live.configured&&<option value="global">Global / All Branches · encrypted credentials profile</option>}{cfg.liveMerchants.map(m=><option key={m.id} value={m.id}>{m.account_name} · {m.branch_name??("Branch "+m.branch_id)} · {m.status}</option>)}</select></label>{liveMerchant==="global"&&<p className="pg-muted">Global profile is saved configuration. Actual settlement requires an individually verified branch merchant.</p>}{chosenMerchant&&chosenMerchant.provider==="BKASH_TOKENIZED_CHECKOUT"&&chosenMerchant.status==="draft"&&<button type="button" className={button} disabled={busy} onClick={()=>void call("verify-live-merchant",{merchantAccountId:chosenMerchant.id})}>Verify settlement account</button>}</div>}
     {cfg.migrated&&<RestoreSectionDefaults busy={busy} description={["Stop new bKash V2 checkouts. Keep the environment, credentials and transactions.","নতুন বিকাশ পেমেন্ট বন্ধ হবে। পরিবেশ, সংরক্ষিত তথ্য ও লেনদেন থাকবে।"]} restore={()=>call("settings",{enabled:false})}/>}
     <fieldset className="pg-radio flex flex-wrap gap-2"><legend>Master switch · {sandbox?"Sandbox":"Live / Production"}</legend>
      <button type="button" role="switch" aria-checked={enabled} className={button+" pg-primary"} disabled={busy} onClick={()=>{
       if(enabled){void call("settings",{enabled:false});return;}
       if(editingMode!==cfg.environment){setError("Use selected environment before enabling checkout.");return;}
       if(!sandbox&&chosenMerchant?.provider!=="BKASH_TOKENIZED_CHECKOUT"){setError("Select a verified branch settlement account.");return;}
       void call("settings",{enabled:true,environment:cfg.environment,merchantAccountId:sandbox?undefined:chosenMerchant?.id});
      }}>{enabled?"Turn OFF":sandbox?"Enable Sandbox":"Enable Live checkout for eligible customers"}</button>
     </fieldset>
     <p>Actual gateway: {enabled?"Enabled":"Disabled"} ({cfg.environment}). Switching profiles starts the selected mode OFF. Existing Live orders continue verification.</p>
    </section>
    {editingMode==="live"&&cfg.migrated&&<BkashLivePilotPanel pilot={cfg.livePilot} canEdit={cfg.canManagePilot} maxCodes={cfg.pilotMaxCodes} onSaved={()=>void revalidator.revalidate()}/>}
    <section className="pg-panel rounded border p-4 space-y-2"><h2 className="font-semibold">Activation and Expiry Date</h2><div className="grid grid-cols-2 gap-2"><label className="block text-sm">Activation date (UTC)<input type="date" className="block w-full rounded border p-2" value={activationDate} onChange={ev=>setActivationDate(ev.target.value)}/></label><label className="block text-sm">Expiry date (exclusive UTC)<input type="date" className="block w-full rounded border p-2" value={expiryDate} onChange={ev=>setExpiryDate(ev.target.value)}/></label></div><button type="button" className={button} disabled={busy} onClick={()=>void call(editingMode==="live"&&chosenMerchant?"merchant-validity":"profile-validity",{environment:editingMode,merchantAccountId:chosenMerchant?.id,activationDate,expiryDate})}>Save validity dates</button><p className="pg-muted">{editingMode==="live"&&chosenMerchant?"Changes validity only, not verification or payment activation.":"Global profile dates are configuration metadata; individual branch merchant validity remains required for settlement."}</p><a className="pg-sv-link underline" href="/payments?provider=bkash">Manage branch merchant validity</a></section>
   </div>
  </div>
  {sandbox&&cfg.erpTestAllowed&&<section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">ERP Sandbox — বর্তমান টেস্ট ক্লায়েন্ট</h2>
   <p>প্রথমবার ON করলে এখনকার অনুমোদিত ক্লায়েন্টদের তালিকা সংরক্ষিত হবে; নতুন ক্লায়েন্ট স্বয়ংক্রিয়ভাবে যুক্ত হবে না। সফল পরীক্ষায় আসল ERP ইনভয়েস Paid এবং মেয়াদ আপডেট হবে। লেজারে Sandbox হিসেবে আলাদা রেকর্ড থাকবে।</p>
   <div className="flex flex-wrap gap-2 items-center"><button className={button} disabled={busy||!cfg.migrated} onClick={()=>{if(erpTest.enabled)void call("erp-test-control",{enabled:false});else void call("erp-test-control",{enabled:true,confirmation:"APPROVE EXISTING TEST CLIENTS"});}}>ERP Sandbox {erpTest.enabled?"ON":"OFF"}</button><span>{erpTest.count} অনুমোদিত ক্লায়েন্ট</span></div>
   <label className="block">Customer Code <input value={customerCode} onChange={ev=>{setCustomerCode(ev.target.value);setInvoiceRows([]);setInvoiceId("");}} className="rounded border p-2" /></label>
   <button disabled={busy||!canTest||!customerCode.trim()} className={button} onClick={()=>call("erp-test-invoices",{customerCode})}>Find unpaid invoices</button>
   {invoiceRows.length>0&&<label className="block">Invoice <select value={invoiceId} onChange={ev=>setInvoiceId(ev.target.value)} className="rounded border p-2"><option value="">Select</option>{invoiceRows.map(i=><option key={i.id} value={i.id}>{i.invoice_number} — ৳{(i.due/100).toFixed(2)}</option>)}</select></label>}
   <button className={button} disabled={busy||!canTest||!selected} onClick={()=>selected&&call("create",{erpTest:true,customerCode:customerCode.trim(),invoiceId:selected.id,amount:(selected.due/100).toFixed(2)})}>Start ERP Sandbox payment</button>
   {checkout&&<a className="block underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
   <p className="text-sm">Sandbox refund শুধু provider-এর টেস্ট টাকা ফেরত দেয়; ERP Paid রেকর্ড স্বয়ংক্রিয়ভাবে বাতিল করে না।</p>
  </section>}
  {sandbox&&<section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Synthetic Sandbox invoice</h2><p>এখানে কোনো প্রকৃত গ্রাহকের ইনভয়েস বা মেয়াদ পরিবর্তন হবে না।</p>
   <label className="block">Amount (BDT) <input className="rounded border p-2" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!enabled} onClick={()=>call("demo",{amount})}>Create demo invoice</button><button className={button} disabled={busy||!enabled||!demo} onClick={()=>demo&&call("create",demo)}>Create payment</button></div>
   {demo&&<p className="break-all">Demo: {demo.customerCode} / {demo.invoiceId} / ৳{demo.amount}</p>}
   {checkout&&<a className="underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
  </section>}
  <section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Transaction এবং refund</h2><p>History / Query / Search · {editingMode==="live"?"Live":"Sandbox"}</p>
   <label className="block">Merchant invoice number <input className="rounded border p-2 w-full" value={order} onChange={e=>setOrder(e.target.value)}/></label>
   <label className="block">trxID <input className="rounded border p-2 w-full" value={trx} onChange={e=>setTrx(e.target.value)}/></label>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!order} onClick={()=>call("query",{merchantInvoiceNumber:order})}>Query Payment</button><button className={button} disabled={busy||!trx} onClick={()=>call("search",{trxId:trx})}>Search Transaction</button></div>
   {sandbox&&<><label className="block">Refund amount (BDT) <input className="rounded border p-2" value={refundAmount} onChange={e=>setRefundAmount(e.target.value)}/></label>
    <label className="block">Unique approval ID <input className="rounded border p-2 w-full" value={approvalId} onChange={e=>setApprovalId(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>setApprovalId(crypto.randomUUID())}>New refund ID</button><button className={button} disabled={busy||!order||!approvalId} onClick={()=>{void call("refund",{merchantInvoiceNumber:order,approvalId,amount:refundAmount});}}>Sandbox refund</button><button className={button} disabled={busy||!order||!approvalId} onClick={()=>call("refund-status",{merchantInvoiceNumber:order,approvalId})}>Refund Status</button></div></>}
  </section>
  <section id="bkash-s3-evidence" className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">History ও S-3 evidence</h2>
   {sandbox&&<div className="rounded border p-3 space-y-2"><h3 className="font-semibold">S-3 Sandbox test runner</h3><p>Dedicated synthetic invoice only. Runs token connection and Create; bKash checkout requires manual wallet authorization. Continue for Query, Search, Refund and Refund Status; Execute evidence comes from the verified callback. Never updates ERP customer bills and never forces a new Grant Token.</p>
    <label className="block">S-3 merchant invoice number (resume)<input className="rounded border p-2 w-full" value={s3Order} onChange={ev=>{setS3Order(ev.target.value);setS3Report("");try{sessionStorage.setItem("jupiter-bkash-s3-order",ev.target.value);}catch{}}}/></label>
    <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!enabled} onClick={()=>{void runS3();}}>{s3Order?"Continue S-3 (Query, Search, Refund)":"Run Sandbox S-3 Tests (6 APIs)"}</button><button className={button} disabled={busy||!s3Order} onClick={()=>call("sandbox-evidence-export",{merchantInvoiceNumber:s3Order})}>Refresh S-3 Report</button></div>
    {checkout&&s3Order&&<a className="block underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
    {s3Status&&<p role="status">{s3Status}</p>}<button className={button} disabled={!s3Report} onClick={()=>navigator.clipboard.writeText(s3Report).catch(()=>setError("Copy failed; select the report manually."))}>Copy S-3 Report</button><button className={button} disabled={busy||!s3Order} onClick={()=>{{setS3Order("");setS3Report("");setCheckout("");setS3Status("");try{sessionStorage.removeItem("jupiter-bkash-s3-order");}catch{}}}}>New S-3 Run</button>
   </div>}
   {sandbox&&<section className="pg-panel space-y-3" aria-label="Saved Sandbox evidence">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Saved S-3 Test History</h3><button className={button} disabled={historyBusy} onClick={()=>loadHistory(0,0)}>Refresh history</button></div>
    {!history?<p role="status">Saved history unavailable. Check the database connection and try Refresh history.</p>:<>
     <div className="pg-sv-table overflow-auto"><table><thead><tr><th>Date (UTC)</th><th>Merchant invoice</th><th>Amount</th><th>Status</th><th>TrxID</th><th>Report</th></tr></thead><tbody>
      {history.runs.map(r=><tr key={r.merchant_invoice_number}><td>{new Date(r.created_at_ms).toISOString().replace("T"," ").slice(0,19)}</td><td>{r.merchant_invoice_number}</td><td>৳{(r.amount_minor/100).toFixed(2)}</td><td>{r.status}</td><td>{r.trx_id??"—"}</td><td><button className={button} disabled={busy} onClick={()=>{setS3Order(r.merchant_invoice_number);setOrder(r.merchant_invoice_number);setCheckout("");setS3Report("");try{sessionStorage.setItem("jupiter-bkash-s3-order",r.merchant_invoice_number);}catch{}void call("sandbox-evidence-export",{merchantInvoiceNumber:r.merchant_invoice_number});}}>View report</button></td></tr>)}
      {!history.runs.length&&<tr><td colSpan={6}>No saved S-3 runs in this ERP database.</td></tr>}
     </tbody></table></div>
     <div className="flex gap-2"><button className={button} disabled={historyBusy||!history.runOffset} onClick={()=>loadHistory(Math.max(0,history.runOffset-pageSize),history.logOffset)}>Previous runs</button><button className={button} disabled={historyBusy||!history.moreRuns} onClick={()=>loadHistory(history.runOffset+pageSize,history.logOffset)}>Next runs</button></div>
     <h3 className="font-semibold">Saved Sandbox API Request / Response JSON</h3>
     {!history.logs.length&&<p>No saved API evidence in this ERP database.</p>}
     {history.logs.map(log=><details key={log.id} className="rounded border p-2"><summary className="cursor-pointer">{log.operation} · HTTP {log.http_status??"—"} · {log.duration_ms} ms · {new Date(log.created_at_ms).toISOString().replace("T"," ").slice(0,19)}</summary><div className="grid gap-2"><div><strong>Request JSON</strong><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{log.request_json}</pre></div><div><strong>Response JSON</strong><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{log.response_json}</pre></div><button className={button} onClick={()=>navigator.clipboard.writeText(JSON.stringify({operation:log.operation,request:JSON.parse(log.request_json),response:JSON.parse(log.response_json),httpStatus:log.http_status,durationMs:log.duration_ms},null,2)).catch(()=>setError("Copy failed; select JSON manually."))}>Copy API JSON</button></div></details>)}
     <div className="flex gap-2"><button className={button} disabled={historyBusy||!history.logOffset} onClick={()=>loadHistory(history.runOffset,Math.max(0,history.logOffset-pageSize))}>Previous logs</button><button className={button} disabled={historyBusy||!history.moreLogs} onClick={()=>loadHistory(history.runOffset,history.logOffset+pageSize)}>Next logs</button></div>
    </>}
   </section>}
   {sandbox&&<section className="pg-panel space-y-2" aria-label="Imported Preview Sandbox examples">
    <h3 className="font-semibold">Imported Preview History — Read-only</h3>
    <p className="pg-muted">Historical Sandbox examples, not completed S-3 runs or production payments. No checkout, Execute, Refund or settlement actions are available for these records.</p>
    {cfg.archive===null?<p>Archive unavailable.</p>:!cfg.archive.length?<p>No imported Preview records.</p>:<>
     <p>{cfg.archive.filter(x=>x.kind==="transaction").length} historical transactions · {cfg.archive.filter(x=>x.kind==="api_log").length} sanitized API evidence records</p>
     {cfg.archive.map(row=><details key={row.kind+":"+row.source_ref} className="rounded border p-2"><summary className="cursor-pointer">{row.kind==="transaction"?"Sandbox transaction":"API evidence"} · {new Date(row.created_at_ms).toISOString().replace("T"," ").slice(0,19)} · {row.source_ref}</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(JSON.parse(row.record_json),null,2)}</pre><button className={button} onClick={()=>navigator.clipboard.writeText(JSON.stringify(JSON.parse(row.record_json),null,2)).catch(()=>setError("Copy failed; select JSON manually."))}>Copy example JSON</button></details>)}
    </>}
   </section>}
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>call("history")}>Transaction history</button><button className={button} disabled={busy||!sandbox} onClick={()=>call("logs")}>Sandbox Request / Response JSON</button><button className={button} disabled={!output} onClick={()=>navigator.clipboard.writeText(output).catch(()=>setError("Copy failed; select the JSON manually."))}>Copy JSON</button></div>
   {busy&&<p role="status">Processing…</p>}
   {output&&<pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded border p-3 text-xs">{output}</pre>}
  </section>
 </main>;
}
