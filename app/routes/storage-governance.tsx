import {Link,redirect,useLoaderData} from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import type {LoaderFunctionArgs,ActionFunctionArgs,ShouldRevalidateFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "../lib/auth.server";
import {D1_STORAGE_GUARD_BYTES,readAccountStorageUsage,readD1BindingBytes,readStorageGovernance} from "../lib/storage-governance.server";
import {loadStorageRoutingDraft,parseStorageRoutingRequest,saveStorageRoutingDraft} from "../lib/storage-routing-draft.server";
import StorageRoutingDraftPanel from "../components/StorageRoutingDraftPanel";
import StorageProviderRoutingPanel from "../components/StorageProviderRoutingPanel";
import {dynamicStorageAction,loadDynamicStorage,type DynamicStorageEnv} from "../lib/storage-dynamic.server";
import {testAndSaveProviderCredentials} from "../lib/storage-provider-vault.server";
import {oracleUsageFields,quotaPressure} from "../lib/resource-quota-display";
import {loadOracleGovernance,type OracleGovernanceEnv} from "../lib/oracle-governance.server";

async function canManageRouting(env:AuthEnv,session:StaffSession){
 if((session.role!=="admin"&&session.role!=="super_admin")||!hasPermission(session,"backup.manage"))return false;
 try{
  const [branch,enterprise]=await Promise.all([
   env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first(),
   env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(session.staffId).first()
  ]);
  return !branch&&!enterprise;
 }catch{return false;}
}
export function shouldRevalidate({currentUrl,nextUrl,formMethod,defaultShouldRevalidate}:ShouldRevalidateFunctionArgs){
 // A navigation within this already authorized view changes presentation only.
 // Other URLs, form submissions and explicit refreshes use normal revalidation.
 if(!formMethod&&currentUrl.origin===nextUrl.origin&&currentUrl.pathname===nextUrl.pathname&&currentUrl.search!==nextUrl.search){
  const dataSearch=(url:URL)=>JSON.stringify(
   Array.from(url.searchParams.entries()).filter(([key])=>key!=="storageView"&&key!=="storageProvider"),
  );
  if(dataSearch(currentUrl)===dataSearch(nextUrl))return false;
 }
 return defaultShouldRevalidate;
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as Env & {CACHE?:KVNamespace;CUSTOMER_DOCUMENTS?:R2Bucket;BACKUPS?:R2Bucket};
 const session=await getStaffSession(env as AuthEnv,request,false,{throwOnError:true}).catch(()=>{
  throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});
 });
 if(!session)throw redirect("/login");
 if(!(session.role==="admin"||session.role==="super_admin"||hasPermission(session,"backup.view")))
  throw new Response("Storage governance access denied",{status:403});
 const canManage=await canManageRouting(env as AuthEnv,session);
 const databaseEnv=env as typeof env & {PAYMENT_POLICY_DB?:D1Database;COLLECTOR_CATALOG_DB?:D1Database;SAAS_COMMERCE_DB?:D1Database};
 const [report,routing,accountUsage,databases,dynamic,oracle]=await Promise.all([
  readStorageGovernance(env.DB),canManage?loadStorageRoutingDraft(env as AuthEnv).catch(()=>null):Promise.resolve(null),
  readAccountStorageUsage(env.DB),Promise.all((["DB","PAYMENT_POLICY_DB","COLLECTOR_CATALOG_DB","SAAS_COMMERCE_DB"] as const).flatMap(name=>{
   const db=databaseEnv[name];return db?[readD1BindingBytes(db).then(bytes=>({name,bytes}))]:[];
  })),
  canManage?loadDynamicStorage(env as DynamicStorageEnv).catch(()=>null):Promise.resolve(null),
  loadOracleGovernance(env as OracleGovernanceEnv,session),
 ]);
 return {report,canManage,routing,dynamic,accountUsage,databases,showOracleGovernance:oracle.visible,oracleGovernance:oracle.snapshot,d1GuardBytes:D1_STORAGE_GUARD_BYTES,bindings:{d1:Boolean(env.DB),kv:Boolean(env.CACHE),r2_documents:Boolean(env.CUSTOMER_DOCUMENTS),r2_backups:Boolean(env.BACKUPS)}};
}

