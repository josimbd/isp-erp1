import {forbidden} from "./access-levels";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "./auth.server";
import {cascade,type Capability} from "./cascade.server";

const noStore={"Cache-Control":"private, no-store"};
const reject=(status=403)=>status===403?forbidden():Response.json({success:false,error:"Access denied"},{status,headers:noStore});
const downloads:Record<string,[Capability,string]>={
 "/reports/btrc-ip-log.csv":["btrc_logs.export","csv"],
 "/reports/btrc-ip-log.xlsx":["btrc_logs.export","xlsx"],
 "/reports/btrc-ip-log.print":["btrc_logs.export","print"],
 "/reports/btrc-client-detail.csv":["btrc_logs.export","csv"],
 "/billing/payment-receipt":["payments.print","print/pdf"],
 "/billing/invoices/print":["billing.print","print/pdf"]
};
const localExports:Record<string,string>={"clients.export":"customers.view","billing.export":"billing.view","payments.export":"payments.view"};
export async function transferRequest(env:AuthEnv,request:Request){
 const url=new URL(request.url);
 let path:string;
 try{path=decodeURIComponent(url.pathname).replace(/\/+/g,"/").replace(/\/+$/,"").replace(/\.data$/i,"").toLowerCase();}catch{return reject(400);}
 const post=request.method==="POST";
 const local=path==="/api/transfer-authorize";
 let [key,format]:[Capability?,string?]=Object.hasOwn(downloads,path)?downloads[path]:[];
 if(path==="/billing/collections"&&url.searchParams.has("provider_export")){
  const print=url.searchParams.get("provider_export")==="print";
  key=print?"payments.print":"payments.export";format=print?"print/pdf":"csv";
 }
 if(path==="/customers/bulk-import")key="clients.import";
 if(path==="/api/customers/bulk"&&post)key="clients.bulk";
 if(path==="/api/hrm/legacy-employee-imports"&&post){key="hrm.import";format="json";}
 if(path==="/api/customers"&&post&&request.headers.get("X-ERP-Migration")==="1"){key="clients.import";format="json";}
 if(path==="/api/customers-bulk-preview"&&post){
   key="clients.import";
   if(!isSameOrigin(request))return reject();
   const body=await request.clone().json<{operation?:string;format?:string}>().catch(()=>null);
   if(body?.operation==="commit")format=["csv","xls","xlsx","json"].includes(body.format??"")?body.format:"structured";
 }
 if(path==="/api/sms-logs"&&(url.searchParams.has("export")||url.searchParams.has("format"))){key="notifications.export";format="csv";}
 if(path==="/api/sms-send"&&post&&isSameOrigin(request)){
   const b=await request.clone().json<{action?:string}>().catch(()=>null);
   if((b?.action??url.searchParams.get("action"))==="reveal")key="notifications.secrets";
 }
 if(/^\/api\/payments\/(?:provider-profile|bkash-v2)\/(?:profile-reveal|credentials-reveal)$/.test(path))key="payments.secrets";
 if(post&&["/settings/payments","/payments"].includes(path)&&isSameOrigin(request)){
   const form=await request.clone().formData().catch(()=>null);
   if(["merchant_reveal","global_reveal"].includes(String(form?.get("intent"))))key="payments.secrets";
 }
 if(!local&&!key)return null;
 if((post&&!isSameOrigin(request))||(local&&!post))return reject();
 try{
  const actor=await getStaffSession(env,request);
  if(!actor)return reject(401);
  if(local){
   const b=await request.json<{key:Capability;format:string}>();
   if(!Object.hasOwn(localExports,b.key)||!hasPermission(actor,localExports[b.key])||!["csv","xls","print/pdf"].includes(b.format))return reject();
   key=b.key;format=b.format;
  }
  const rights=await cascade(env,actor);
  if(!key||!rights.allowed.has(key)){
   if(key?.endsWith(".import"))return forbidden("Import Permission Required · ইমপোর্ট করার অনুমতি প্রয়োজন।");
   if(key?.endsWith(".export"))return forbidden("Export Permission Required · এক্সপোর্ট করার অনুমতি প্রয়োজন।");
   if(key?.endsWith(".print"))return forbidden("Print Permission Required · প্রিন্ট করার অনুমতি প্রয়োজন।");
   return reject();
  }
  if(format&&request.method!=="HEAD")await rights.audit(key,format);
  return local?Response.json({success:true},{headers:noStore}):null;
 }catch{return reject(503);}
}
