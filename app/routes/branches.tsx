import {revokeRemovedScope} from "../lib/staff-revocation.server";
import {hardwareRights} from "../lib/hardware-permissions";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "../lib/db";
import { BranchWorkspace } from "../components/BranchWorkspace";
import {readPopMode} from "../lib/pop-mode";
import {archivePop,archivedPops,isArchivedPop} from "../lib/pop-archive.server";
import {newPopWrites,popListDetails,popProfiles,popSetupChoices,profileWrites,loginWrites,popLogin} from "../lib/pop-setup.server";
import {savePopFiles,type IdentityEnv} from "../lib/pop-identity.server";
import {clientSwitches,startClientSwitch} from "../lib/pop-client-switch.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function denied(){return new Response("Branch management permission required",{status:403});}
// The same two permissions as the ON/OFF switch of one client.
const maySwitchClients=(actor:Parameters<typeof hasPermission>[0])=>hasPermission(actor,"customers.update")&&hasPermission(actor,"network.mikrotik.manage");
async function requireManager(env:AuthEnv,request:Request){
 const session=await getStaffSession(env,request);
 if(!session||(!hasPermission(session,"branches.manage")&&session.role!=="admin"&&session.role!=="super_admin")) throw denied();
 return session;
}
// A form revision is a snapshot of the scoped row, never an authorization grant.
// Use a fixed order and raw values: null, empty strings and same-second edits differ.
async function popEditRevision(row:Record<string,unknown>){
 const snapshot=JSON.stringify([
  row.id,row.pop_code,row.branch_id,row.pop_mode,row.status,row.updated_at,
  row.name,row.address,row.contact_person,row.phone,row.zone_id,row.sub_zone_id,row.box_id
 ]);
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(snapshot));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}

