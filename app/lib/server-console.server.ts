import { getStaffSession, isSameOrigin, type AuthEnv, type StaffSession } from "./auth.server";
import { platformSettingsOwner } from "./master-settings-access.server";

export type ServerConsoleEnv = AuthEnv & { SERVER_CONSOLE_ALLOWED_ORIGINS?: string };
const setting = "platform.server_console";
const revisionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const consolePrivateHeaders = { "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer" } as const;

export function consoleOrigin(value:unknown) {
  // Exact HTTPS DNS origin only. No credentials, URL path, nonstandard listener,
  // address literals, or referral data. Never fetch or proxy this destination.
  if(typeof value!=="string"||value.length>262||value.trim()!==value||!/^https:\/\/[a-z0-9.-]+\/?$/i.test(value))return null;
  let origin:URL;
  try{origin=new URL(value);}catch{return null;}
  const host=origin.hostname;
  if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)||
     /(?:^|\.)(?:localhost|local|internal|lan|home|invalid|test|example|onion)$/.test(host))return null;
  return origin.origin;
}

function allowed(env:ServerConsoleEnv,request:Request) {
  const self=new URL(request.url).origin;
  const raw=env.SERVER_CONSOLE_ALLOWED_ORIGINS??"";
  if(raw.length>4208)return [];
  return [...new Set(raw.split(",").map(value=>consoleOrigin(value.trim())).filter((value):value is string=>!!value&&value!==self))];
}

export async function requireConsoleOwner(env:ServerConsoleEnv,request:Request,mutation=false) {
  if(mutation&&(request.method!=="POST"||!isSameOrigin(request)))throw new Response("Forbidden",{status:403,headers:consolePrivateHeaders});
  const actor=await getStaffSession(env,request);
  if(!actor)throw new Response("Staff login required",{status:401,headers:consolePrivateHeaders});
  if(!await platformSettingsOwner(env,actor))throw new Response("Platform owner required",{status:403,headers:consolePrivateHeaders});
  return actor;
}

async function readSetting(env:ServerConsoleEnv) {
  const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(setting).first<{value:string}>();
  if(!row)return {raw:"",revision:"0",origin:null};
  try {
    const record:unknown=JSON.parse(row.value);
    if(record&&typeof record==="object"&&"revision" in record&&typeof record.revision==="string"&&revisionPattern.test(record.revision)&&
       "origin" in record&&(record.origin===null||consoleOrigin(record.origin)===record.origin))
      return {raw:row.value,revision:record.revision,origin:record.origin as string|null};
  }catch{}
  throw new Response("Console setting unavailable",{status:503,headers:consolePrivateHeaders});
}

export async function loadServerConsole(env:ServerConsoleEnv,request:Request) {
  const options=allowed(env,request), current=await readSetting(env);
  const origin=current.origin&&options.includes(current.origin)?current.origin:null;
  return {options,origin,revision:current.revision,withdrawn:!!current.origin&&!origin};
}

export async function saveServerConsole(env:ServerConsoleEnv,request:Request,actor:StaffSession,selection:FormDataEntryValue|null,expected:FormDataEntryValue|null) {
  if(typeof selection!=="string"||typeof expected!=="string"||!(expected==="0"||revisionPattern.test(expected)))
    throw new Response("Invalid console setting",{status:400,headers:consolePrivateHeaders});
  const origin=selection===""?null:consoleOrigin(selection);
  if(selection!==""&&(!origin||!allowed(env,request).includes(origin)))
    throw new Response("Console destination is not approved",{status:400,headers:consolePrivateHeaders});
  const current=await readSetting(env);
  if(current.revision!==expected)throw new Response("Reload settings before saving",{status:409,headers:consolePrivateHeaders});
  if(current.origin===origin)return false;
  // Recheck the platform owner's active, unscoped status and prior revision at
  // write time. Both settings and audit either commit together or roll back.
  const next=JSON.stringify({origin,revision:crypto.randomUUID()});
  const [write]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS (
      SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
      WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
      AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)
      AND NOT EXISTS (SELECT 1 FROM staff_branch_scopes b WHERE b.staff_id=s.id)
      AND NOT EXISTS (SELECT 1 FROM staff_direct_pop_scopes p WHERE p.staff_id=s.id))
      AND COALESCE((SELECT value FROM settings WHERE key=?),'')=?
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`)
      .bind(setting,next,actor.staffId,setting,current.raw),
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,'security.server_console.change','security','settings',?,?,? WHERE changes()=1`)
      .bind(actor.staffId,setting,JSON.stringify({configured:!!current.origin}),JSON.stringify({configured:!!origin}))
  ]);
  if(write.meta.changes!==1)throw new Response("Reload settings before saving",{status:409,headers:consolePrivateHeaders});
  return true;
}
