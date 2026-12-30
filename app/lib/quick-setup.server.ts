import type {AuthEnv,StaffSession} from "./auth.server";
import {hasPermission} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {tenantSettingsAdmin,settingsAreaAccess} from "./master-settings-access.server";
import {featureEnabled} from "./enterprise-controls.server";
import {cascade} from "./cascade.server";
import {published} from "./ui-settings.server";
import {settingsTabAccess} from "./payment-settings-access.server";
import {isSmsModuleEnabled} from "./sms";

import {type SetupState} from "./quick-setup";
export const quickSetupHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
const stateKey=(tenant:string)=>"quick_setup."+tenant+".state";
export function parseSetupState(value:string|null):SetupState{
 if(value===null)return "pending";
 if(["pending","later","complete_deferred","complete_reviewed"].includes(value))return value as SetupState;
 throw new Response("Setup state unavailable",{status:503,headers:quickSetupHeaders});
}
export function setupStep(ready:{brand:boolean;router:boolean;package:boolean}) {
 return !ready.brand?1:!ready.router?2:!ready.package?3:4;
}

export async function quickSetupAccess(env:AuthEnv,actor:StaffSession){
 // This is for licensed, dedicated ISP installations, never platform staff or a
 // shared registry. Resolve identity and entitlement on every request.
 if(env.PAYMENT_POLICY_MODE!=="central_managed"||!await tenantSettingsAdmin(env,actor)||
   !await featureEnabled(env,"quick_setup_wizard"))return null;
 const tenant=await installationTenant(env),rights=await cascade(env,actor);
 if(rights.pathLevel("/settings")<3||!hasPermission(actor,"roles.manage")||!rights.permission("roles.manage"))return null;
 return {tenant,rights};
}
export async function quickSetupOperation(env:AuthEnv,actor:StaffSession,operation:"router"|"package"){
 const access=await quickSetupAccess(env,actor);
 if(!access)return false;
 const {rights}=access;
 if(operation==="router")return rights.pathLevel("/modules/mikrotik")>=3&&hasPermission(actor,"network.mikrotik.view")&&rights.permission("network.mikrotik.view")&&hasPermission(actor,"network.mikrotik.manage")&&rights.permission("network.mikrotik.manage")&&await featureEnabled(env,"mikrotik_workspace");
 return rights.pathLevel("/configuration/package")>=3;
}
export async function quickSetupVisible(env:AuthEnv,actor:StaffSession){
 return !!await quickSetupAccess(env,actor).catch(()=>null);
}
async function readState(db:D1Database,tenant:string){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(stateKey(tenant)).first<{value:string}>();
 return {raw:row?.value??null,state:parseSetupState(row?.value??null)};
}
export async function quickSetupPrompt(env:AuthEnv,actor:StaffSession){
 try{
  const access=await quickSetupAccess(env,actor);
  if(!access)return false;
  const {state}=await readState(env.DB,access.tenant);
  if(state!=="pending")return false;
  // Never interrupt existing live installations. An opted-in, empty ISP is
  // eligible on the first dashboard visit after its verified login.
  const fresh=await env.DB.prepare("SELECT 1 AS fresh WHERE NOT EXISTS(SELECT 1 FROM customers) AND NOT EXISTS(SELECT 1 FROM invoices) AND NOT EXISTS(SELECT 1 FROM payments)").first();
  return !!fresh;
 }catch{return false;}
}

export async function quickSetupSnapshot(env:AuthEnv,actor:StaffSession,access:NonNullable<Awaited<ReturnType<typeof quickSetupAccess>>>) {
 const {tenant,rights}=access,db=env.DB;
 const permit=(permission:string)=>hasPermission(actor,permission)&&rights.permission(permission);
 const [current,studio,tabs,sms,routerFeature]=await Promise.all([
  readState(db,tenant),settingsAreaAccess(env,actor,"ui_studio").catch(()=>false),
  settingsTabAccess(env,actor).catch(()=>null),isSmsModuleEnabled(db).catch(()=>false),featureEnabled(env,"mikrotik_workspace")
 ]);
 const brandAllowed=studio&&permit("ui.customize")&&permit("ui.publish")&&rights.pathLevel("/settings/customizer")>=3;
 const canUpload=brandAllowed&&permit("ui.brand.assets");
 const routerAllowed=routerFeature&&permit("network.mikrotik.view")&&permit("network.mikrotik.manage")&&rights.pathLevel("/modules/mikrotik")>=3;
 const packageAllowed=permit("roles.manage")&&rights.pathLevel("/configuration/package")>=3;
 const paymentAllowed=!!tabs?.mfs&&permit("payment.configure")&&permit("payments.settlement.settings")&&rights.pathLevel("/settings/payments")>=3;
 // The legacy SMS vault is owner-standalone only. Do not offer an unavailable
 // credential form to a managed tenant, or conflate a relay with a live sender.
 const relayAllowed=sms&&permit("roles.manage")&&rights.pathLevel("/settings/network-connectors")>=3&&rights.pathLevel("/modules/sms")>=1;
 const [snapshot,routers,packages]=await Promise.all([
  brandAllowed?published(db,undefined,tenant):null,
  routerAllowed?db.prepare(`SELECT
   EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)) AS present,
   EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.is_active=1 AND r.last_test_status='connected' AND r.last_test_at IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers m WHERE m.router_id=r.id AND m.tenant_id<>?)) AS verified`).bind(tenant,tenant).first<{present:number;verified:number}>():null,
  packageAllowed?db.prepare("SELECT EXISTS(SELECT 1 FROM packages WHERE is_active=1 AND length(trim(name))>0 AND speed_mbps>0 AND price>=0 AND duration_days>0) AS ready").first<{ready:number}>():null
 ]);
 const branding=snapshot?.config.branding;
 const brand=snapshot&&branding?{
  companyName:branding.companyName,helpline:branding.helpline,address:branding.address,
  logoAsset:branding.logoMode==="uploaded"?branding.logoAsset:null,revision:snapshot.revision
 }:null;
 const logo=brand?.logoAsset?await db.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose='logo'").bind(brand.logoAsset).first():null;
 const ready={brand:!!(brand?.companyName.trim()&&brand.helpline.trim()&&brand.address.trim()&&logo),
  router:routers?.verified===1,package:packages?.ready===1};
 return {state:current.state,expected:current.raw,brand,canUpload,brandAllowed,routerAllowed,
  routerPresent:routers?.present===1,packageAllowed,paymentAllowed,relayAllowed,ready,step:setupStep(ready)};
}
export async function saveSetupState(db:D1Database,tenant:string,actor:StaffSession,expected:string|null,next:SetupState){
 const update=db.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE ? IS NULL
   OR EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value IS ?`)
   .bind(stateKey(tenant),next,expected,stateKey(tenant),expected,expected);
 const audit=db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 SELECT ?,'quick_setup.progress','settings','tenant',?,? WHERE changes()=1`)
   .bind(actor.staffId,tenant,JSON.stringify({state:next}));
 const [changed]=await db.batch([update,audit]);
 if(changed.meta.changes!==1)throw new Response("Setup changed. Reload and try again.",{status:409,headers:quickSetupHeaders});
}

export type QuickSetupSnapshot=Awaited<ReturnType<typeof quickSetupSnapshot>>;
