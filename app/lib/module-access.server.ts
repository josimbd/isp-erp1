import {allowedLevel,resourceOf,forbidden} from "./access-levels";
import type {AuthEnv} from "./auth.server";
import {licensedModules} from "./commercial-license-scope.server";
import {installationTenant} from "./installation-identity.server";
import {permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";

// Route ownership is structural. Module and gateway choices come from the
// installation's registry on each request. Multiple matching owners intersect.
// A commercial licence can only narrow those choices, never add to them.
const routes:Record<string,RegExp>={
 dashboard:/^(?:$|dashboard(?:-|$))/,
 clients:/^(?:customers?|customer-retention|website-connection|map-customers|change-package|orders|package-history|zones)(?:[-/]|$)/,
 billing:/^(?:billing|monthly-billing|cron\/daily-billing|invoices?|settings\/(?:invoice-brand|billing-grace|expired-access)|customers\/[^/]+\/billing-date)(?:[-/]|$)/,
 payments:/^(?:(?:settings\/|billing\/|client\/|webhooks\/)?(?:pay|payments?|bkash|nagad|upay|unmatched-payments|merchant-payment|mfs|proxy-installer))(?:[-/]|$)/,
 mikrotik:/^(?:network$|(?:integrations\/|network\/|modules\/)?mikrotik|modules\/network|network\/(?:router-topology|olt-router-discovery|cache-server))(?:[-/]|$)/,
 pppoe_monitoring:/^(?:network\/online-clients|pppoe|client-remote-ip)(?:[-/]|$)/,
 olt_onu:/^(?:(?:network\/|collector\/)?olt|universal-olt)(?:[-/]|$)/,
 fiber:/^(?:map-fiber|network\/ftth-gis|(?:network|settings)\/optical-distribution|optical)(?:[-/]|$)/,
 vas:/^modules\/vas(?:[-/]|$)/,
 switch_monitoring:/^(?:network\/)?switch(?:[-/]|$)/,
 collector:/^(?:(?:network\/)?collector|downloads\/collector|network\/devices\/collector|(?:olt|switch)\/collector|dnsb-collectors)(?:[-/.]|$)/,
 btrc_logs:/^(?:btrc|reports\/btrc|downloads\/log-agent|network[-/]accounting|dnsb-collectors)(?:[-/]|$)/,
 hrm:/^(?:hrm|modules\/(?:hrm|hr-payroll|leave|events)|settings\/attendance-shifts)(?:[-/]|$)/,
 accounting:/^(?:finance|demo-finance)(?:[-/]|$)/,
 branches:/^(?:pop|branches)(?:[-/]|$)/,
 reseller:/^(?:reseller|finance\/reseller-wallets|pop\/(?:wallets|renewals|sms))(?:[-/]|$)/,
 customer_portal:/^(?:client|client-portal|portal|modules\/client-portal|settings\/expired-access|internet-expired|pay\/expired)(?:[-/]|$)/,
 notifications:/^(?:(?:settings\/|modules\/)?sms|portal-notices|billing-notifications)(?:[-/]|$)/,
 mobile:/^(?:mobile|settings\/mobile-presentation)(?:[-/]|$)/,
 ai_support:/^(?:(?:client\/)?jos-ai|(?:client|mobile)\/support-assistant|(?:settings\/)?ai-command(?:-center)?)(?:[-/]|$)/,
 backup_restore:/^(?:backup|storage|settings\/disaster-recovery|recovery-agent)(?:[-/]|$)/,
 branding:/^(?:settings\/invoice-brand|erp-appearance)(?:[-/]|$)/,
 inventory:/^(?:inventory|modules\/inventory|jos-inventory|verify)(?:[-/]|$)/,
 support:/^(?:support|tickets|field|client\/support-assistant|mobile\/support-assistant)(?:[-/]|$)/
};
const owners:Record<string,string>={
 customer:"clients",customers:"clients",client:"clients",invoice:"billing",invoices:"billing",payment:"payments",payment_gateway:"payments",
 branch:"branches",pop:"branches",sms:"notifications",attendance:"hrm",staff:"hrm",payroll:"hrm",leave:"hrm",
 cache:"mikrotik",ai:"ai_support",backup:"backup_restore",storage:"backup_restore",finance:"accounting",olt:"olt_onu",switch:"switch_monitoring",
 btrc:"btrc_logs",tickets:"support",pppoe:"pppoe_monitoring",resellers:"reseller"
};
function key(path:string){
 return decodeURIComponent(path.split(/[?#]/,1)[0]).toLowerCase().replace(/\\/g,"/").replace(/\/+/g,"/").replace(/^\/+|\/+$/g,"").replace(/\.data$/,"").replace(/^api\//,"").replace(/^_root$/,"");
}
function gateway(path:string){
 if(["querybill","paybill","searchtransaction"].includes(path))return "bkash_paybill";
 if(/bkash[-/]?(?:paybill|billquery|billpayment)/.test(path))return "bkash_paybill";
 if(/nagad[-/]?(?:paybill|billquery|billpayment)/.test(path))return "nagad_paybill";
 return path.match(/(?:^|\/)(bkash|nagad|upay)(?:[-/]|$)/)?.[1];
}
export async function moduleAccess(env:AuthEnv){
 const managed=env.PAYMENT_POLICY_MODE==="central_managed",licensed=licensedModules(env);
 const grants=new Set<string>();
 const levels=new Map<string,number>();
 const deniedActions=new Set<string>();
 const capabilities=new Set<string>();
 let policy:ReadonlySet<string>=new Set();
 if(managed){
  const id=await installationTenant(env),db=env.PAYMENT_POLICY_DB,now=Date.now();
  if(!db)throw Error("Module registry unavailable");
  const [rules,rows,payments]=await Promise.all([
    db.prepare("SELECT control_key,policy FROM saas_enterprise_controls WHERE tenant_id=? AND (control_key LIKE 'level.%' OR control_key LIKE 'access.%' OR control_key LIKE 'action.%')").bind(id).all<{control_key:string;policy:string}>(),
    db.prepare(`SELECT g.module_key FROM saas_module_grants g
   JOIN saas_tenants t ON t.tenant_id=g.tenant_id JOIN saas_licenses l ON l.tenant_id=t.tenant_id
   WHERE g.tenant_id=? AND g.enabled=1 AND t.state='active' AND l.starts_at_ms<=?
   AND (l.expires_at_ms IS NULL OR l.expires_at_ms>?)`).bind(id,now,now).all<{module_key:string}>(),readPaymentPolicy(env)]);
  for(const r of rows.results)grants.add(r.module_key);
  for(const r of rules.results){
   if(r.control_key.startsWith("level."))levels.set(r.control_key.slice(6),["locked","default_off","default_on","allow"].indexOf(r.policy));
   else if(r.control_key.startsWith("action.")){
    if(r.policy==="locked")deniedActions.add(r.control_key.slice(7));
   }
   else if(["allow","default_on"].includes(r.policy))capabilities.add(r.control_key.slice(7));
  }
  policy=payments;
 }
 const level=(name:string)=>allowedLevel(k=>levels.get(k)??3,name);
 const has=(name:string)=>(!managed||grants.has(name))&&(!licensed||licensed.has(name));
 const gatewayAllowed=(provider:string)=>!managed||permitsGateway(policy,provider);
 function pathAllowed(path:string){
  if(!managed&&!licensed)return true;
  const route=key(path),provider=gateway(route);
  return level(resourceOf(path))>0&&(!provider||(has("payments")&&gatewayAllowed(provider)))&&Object.entries(routes).every(([name,re])=>!re.test(route)||has(name));
 }
 function permissionAllowed(module:string,permission:string){
  // Registry-backed staff/role assignment always supplies the module.
  // The owner-only runtime action is evaluated with an empty module.
  if(permission==="cache.server.license"&&(module!==""||managed))return false;
  if(!managed&&!licensed)return true;
  if(deniedActions.has(permission))return false;
  return [module,permission].every(value=>{
   const prefix=value.toLowerCase().replace(/^network\./,"").split(".")[0];
   const owner=Object.hasOwn(owners,prefix)?owners[prefix]:prefix;
   return (!Object.hasOwn(routes,owner)||has(owner))&&(!["bkash","nagad","upay","bkash_paybill","nagad_paybill"].includes(prefix)||gatewayAllowed(prefix));
  });
 }
 const capabilityAllowed=(key:string)=>has(key.split(".")[0])&&(!managed||capabilities.has(key));
 return {has,pathAllowed,permissionAllowed,capabilityAllowed,level};
}
export async function moduleGate(env:AuthEnv,path:string){
 if(env.PAYMENT_POLICY_MODE!=="central_managed"&&!licensedModules(env))return null;
 const deny=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"private, no-store"}});
 try{
  const route=key(path);
  if(!Object.values(routes).some(re=>re.test(route))&&!gateway(route)&&!resourceOf(path))return null;
  return (await moduleAccess(env)).pathAllowed(path)?null:forbidden();
 }catch{return deny(503);}
}