// A POP under another POP is a Sub-POP. Before the update is applied there are no links.
async function parentLinks(db:D1Database){
 try{return (await db.prepare("SELECT pop_id,parent_pop_id FROM pop_parents").all<{pop_id:number;parent_pop_id:number}>()).results;}
 catch(error){if(/no such table/i.test(String(error)))return null;throw error;}
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request);
 const manages=!!actor&&(hasPermission(actor,"branches.manage")||["admin","super_admin"].includes(actor.role));
 if(!actor||(!manages&&!hasPermission(actor,"branches.view")))throw denied();
 const db=env.DB;
 const headOffice=(["super_admin","admin"].includes(actor.role) && !await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const granted=await db.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=?").bind(actor.staffId).all<{branch_id:number;pop_id:number|null}>();
 const writableBranches=!manages?[]:granted.results.filter(scope=>scope.pop_id===null).map(scope=>scope.branch_id);
 const access=(column:string,pop:string|null)=>headOffice?"1":`EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=? AND mine.branch_id IS ${column}${pop?" AND (mine.pop_id IS NULL OR mine.pop_id="+pop+")":""})`;
 const read=(sql:string,uses=1)=>{const q=db.prepare(sql);return headOffice?q.all():q.bind(...Array(uses).fill(actor.staffId)).all();};
 const [branches,savedPops,staff,scopes,archived]=await Promise.all([
   read(`SELECT b.*,(SELECT COUNT(*) FROM pops p WHERE p.branch_id=b.id AND ${access("p.branch_id","p.id")}) AS pop_count FROM branches b WHERE ${access("b.id",null)} ORDER BY b.name`,2),
   read(`SELECT p.id,p.pop_code,p.name,p.pop_mode,p.status,p.branch_id,p.address,p.contact_person,p.phone,p.zone_id,p.sub_zone_id,p.box_id,p.created_at${headOffice?",p.updated_at":""},b.name AS branch_name FROM pops p LEFT JOIN branches b ON b.id=p.branch_id WHERE ${access("p.branch_id","p.id")} ORDER BY p.name`),
   headOffice?db.prepare("SELECT id,name,email,role,is_active FROM staff WHERE is_active=1 ORDER BY name").all():Promise.resolve({results:[]}),
   read(`SELECT sbs.id,sbs.staff_id,s.name AS staff_name,sbs.branch_id,b.name AS branch_name,sbs.pop_id,p.name AS pop_name FROM enterprise_staff_scopes sbs JOIN staff s ON s.id=sbs.staff_id LEFT JOIN branches b ON b.id=sbs.branch_id LEFT JOIN pops p ON p.id=sbs.pop_id WHERE ${access("sbs.branch_id","sbs.pop_id")} ORDER BY s.name,b.name,p.name`),
   archivedPops(db)
 ]);
 const pops={results:savedPops.results.filter(p=>!archived.ids.has(Number(p.id)))};
 const branchRows=branches.results.map(b=>({...b,pop_count:pops.results.filter(p=>p.branch_id===b.id).length}));
 const policies=headOffice?(await db.prepare("SELECT scope,grants_json FROM scope_hardware_permissions ORDER BY scope").all<{scope:string;grants_json:string}>()).results:[];

 const locations=!headOffice&&!writableBranches.length?[]:(await db.prepare("SELECT id,name,category,parent_id,status FROM config_options WHERE category IN ('zone','sub-zone','box','district','upazila') ORDER BY name").all<{id:number;name:string;category:string;parent_id:number|null;status:string}>()).results;
 const canSeePopClients=headOffice||hasPermission(actor,"customers.view");
 const canSeeNetwork=headOffice||(canSeePopClients&&hasPermission(actor,"network.nms.view"));
 const canSeeFunding=(headOffice&&hasPermission(actor,"payments.settlement.settings"))||(!headOffice&&hasPermission(actor,"payments.branch_ledger.view"));
 type PopCounts={id:number;clients:number;online:number|null;enabled:number|null;disabled:number|null};
 let popCounts:PopCounts[]|null=null;
 if(canSeePopClients){
  // Use the existing canonical directory router match, never a server label or a guessed POP.
  // Staff see only rows in their existing enterprise scope. Stale/unknown network
  // observations and unsynchronised ON/OFF requests are never counted as verified.
  try{
   const stats=await read(`WITH mapped AS (
     SELECT c.id,directory_router.pop_id,directory_router.branch_id
     FROM customers c LEFT JOIN packages p ON p.id=c.package_id
     JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
     WHERE c.archived_at IS NULL AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'
    )
    SELECT pop.id,COUNT(m.id) AS clients,
    ${canSeeNetwork?`COUNT(CASE WHEN EXISTS(SELECT 1 FROM customer_connection_state cs WHERE cs.customer_id=m.id AND cs.connection_status='online'
      AND datetime(cs.last_checked_at)>=datetime('now','-5 minutes') AND datetime(cs.last_checked_at)<=datetime('now','+1 minute')) THEN 1 END)`:"NULL"} AS online,
    ${canSeeNetwork?`COUNT(CASE WHEN EXISTS(SELECT 1 FROM customer_connection_control ctl WHERE ctl.customer_id=m.id AND ctl.sync_state='synced' AND ctl.desired_state='on') THEN 1 END)`:"NULL"} AS enabled,
    ${canSeeNetwork?`COUNT(CASE WHEN EXISTS(SELECT 1 FROM customer_connection_control ctl WHERE ctl.customer_id=m.id AND ctl.sync_state='synced' AND ctl.desired_state='off') THEN 1 END)`:"NULL"} AS disabled
    FROM pops pop LEFT JOIN mapped m ON m.pop_id=pop.id AND m.branch_id IS pop.branch_id
    WHERE ${access("pop.branch_id","pop.id")} GROUP BY pop.id`);
   popCounts=stats.results as PopCounts[];
  }catch{ /* optional aggregate unavailable; do not substitute zero */ }
 }
 const [links,profiles,setup,list,switches]=await Promise.all([parentLinks(db),popProfiles(db),headOffice&&manages?popSetupChoices(db,actor):null,
  popListDetails(db,actor,{headOffice,clients:canSeePopClients,network:canSeeNetwork}),headOffice&&manages&&maySwitchClients(actor)?clientSwitches(db):null]);
 const details=new Map(profiles?.map(({pop_id,has_nid_number,has_nid_front,has_nid_back,...profile})=>[pop_id,headOffice&&manages?{...profile,has_nid_number,has_nid_front,has_nid_back}:profile])),above=new Map(links?.map(link=>[link.pop_id,link.parent_pop_id])),names=new Map(pops.results.map(row=>[row.id,row.name]));
 const popRows=await Promise.all(pops.results.map(async row=>({
  ...row,...details.get(Number(row.id)),parent_pop_id:above.get(Number(row.id))??null,parent_name:names.get(above.get(Number(row.id)))??null,
  ...(headOffice?{edit_revision:await popEditRevision(row)}:{})
 })));
 return {policies,branches:branchRows,pops:popRows,staff:staff.results,scopes:scopes.results.filter(x=>!archived.ids.has(Number(x.pop_id))),usedCodes:headOffice?archived.codes:[],headOffice,writableBranches,locations,popCounts,canSeePopClients,canSeeNetwork,canSeeFunding,parentsReady:links!==null,profilesReady:profiles!==null,setup,list,switches,canView:headOffice&&manages&&actor.role==="super_admin"&&profiles!==null};

}
// Every new POP starts prepaid with no credit. Billing-only installations have no wallet tables.
async function newPopWallet(env:AuthEnv,code:string){
 const tables=await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('reseller_wallets','reseller_wallet_installation')").first<{n:number}>();
 return tables?.n===2?[env.DB.prepare(`INSERT OR IGNORE INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,enabled)
  SELECT i.tenant_id,'pop:'||p.id,'prepaid',0,0,1 FROM reseller_wallet_installation i JOIN pops p ON p.pop_code=? WHERE i.singleton=1`).bind(code)]:[];
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 const env=context.cloudflare.env as AuthEnv;let actor;
 try{actor=await requireManager(env,request);}catch{return Response.json({error:"Branch management permission required"},{status:403});}
 if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
 const f=await request.formData(),intent=String(f.get("intent")||"");
 const n=(k:string)=>Number(f.get(k)||0),s=(k:string,max=250)=>String(f.get(k)||"").trim().slice(0,max);
 const headOffice=(["super_admin","admin"].includes(actor.role) && !await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const canManageBranch=async(id:number)=>headOffice || Boolean(id&&await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND pop_id IS NULL LIMIT 1").bind(actor.staffId,id).first());
 // Parent is "", "branch:ID" or "pop:ID". Older forms still send branch_id.
 const parentText=String(f.get("parent")??""),parentMatch=/^(branch|pop):([1-9]\d*)$/.exec(parentText);
 if(parentText&&!parentMatch)return Response.json({error:"Select a valid parent Branch / POP."},{status:400});
 const parentPop=parentMatch?.[1]==="pop"?await env.DB.prepare("SELECT id,branch_id,status FROM pops WHERE id=?").bind(Number(parentMatch[2])).first<{id:number;branch_id:number|null;status:string}>():null;
 if(parentMatch?.[1]==="pop"&&parentPop?.status!=="active")return Response.json({error:"Select an active parent POP."},{status:400});
 const ownerBranch=f.has("parent")?(parentPop?parentPop.branch_id:parentMatch?Number(parentMatch[2]):null):n("branch_id")||null;
 if(!headOffice&&(!(intent==="pop-create"||intent==="branch-status")||!await canManageBranch(intent==="pop-create"?ownerBranch??0:n("branch_id"))))return Response.json({error:"Branch management outside your assignment"},{status:403});
 if(n("pop_id")&&await isArchivedPop(env.DB,n("pop_id")))return Response.json({error:"POP not found."},{status:404});
 const rights=[...new Set(f.getAll("rights").map(String))];
 if(!rights.every(r=>Object.hasOwn(hardwareRights,r))||(!headOffice&&f.has("hardware_matrix")))return Response.json({error:"Invalid hardware permissions."},{status:403});
 const matrix=(scope:"pop"|"branch",key:string|number,create:boolean)=>{
  if(!create&&!f.has("hardware_matrix"))return [];
  const table=scope==="pop"?"pops":"branches",column=create?(scope==="pop"?"pop_code":"branch_code"):"id";
  return [env.DB.prepare("INSERT INTO scope_hardware_permissions(scope,grants_json) SELECT ?||id,? FROM "+table+" WHERE "+column+"=? AND changes()=1 ON CONFLICT(scope) DO UPDATE SET grants_json=excluded.grants_json").bind(scope+":",JSON.stringify(rights),key)];
 };
 const audit=(action:string,type:string,id:string,after:unknown)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,action,"branches",type,id,JSON.stringify(after));

 // Existing POP location hierarchy: validate stable, positive IDs and active parents.
 const locationIds=async(previous?:{zone_id:number|null;sub_zone_id:number|null;box_id:number|null})=>{
  const parse=(key:string)=>{const raw=String(f.get(key)??"").trim();if(!raw)return null;const id=Number(raw);if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id))throw new Response("Invalid location ID",{status:400});return id;};
  const zone=parse("zone_id"),sub=parse("sub_zone_id"),box=parse("box_id");
  if(previous&&zone===previous.zone_id&&sub===previous.sub_zone_id&&box===previous.box_id)return [zone,sub,box] as const;
  if((sub&&!zone)||(box&&!sub))throw new Response("Select parent locations first",{status:400});
  const valid=await env.DB.prepare(`SELECT 1 WHERE
   (? IS NULL OR EXISTS(SELECT 1 FROM config_options WHERE id=? AND category='zone' AND status='active'))
   AND (? IS NULL OR EXISTS(SELECT 1 FROM config_options WHERE id=? AND category='sub-zone' AND parent_id=? AND status='active'))
   AND (? IS NULL OR EXISTS(SELECT 1 FROM config_options WHERE id=? AND category='box' AND parent_id=? AND status='active'))`).bind(zone,zone,sub,sub,zone,box,box,sub).first();
  if(!valid)throw new Response("Selected POP location hierarchy is not valid",{status:400});
  return [zone,sub,box] as const;
 };
 let files:Awaited<ReturnType<typeof savePopFiles>>|undefined;
 try{
  if(intent==="hardware-permissions"){
   const scope=String(f.get("scope")),match=/^(branch|pop):([1-9]\d*)$/.exec(scope),rights=[...new Set(f.getAll("rights").map(String))];
   if(!headOffice||!match||!rights.every(r=>Object.hasOwn(hardwareRights,r))||!await env.DB.prepare(match[1]==="pop"?"SELECT id FROM pops WHERE id=?":"SELECT id FROM branches WHERE id=?").bind(Number(match[2])).first())return Response.json({error:"Invalid hardware permission scope."},{status:403});
   await env.DB.batch([env.DB.prepare("INSERT INTO scope_hardware_permissions(scope,grants_json) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET grants_json=excluded.grants_json").bind(scope,JSON.stringify(rights)),audit("hardware.permissions","scope",scope,{rights})]);
  }else if(intent==="branch"){
   const code=s("branch_code",30).toUpperCase(),name=s("name",120),address=s("address",300),contact=s("contact_person",120),phone=s("phone",30),status=s("status",20);
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive"].includes(status))return Response.json({error:"Enter a valid unique branch code, name and status."},{status:400});
   // Branch creation and its audit record must commit atomically.
   await env.DB.batch([
    env.DB.prepare("INSERT INTO branches(branch_code,name,address,contact_person,phone,status,created_by) VALUES(?,?,?,?,?,?,?)").bind(code,name,address||null,contact||null,phone||null,status,actor.staffId),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'branch.create','branches','branch',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({branch_code:code,name,status,rights})),...matrix("branch",code,true)
   ]);
  }else if(intent==="pop-create"){
   const mode=readPopMode(f.get("pop_mode"));if(!mode)return Response.json({error:"Invalid POP mode"},{status:400});
   const code=s("pop_code",30).toUpperCase(),name=s("name",120),address=s("address",300),status=s("status",20),branch=ownerBranch;
   if(!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code)||!name||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Enter a valid POP code, name and status."},{status:400});
   if(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active branch."},{status:400});
   const [zone,sub,box]=await locationIds();
   const contact=s("contact_person",120),phone=s("phone",30);
   if(parentPop&&!await parentLinks(env.DB))return Response.json({error:"Setup is pending. Apply the Branch & POPs database update first."},{status:503});
   const writes=await newPopWrites(env,actor,f,{code,name,branch},headOffice),wallet=await newPopWallet(env,code);
   if(f.has("profile"))files=await savePopFiles(env as IdentityEnv,actor,f,headOffice);
   // Both statements run in one D1 transaction; the audit resolves the inserted ID
   // from the same SQLite connection using last_insert_rowid().
   await env.DB.batch([
    env.DB.prepare("INSERT INTO pops(pop_code,name,address,status,branch_id,pop_mode,contact_person,phone,zone_id,sub_zone_id,box_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(code,name,address||null,status,branch,mode,contact||null,phone||null,zone,sub,box),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pop.create','branches','pop',CAST(last_insert_rowid() AS TEXT),?)").bind(actor.staffId,JSON.stringify({pop_code:code,name,status,branch_id:branch,pop_mode:mode,parent_pop_id:parentPop?.id??null,rights})),...matrix("pop",code,true),
    ...(parentPop?[env.DB.prepare("INSERT INTO pop_parents(pop_id,parent_pop_id,assigned_by) SELECT id,?,? FROM pops WHERE pop_code=?").bind(parentPop.id,actor.staffId,code)]:[]),
    ...files?await profileWrites(env.DB,actor,f,code,headOffice,files.saved):[],...writes,...wallet
   ]);
   return Response.redirect(new URL("/branches?tab=pops",request.url),303);
  }else if(intent==="pop-update-details"){
   // Preserve owner, immutable code, wallet and router configuration. Only explicit matrix changes update permissions.
   if(!headOffice)return Response.json({error:"Head-office administrator required."},{status:403});
   const raw=String(f.get("pop_id")??""),id=Number(raw),name=s("name",120);
   if(!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(id)||!name)return Response.json({error:"Select a valid POP and name."},{status:400});
   const revisions=f.getAll("original_revision");
   const conflict=()=>Response.json({error:"POP changed. Refresh and review."},{status:409});
   if(revisions.length!==1||typeof revisions[0]!=="string"||!/^[a-f0-9]{64}$/.test(revisions[0]))return conflict();
   const previous=await env.DB.prepare(`SELECT id,pop_code,branch_id,pop_mode,status,updated_at,
    name,address,contact_person,phone,zone_id,sub_zone_id,box_id FROM pops WHERE id=?`).bind(id).first<{
     id:number;pop_code:string;branch_id:number|null;pop_mode:string|null;status:string;updated_at:string;
     name:string;address:string|null;contact_person:string|null;phone:string|null;
     zone_id:number|null;sub_zone_id:number|null;box_id:number|null
    }>();
   if(!previous)return Response.json({error:"POP not found."},{status:404});
   if(revisions[0]!==await popEditRevision(previous))return conflict();
   const [zone,sub,box]=await locationIds(previous);
   const login=f.get("create_login")==="on";
   if(login&&await popLogin(env.DB,id))return Response.json({error:"This POP already has a login."},{status:409});
   const loginRows=login?await loginWrites(env.DB,actor,f,{code:previous.pop_code,name,branch:previous.branch_id}):[];
   if(f.has("profile"))files=await savePopFiles(env as IdentityEnv,actor,f,headOffice);
   // The row may change during validation. Compare every revision field in the
   // UPDATE itself. Advance the timestamp even on two identical saves in one tick.
   const outcome=await env.DB.batch([
    env.DB.prepare(`UPDATE pops SET name=?,address=?,contact_person=?,phone=?,zone_id=?,sub_zone_id=?,box_id=?,
     updated_at=CASE WHEN updated_at>=strftime('%Y-%m-%d %H:%M:%f','now')
      THEN strftime('%Y-%m-%d %H:%M:%f',updated_at,'+0.001 seconds')
      ELSE strftime('%Y-%m-%d %H:%M:%f','now') END
     WHERE id=? AND zone_id IS ? AND sub_zone_id IS ? AND box_id IS ?
      AND name IS ? AND address IS ? AND contact_person IS ? AND phone IS ?
      AND pop_code IS ? AND branch_id IS ? AND pop_mode IS ? AND status IS ? AND updated_at IS ?`)
     .bind(name,s("address",300)||null,s("contact_person",120)||null,s("phone",30)||null,zone,sub,box,
      id,previous.zone_id,previous.sub_zone_id,previous.box_id,
      previous.name,previous.address,previous.contact_person,previous.phone,
      previous.pop_code,previous.branch_id,previous.pop_mode,previous.status,previous.updated_at),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.details.update','branches','pop',?,? WHERE changes()=1").bind(actor.staffId,String(id),JSON.stringify({name,zone_id:zone,sub_zone_id:sub,box_id:box,rights:f.has("hardware_matrix")?rights:undefined})),
    ...matrix("pop",id,false),...files?await profileWrites(env.DB,actor,f,previous.pop_code,headOffice,files.saved):[]
   ]);
   if(outcome[0]?.meta?.changes!==1){await files?.discard();return conflict();}
   files=undefined;
   if(loginRows.length)await env.DB.batch(loginRows);
   return Response.redirect(new URL("/branches?tab=pops",request.url),303);
  }else if(intent==="pop-status"){
   const id=n("pop_id"),status=s("status",20);
   if(!headOffice||!id||!["active","inactive"].includes(status))return Response.json({error:"Invalid POP status"},{status:400});
   const [changed]=await env.DB.batch([env.DB.prepare("UPDATE pops SET status=?,updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?").bind(status,id),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.status','branches','pop',?,? WHERE changes()=1").bind(actor.staffId,String(id),JSON.stringify({status}))]);
   if(!changed.meta.changes)return Response.json({error:"POP not found."},{status:404});
   return Response.redirect(new URL("/branches?tab=pops",request.url),303);
  }else if(intent==="pop-delete"){
   if(!headOffice||!Number.isSafeInteger(n("pop_id"))||n("pop_id")<1)return Response.json({error:"Select a POP."},{status:400});
   await archivePop(env.DB,actor.staffId,n("pop_id"));
   return Response.redirect(new URL("/branches?tab=pops",request.url),303);
  }else if(intent==="pop-clients"){
   // An own branch covers only clients directly under it. Every POP has its own switch.
   const kind=f.has("branch_id")?"branch":"pop",id=n(kind+"_id"),state=s("state",3);
   if(!headOffice||!maySwitchClients(actor))return Response.json({error:"Permission required"},{status:403});
   if(!["on","off"].includes(state)||!await env.DB.prepare(kind==="branch"?"SELECT 1 FROM branches WHERE id=?":"SELECT 1 FROM pops WHERE id=?").bind(id).first())return Response.json({error:kind==="branch"?"Select a branch.":"Select a POP."},{status:400});
   if(!await clientSwitches(env.DB))return Response.json({error:"Setup is pending. Apply the Branch & POPs database update first."},{status:503});
   return Response.json({turnOn:state==="on",clients:await startClientSwitch(env.DB,actor.staffId,kind+":"+id,state==="on")});
  }else if(intent==="pop-parent"){
   const id=n("pop_id");
   if(!headOffice||!id||!f.has("parent")||(parentText&&!parentPop))return Response.json({error:"Select a valid parent POP."},{status:400});
   if(parentPop?.id===id)return Response.json({error:"A POP cannot be its own parent."},{status:400});
   await env.DB.batch([parentPop?env.DB.prepare("INSERT INTO pop_parents(pop_id,parent_pop_id,assigned_by) VALUES(?,?,?) ON CONFLICT(pop_id) DO UPDATE SET parent_pop_id=excluded.parent_pop_id,assigned_by=excluded.assigned_by").bind(id,parentPop.id,actor.staffId):
     env.DB.prepare("DELETE FROM pop_parents WHERE pop_id=?").bind(id),audit("pop.parent","pop",String(id),{parent_pop_id:parentPop?.id??null})]);
   return Response.redirect(new URL("/branches?tab=pops",request.url),303);
  }else if(intent==="branch-status"){
   const id=n("branch_id"),status=s("status",20);
   if(!id||!["active","inactive"].includes(status))return Response.json({error:"Invalid branch status."},{status:400});
   // Validate the target before batching; the UPDATE and audit must commit together.
   if(!await env.DB.prepare("SELECT id FROM branches WHERE id=?").bind(id).first())
    return Response.json({error:"Branch not found."},{status:404});
   const results=await env.DB.batch([
    env.DB.prepare("UPDATE branches SET status=?,updated_at=datetime('now') WHERE id=?").bind(status,id),
    audit("branch.status.update","branch",String(id),{status,rights:f.has("hardware_matrix")?rights:undefined}),...matrix("branch",id,false)
   ]);
   if(!results[0]?.meta?.changes)return Response.json({error:"Branch status was not changed."},{status:409});
  }else if(intent==="pop-assign"){
   const pop=n("pop_id"),branch=n("branch_id")||null,mode=readPopMode(f.get("pop_mode"));
   if(!pop||!mode||(branch&&!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first()))return Response.json({error:"Select an active owner and POP mode."},{status:400});
   const p=await env.DB.prepare("SELECT id,pop_code,branch_id FROM pops WHERE id=?").bind(pop).first<any>();
   if(!p)return Response.json({error:"POP not found."},{status:404});
   const result=await env.DB.batch([env.DB.prepare(`UPDATE pops SET branch_id=?,pop_mode=COALESCE(?,pop_mode),updated_at=datetime('now')
     WHERE id=? AND branch_id IS ? AND (branch_id IS ? OR NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE pop_id=pops.id))`)
     .bind(branch,f.has("pop_mode")?mode:null,pop,p.branch_id,branch),env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.branch.assign','branches','pop',?,? WHERE changes()=1")
       .bind(actor.staffId,String(pop),JSON.stringify({branch_id:branch,previous_branch_id:p.branch_id,pop_mode:f.get("pop_mode"),rights:f.has("hardware_matrix")?rights:undefined})),...matrix("pop",pop,false)]);
   if(!result[0].meta.changes)return Response.json({error:"Assignment changed or staff still have access through the previous branch."},{status:409});
  }else if(intent==="staff-scope"){
   const staff=n("staff_id"),branch=n("branch_id"),pop=n("pop_id")||null;
   if(!branch&&pop){
    if(!await env.DB.prepare("SELECT 1 FROM staff WHERE id=? AND is_active=1 AND role NOT IN ('admin','super_admin')").bind(staff).first())return Response.json({error:"Choose an active delegated staff account."},{status:400});
    await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO staff_direct_pop_scopes(staff_id,pop_id,assigned_by) VALUES(?,?,?)").bind(staff,pop,actor.staffId),audit("staff.direct-pop.assign","pop",String(pop),{staff})]);
    return Response.redirect(new URL("/branches",request.url),303);
   }
   if(!staff||!branch||!await env.DB.prepare("SELECT id FROM staff WHERE id=? AND is_active=1").bind(staff).first()||!await env.DB.prepare("SELECT id FROM branches WHERE id=? AND status='active'").bind(branch).first())return Response.json({error:"Select an active staff member and branch."},{status:400});
   if(pop&&!await env.DB.prepare("SELECT id FROM pops WHERE id=? AND branch_id=?").bind(pop,branch).first())return Response.json({error:"Selected POP does not belong to this branch."},{status:400});
   const result=await env.DB.prepare("INSERT OR IGNORE INTO staff_branch_scopes(staff_id,branch_id,pop_id,assigned_by) VALUES(?,?,?,?)").bind(staff,branch,pop,actor.staffId).run();
   if(result.meta?.changes)await audit("staff.branch.scope.assign","staff_scope",String(result.meta?.last_row_id||""),{staff_id:staff,branch_id:branch,pop_id:pop}).run();
  }else if(intent==="scope-remove"){
   const id=n("scope_id");if(!id)return Response.json({error:"Invalid scope."},{status:400});
   const scope=await env.DB.prepare("SELECT staff_id,branch_id,pop_id FROM enterprise_staff_scopes WHERE id=?").bind(id).first<any>();
   if(!scope)return Response.json({error:"Scope not found."},{status:404});
   await env.DB.batch([revokeRemovedScope(env.DB,actor.staffId,id),env.DB.prepare(id<0?"DELETE FROM staff_direct_pop_scopes WHERE id=?":"DELETE FROM staff_branch_scopes WHERE id=?").bind(Math.abs(id)),audit("staff.branch.scope.remove","staff_scope",String(id),scope)]);
  }else return Response.json({error:"Unknown action."},{status:400});
  return Response.redirect(new URL("/branches",request.url),303);
 }catch(e){
  await files?.discard();
  if(/parent POP must be active|POP parent loop|clear the POP parent link/.test(String(e)))return Response.json({error:/loop/.test(String(e))?"This would make a loop. Choose another parent POP.":/clear/.test(String(e))?"This POP is linked to a parent or Sub-POP. Set its parent to Head Office first.":"The parent POP must be active and in the same branch."},{status:409});
  if(e instanceof Response)return Response.json({error:await e.text()},{status:e.status});return Response.json({error:"Could not save. Check unique codes, assigned POP ownership and database migration status."},{status:409});}
}
export default function BranchesPage() {
  return <BranchWorkspace {...useLoaderData<typeof loader>()} />;
}
