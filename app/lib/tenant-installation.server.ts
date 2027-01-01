import {packageWrite} from "./tenant-package-sync.server";
import {hashPassword,isSameOrigin,safeSecretEqual} from "./auth.server";
import {paymentPortalTenant,type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {defaultUi} from "./ui-catalog";
import {validateUi} from "./ui-contract";
import {localizationKeys,validateTenantLocalization} from "./tenant-localization";
import {verifyLicense} from "../server/license/verifier";
import {collectorControlDefaults,collectorControlKey} from "./collector-policy.server";

export type InstallationEnv=PaymentPolicyEnv & {ERP_INSTALL_MODE?:string;ERP_INSTALL_ORIGIN?:string;ERP_LICENSE_PUBLIC_KEY?:string};
const noStore={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};
const reply=(success:boolean,message:string,status:number,extra:Record<string,unknown>={})=>Response.json({success,message,...extra},{status,headers:noStore});
const invalidField=(field:string,message:string)=>reply(false,message,400,{field});

// Only fresh, dedicated, already-migrated DBs qualify. Never infer tenant or
// installer origin from the request body or a forwarded Host header.
function contextFor(env:InstallationEnv,request:Request){
 if(env.ERP_INSTALL_MODE!=="isolated-d1-v1"||typeof env.ADMIN_SETUP_TOKEN!=="string"||env.ADMIN_SETUP_TOKEN.length<32||
    typeof env.ERP_LICENSE_PUBLIC_KEY!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(env.ERP_LICENSE_PUBLIC_KEY)||
    typeof env.ERP_INSTALL_ORIGIN!=="string")return null;
 const tenantId=paymentPortalTenant(env);
 if(!tenantId)return null;
 try{
  const origin=new URL(env.ERP_INSTALL_ORIGIN);
  if(origin.protocol!=="https:"||origin.origin!==env.ERP_INSTALL_ORIGIN||origin.origin!==new URL(request.url).origin||origin.port)return null;
  return {tenantId,origin:origin.origin,publicKey:env.ERP_LICENSE_PUBLIC_KEY,setupToken:env.ADMIN_SETUP_TOKEN};
 }catch{return null;}
}
// Static table names only. Installation is not allowed to overwrite seeded
// users, existing customers, invoices, merchant configuration or router data.
const emptyGuard=[
 "staff","staff_auth","customers","invoices","payments","payment_merchant_accounts",
 "network_ingest_routers","erp_mikrotik_routers","auth_bootstrap","tenant_installation_state",
 "tenant_localization_settings","erp_ui_revisions","erp_ui_drafts"
].map(table=>"NOT EXISTS(SELECT 1 FROM "+table+")").join(" AND ")+
 " AND EXISTS(SELECT 1 FROM erp_ui_publication WHERE singleton=1 AND revision_id IS NULL)";
export async function installationReady(env:InstallationEnv,request:Request):Promise<boolean>{
 if(!contextFor(env,request))return false;
 try{
  const row=await env.DB.prepare("SELECT CASE WHEN "+emptyGuard+" THEN 1 ELSE 0 END AS ready").first<{ready:number}>();
  return row?.ready===1;
 }catch{return false;}
}
async function boundedJson(request:Request):Promise<unknown>{
 if(!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))throw Error("JSON required");
 const reader=request.body?.getReader();
 if(!reader)throw Error("Missing body");
 const decoder=new TextDecoder("utf-8",{fatal:true});
 let size=0,raw="";
 try{
  while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;
   if(size>48000)throw Error("Too large");raw+=decoder.decode(next.value,{stream:true});}
  raw+=decoder.decode();return JSON.parse(raw);
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
// A repeated request after a completed setup (double submit, lost response,
// browser retry) gets the finished state back instead of an error. It writes
// nothing and needs the same setup token, signed license and administrator.
async function completedBy(env:InstallationEnv,tenantId:string,license:string,email:string){
 const row=await env.DB.prepare(`SELECT 1 AS done FROM tenant_installation_state t
  WHERE t.tenant_id=? AND t.signed_license=? AND EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id WHERE s.email=? AND s.role='super_admin')`)
  .bind(tenantId,license,email).first<{done:number}>().catch(()=>null);
 return row?.done===1;
}
const alreadyComplete=()=>reply(true,"This installation is already complete. Sign in using the normal login page.",200,{already:true});
function clean(value:unknown,max:number){
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))throw Error("Invalid text");
 return value.trim();
}
export async function completeTenantInstallation(env:InstallationEnv,request:Request):Promise<Response>{
 const ctx=contextFor(env,request);
 if(!ctx)return reply(false,"Installation is unavailable.",404);
 if(request.method!=="POST"||!isSameOrigin(request))return reply(false,"Invalid request.",403);
 let body:Record<string,unknown>;
 try{
  const input=await boundedJson(request);
  const keys=["setupToken","license","organization_name","name","email","phone","password","localization"];
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))throw Error("Invalid fields");
  body=input as Record<string,unknown>;
 }catch{return reply(false,"Invalid setup request.",400);}
 if(typeof body.setupToken!=="string"||body.setupToken.length>1024||!safeSecretEqual(body.setupToken,ctx.setupToken))return reply(false,"Invalid setup authorization.",403);
 if(typeof body.license!=="string"||body.license.length>24000)return reply(false,"A valid installation license is required.",403);
 const license=await verifyLicense(body.license,ctx.publicKey,{tenantId:ctx.tenantId,origin:ctx.origin});
 if(license.status!=="active")return reply(false,"A valid installation license is required.",403);
 const licenseToken=body.license;
 let name:string,email:string,phone:string,org:string,password:string,profile:ReturnType<typeof validateTenantLocalization>,brandJson:string;
 // Each field is checked on its own so the page can point at the one to fix.
 try{org=clean(body.organization_name,80);}catch{return invalidField("organization_name","Enter the organization name (up to 80 characters).");}
 try{name=clean(body.name,150);}catch{return invalidField("name","Enter the administrator's name.");}
 try{email=clean(body.email,254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error("Invalid email");}
 catch{return invalidField("email","Enter a valid email address.");}
 try{phone=body.phone===""?"":clean(body.phone,30);if(phone&&!/^\+[1-9]\d{6,14}$/.test(phone))throw Error("Use E.164 phone");}
 catch{return invalidField("phone","Check the phone number. Enter it without the country code.");}
 if(typeof body.password!=="string"||body.password.length<12||body.password.length>256)return invalidField("password","Use a password of at least 12 characters.");
 password=body.password;
 try{profile=validateTenantLocalization(body.localization);}catch{return invalidField("localization","Check the country settings: time zone, language, currency and dial code.");}
 try{
  // Publish through the existing immutable UI revision/catalog contract, not
  // another branding table. New installations never inherit an ISP's logo.
  const ui=defaultUi();
  ui.branding={...ui.branding,companyName:org,logoMode:"hidden",logoAsset:null,
    faviconMode:"hidden",faviconAsset:null,bannerMode:"hidden",bannerAsset:null,
    loginTitleDisplay:"company",loginTitle:{en:org,bn:org},loginLogoMode:"hidden",loginLogoAsset:null,
    address:"",helpline:""};
  ui.documents=ui.documents.map(d=>({...d,showLogo:false}));
  validateUi(ui);brandJson=JSON.stringify(ui);
 }catch{return invalidField("organization_name","Check the organization name.");}
 if(!await installationReady(env,request)){
  if(await completedBy(env,ctx.tenantId,licenseToken,email))return alreadyComplete();
  return reply(false,"Installation is locked or the isolated schema is not ready.",409);
 }
 try{
  const hashed=await hashPassword(password),claim=crypto.randomUUID(),now=Date.now();
  const owns="EXISTS(SELECT 1 FROM tenant_installation_state WHERE tenant_id=? AND claim_id=?)";
  const staffId="(SELECT id FROM staff WHERE email=? AND role='super_admin')";
  const cols=localizationKeys.join(","),values=localizationKeys.map(k=>profile[k]);
  // D1 batch is transactional. The first statement rechecks the empty DB
  // within that transaction. Every dependent insert is fenced by the claim.
  // No existing row is updated, no credentials or license are logged.
  const quota=packageWrite(env.DB,ctx.tenantId,license.claims,licenseToken);
  // Store the shared safe defaults only for the winning installation claim.
  // A preseeded policy (including explicit OFF) is kept byte-for-byte. This
  // preference does not create a host, enrollment, POP or cloud resource.
  const collectorDefaults=env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+owns+" ON CONFLICT(key) DO NOTHING")
   .bind(collectorControlKey,JSON.stringify(collectorControlDefaults()),ctx.tenantId,claim);
  const statements=[
   env.DB.prepare("INSERT INTO tenant_installation_state(tenant_id,claim_id,signed_license,completed_at_ms) SELECT ?,?,?,? WHERE "+emptyGuard+" ON CONFLICT(tenant_id) DO NOTHING").bind(ctx.tenantId,claim,licenseToken,now),
   env.DB.prepare("INSERT INTO auth_bootstrap(id,completed_at) SELECT 1,datetime('now') WHERE "+owns).bind(ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO staff(name,email,phone,role,is_active) SELECT ?,?,?,'super_admin',1 WHERE "+owns).bind(name,email,phone||null,ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) SELECT "+staffId+",?,?,? WHERE "+owns).bind(email,hashed.passwordHash,hashed.passwordSalt,hashed.iterations,ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO tenant_localization_settings(tenant_id,"+cols+",revision,change_id,updated_by,updated_at_ms) SELECT "+Array(values.length+1).fill("?").join(",")+",1,?,"+staffId+",? WHERE "+owns).bind(ctx.tenantId,...values,claim,email,now,ctx.tenantId,claim),
   collectorDefaults,
   env.DB.prepare("INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) SELECT NULL,?,'publish',"+staffId+",? WHERE "+owns).bind(claim,email,brandJson,ctx.tenantId,claim),
   env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT "+staffId+",'installation.complete','settings','tenant_installation',?,? WHERE "+owns).bind(email,ctx.tenantId,JSON.stringify({license_id:license.claims.license_id,setup_mode:"isolated-d1-v1"}),ctx.tenantId,claim)
   ,...(quota?[quota]:[])
  ];
  const result=await env.DB.batch(statements);
  if(result.length!==statements.length||!result.every(r=>r.success))return reply(false,"Installation could not be completed. Verify the isolated database and migration history.",503);
  // The stored claim decides the outcome, not per-statement change counts:
  // D1 can count rows written by triggers (the UI publish trigger writes two
  // more), and a package-limit row that is already current changes nothing.
  const outcome=await env.DB.prepare(`SELECT
    EXISTS(SELECT 1 FROM tenant_installation_state WHERE tenant_id=? AND claim_id=?) AS won,
    EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id WHERE s.email=? AND s.role='super_admin') AS admin,
    EXISTS(SELECT 1 FROM tenant_localization_settings WHERE tenant_id=? AND change_id=?) AS locale,
    EXISTS(SELECT 1 FROM erp_ui_revisions WHERE request_id=?) AS brand`)
   .bind(ctx.tenantId,claim,email,ctx.tenantId,claim,claim).first<{won:number;admin:number;locale:number;brand:number}>();
  if(!outcome?.won){
   if(await completedBy(env,ctx.tenantId,licenseToken,email))return alreadyComplete();
   return reply(false,"Installation is locked or the isolated schema is not ready.",409);
  }
  if(!outcome.admin||!outcome.locale||!outcome.brand)return reply(false,"Installation needs recovery review. Do not retry; contact support.",503);
  // No automatic login/session bypass; use the existing verified login flow.
  return reply(true,"Administrator and installation profile created. Sign in using the normal login page.",201);
 }catch{return reply(false,"Installation could not be completed. Verify the isolated database and migration history.",503);}
}