export async function action({context,request}:ActionFunctionArgs){
 const response=(value:Record<string,unknown>,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
 if(request.method!=="POST"||!isSameOrigin(request))return response({success:false,error:"Request not allowed"},403);
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>null);
 if(!session)return response({success:false,error:"Authentication required"},401);
 if(!await canManageRouting(env,session))return response({success:false,error:"Unscoped backup administrator required"},403);
 if(new URL(request.url).searchParams.get("dynamicStorage")==="1"){
  try{return response(await dynamicStorageAction(env as DynamicStorageEnv,request,session));}
  catch(e){return e instanceof Response?e:response({ok:false,error:"Storage configuration unavailable"},409);}
 }
 if(new URL(request.url).searchParams.get("credentialTest")==="1"){
  try{return response(await testAndSaveProviderCredentials(context.cloudflare.env as AuthEnv&{STORAGE_VAULT_ROOT_KEY?:string},request,session));}
  catch(error){return error instanceof Response?error:response({success:false,error:"Provider verification unavailable"},503);}
 }
 let input:Record<string,unknown>;
 try{input=await parseStorageRoutingRequest(request);}catch{return response({success:false,error:"Invalid routing draft"},400);}
 try{
  const result=await saveStorageRoutingDraft(env,session.staffId,input);
  return result.success?response(result):response({success:false,error:"Draft changed; reload and try again"},409);
 }catch{return response({success:false,error:"Routing draft or destination unavailable"},400);}
}

export default function StorageGovernance(){
 const {t}=useUiLanguage();
 const {report,bindings,canManage,routing,dynamic,accountUsage,databases,showOracleGovernance,oracleGovernance,d1GuardBytes}=useLoaderData<typeof loader>();
 const line:React.CSSProperties={padding:"12px 0",borderBottom:"1px solid #e2e8f0",display:"flex",flexWrap:"wrap",justifyContent:"space-between",gap:12};
 const friendly=(v:number|null)=>v===null?t("Not reported"):new Intl.NumberFormat("en-US").format(v)+" "+t("bytes");
 return <main style={{maxWidth:960,margin:"0 auto",padding:"16px 12px",display:"grid",gap:16}}>
  <header><Link to="/backup-settings" style={{fontSize:13,color:"#1e5c86"}}>{t("← Backup & Recovery")}</Link>
   <h1 style={{fontSize:24,margin:"10px 0 5px"}}>{t("Storage & Retention Control")}</h1>
   <p style={{fontSize:13,color:"#475569",margin:0}}>{t("Capacity, destination planning and data-preservation status. This page does not automatically delete existing data.")}</p>
  </header>
  {dynamic?<StorageProviderRoutingPanel initial={dynamic}/>:null}
  {routing?<StorageRoutingDraftPanel initial={routing.draft} destinations={routing.destinations} unavailableCatalog={routing.unavailableCatalog}/>:canManage?<p role="status">{t("Storage configuration unavailable. Verify this ERP installation and try again.")}</p>:null}
  {showOracleGovernance&&<section style={{background:"var(--erp-surface,#fff)",border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:12,padding:17}} data-section-key="oracle-governance">
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Oracle Cloud usage and cost")}</h2>
   {!oracleGovernance?<p>{t("Unknown: a current verified Oracle Cloud export is unavailable.")}</p>:<>
    <p>{t("Signed reporting snapshot")} · {oracleGovernance.period} · <time dateTime={oracleGovernance.observedAt}>{new Date(oracleGovernance.observedAt).toLocaleString()}</time></p>
    {oracleUsageFields.map(([name,label,scale])=>{
     const values=oracleGovernance.values[name],display=(v:number|null)=>v===null?t("Unknown"):(v/scale).toLocaleString();
     return <div key={name} style={line}><strong>{t(label)}</strong><span>{t("Usage")} {display(values.usage)} · {t("Allowance")} {display(values.allowance)}</span></div>;
    })}
    <p>{t("Reported cost estimate")}: {oracleGovernance.billing?new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",maximumFractionDigits:6})
     .format(oracleGovernance.billing.costUsdMicros/1_000_000):t("Unknown")}</p>
   </>}
   <p>{t("Free Tier eligibility and idle reclamation risk are not determined from this snapshot.")}</p>
  </section>}
  <section style={{background:"#fff",border:"1px solid #cbd5e1",borderRadius:12,padding:17}}>
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Storage bindings")}</h2>
   {Object.entries({D1:bindings.d1,"KV cache":bindings.kv,"Private R2 customer documents":bindings.r2_documents,"Private R2 backups":bindings.r2_backups}).map(([name,ready])=><div key={name} style={line}>
    <strong>{t(name)}</strong><span style={{color:ready?"#166534":"#b45309"}}>{ready?t("Configured"):t("Missing")}</span>
   </div>)}
  </section>
  <section style={{background:"#fff",border:"1px solid #cbd5e1",borderRadius:12,padding:17}}>
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("D1 capacity")}</h2>
   <div style={line}><strong>{t("Observed usage")}</strong><span>{friendly(report.d1_bytes)}</span></div>
   <div style={line}><strong>{t("Verified quota")}</strong><span>{friendly(report.d1_quota_bytes)}</span></div>
   <div style={line}><strong>{t("80% warning threshold")}</strong><span style={{fontWeight:700,color:report.status==="warning"?"#b42318":"#475569"}}>{report.d1_usage_percent===null?t("Unknown — verified Cloudflare account metrics not connected"):report.d1_usage_percent+"% "+t("used —")+" "+(report.status==="warning"?t("Capacity review required"):t("Below alert threshold"))}</span></div>
   <p style={{fontSize:12,color:"#475569",margin:"14px 0 0"}}>{t("Capacity percentage is never estimated from row counts, account defaults or a guessed plan. Until verified Cloudflare usage and quota metrics are available this remains Unknown. At 80%, only an alert is generated; no data is erased.")}</p>
  </section>
  <section style={{background:"var(--erp-surface,#fff)",border:"1px solid var(--erp-border,#cbd5e1)",borderRadius:12,padding:17}} data-section-key="storage-capacity-guards">
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("D1 binding capacity")}</h2>
   {databases.map(db=><div key={db.name} style={line}><strong>{db.name}</strong>
    <span>{friendly(db.bytes)} / {friendly(d1GuardBytes)}</span></div>)}
   <p>{t("At 399 MB, guarded telemetry writers stop accepting new D1 samples, leaving 1 MB below the 400 MB guard. If D1 size cannot be measured, new samples are not written. Billing and payment operations are not gated by this telemetry policy.")}</p>
   <h2 style={{fontSize:17,margin:"16px 0 8px"}}>{t("Cloudflare account quotas")}</h2>
   {accountUsage?<>
     {([
       ["Workers daily requests","workers_daily_requests","workers_daily_requests_limit",false],
       ["D1 daily rows read","d1_daily_rows_read","d1_daily_read_limit",false],
       ["D1 daily rows written","d1_daily_rows_written","d1_daily_write_limit",false],
       ["D1 account storage","d1_account_storage_bytes","d1_account_storage_limit_bytes",true],
       ["R2 storage","r2_storage_bytes","r2_storage_limit_bytes",true],
       ["R2 Class A operations","r2_class_a_operations","r2_class_a_limit",false],
       ["R2 Class B operations","r2_class_b_operations","r2_class_b_limit",false],
      ] as const).map(([label,used,limit,bytes])=>{
        const value=accountUsage.values[used], cap=accountUsage.values[limit];
        const display=(v:number|null)=>bytes?friendly(v):v===null?t("Not reported"):v.toLocaleString();
        const pressure=quotaPressure(value,cap);
        return <div key={used} style={line}><strong>{t(label)}</strong>
         <span>{display(value)} / {display(cap)}{pressure!==null&&pressure>0&&
          <span data-quota-pressure={pressure} role={pressure>=95?"alert":undefined}> · {pressure}% {t("threshold reached")}</span>}</span>
        </div>;
      })}
     <p>{t("Observed at")} {new Date(accountUsage.observed_at).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"})}</p>
     <p>{t("Reported account cost")}: {accountUsage.billing
      ? new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",maximumFractionDigits:6}).format(accountUsage.billing.amount_usd_micros/1_000_000)+" · "+accountUsage.billing.period
      : t("Unknown — verified billing data not connected")}</p>
   </>:<p>{t("Current Workers, D1, R2 and account billing metrics are unavailable.")}</p>}
  </section>
  <section style={{background:"#fff",border:"1px solid #cbd5e1",borderRadius:12,padding:17}}>
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("Preservation controls")}</h2>
   <p style={{margin:0,color:"#166534",fontWeight:700}}>{t("Financial, KYC, customer and required regulatory records must be preserved. Saving a storage draft never deletes records.")}</p>
   <p style={{fontSize:12,color:"#475569",margin:"12px 0 0"}}>{t("New temporary KV values may use TTL when explicitly added for caching. Source code and public UI assets stay in private GitHub plus Cloudflare; original customer documents and previous versions remain in private R2.")}</p>
   <p style={{fontSize:12,color:"#64748b",margin:"12px 0 0"}}>{t("Checked:")} {new Date(report.checked_at).toLocaleString("en-GB",{timeZone:"Asia/Dhaka"})}</p>
  </section>
 </main>;
}
