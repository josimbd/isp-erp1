import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { SettingsWorkspaceNav } from "../components/SettingsWorkspaceNav";
import { useEffect, useState } from "react";
import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) throw new Response("Administrator permission required",{status:403});
  const [roles,staff,permissions]=await Promise.all([
    env.DB.prepare("SELECT id,role_key,role_name,description,is_active,is_system FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name").all(),
    env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,GROUP_CONCAT(r.role_key) AS assigned_roles FROM staff s LEFT JOIN staff_role_assignments a ON a.staff_id=s.id LEFT JOIN roles r ON r.id=a.role_id GROUP BY s.id ORDER BY s.name").all(),
    env.DB.prepare("SELECT p.permission_key,p.module,p.action,p.description,r.role_key,COALESCE(rp.allowed,0) AS allowed FROM permissions p CROSS JOIN roles r LEFT JOIN role_permissions rp ON rp.permission_id=p.id AND rp.role_id=r.id WHERE r.role_key NOT IN ('admin','super_admin') ORDER BY r.role_name,p.module,p.action").all()
  ]);
  const access=await moduleAccess(env);
  return {branches:access.has("branches"),roles:roles.results,staff:staff.results,permissions:permissions.results.filter(p=>access.permissionAllowed(String(p.module),String(p.permission_key))),tabs:await settingsTabAccess(env,session)};
}

type AccessLevel="none"|"read"|"write"|"full";
function permissionForLevel(action:string,level:AccessLevel) {
  if(level==="none") return false;
  if(level==="full") return true;
  const name=action.toLowerCase();
  if(/export|download|delete/.test(name))return false;
  const read=/(view|read|list|search|history|report|dashboard|status)/.test(name);
  if(level==="read") return read;
  return read || /(create|add|update|edit|upload|record|collect|receive|issue|reply|respond|resolve|close)/.test(name);
}

export default function StaffPermissionsPage() {
    const { t } = useUiLanguage();
const {roles,staff,permissions,tabs,branches}=useLoaderData<typeof loader>();
  const [staffId,setStaffId]=useState("");
  const [staffRole,setStaffRole]=useState("billing_staff");
  const [roleKey,setRoleKey]=useState("billing_staff");
  const [activeTab,setActiveTab]=useState<"users"|"groups"|"matrix"|"portal">("users");
  const [roleKeyDraft,setRoleKeyDraft]=useState("");const [roleNameDraft,setRoleNameDraft]=useState("");const [roleDescriptionDraft,setRoleDescriptionDraft]=useState("");const [drawerModule,setDrawerModule]=useState("");
  const [saving,setSaving]=useState("");
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [overrides,setOverrides]=useState<Record<string,boolean>>({});
  const [levels,setLevels]=useState<Record<string,AccessLevel|"custom">>({});
  const selected=(permissions as any[]).filter(p=>p.role_key===roleKey);
  async function post(url:string,payload:Record<string,unknown>) {
    setSaving(url);setNotice("");setError("");
    try {
      const response=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const result=await response.json() as {success?:boolean;error?:string;message?:string};
      if(!response.ok||!result.success) throw new Error(result.error||"Could not save changes");
      setNotice(result.message||"Saved successfully");
      if(url==="/api/staff/roles") window.location.reload();
    } catch(e) {setError(e instanceof Error?e.message:"Could not save changes");}
    finally {setSaving("");}
  }
  async function applyLevel(module:string,level:AccessLevel) {
    const items=selected.filter(p=>p.module===module);
    setSaving("level:"+module);setNotice("");setError("");
    try {
      const changes=items.map(p=>({permission_key:p.permission_key,allowed:permissionForLevel(p.action,level)}));
      const response=await fetch("/api/roles/permissions",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({role_key:roleKey,changes})});
      const result=await response.json() as {success?:boolean;error?:string};
      if(!response.ok||!result.success)throw Error(result.error||"Could not save permission");
      setLevels(o=>({...o,[module]:level}));
      setOverrides(o=>{const next={...o};for(const p of items)next[p.permission_key]=permissionForLevel(p.action,level);return next;});
      setNotice(module+" module access set to "+level.toUpperCase()+".");
    } catch(e) {setError(e instanceof Error?e.message:"Could not apply access level");}
    finally {setSaving("");}
  }
  const groups=new Map<string,any[]>();
  for(const p of selected){if(!groups.has(p.module))groups.set(p.module,[]);groups.get(p.module)!.push(p);}
  return <main style={{maxWidth:1150,margin:"0 auto",color:"#1e293b"}}><SettingsWorkspaceNav visible={tabs}/>
    <header style={{marginBottom:20}}><div style={{fontSize:12,color:"#64748b"}}>JupiterBD ERP / Security</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("Staff Roles & Permissions")}</h1><p style={{color:"#64748b",margin:0}}>Control staff access by role and module with Read, Write and Full access levels.</p></header>
    {notice&&<p role="status" style={{padding:12,background:"#ecfdf5",color:"#047857",borderRadius:8}}>{notice}</p>}
    {error&&<p role="alert" style={{padding:12,background:"#fef2f2",color:"#b91c1c",borderRadius:8}}>{error}</p>}
    <nav aria-label={t("User management sections")} style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:14}}>
      <button type="button" aria-pressed={activeTab==="users"} onClick={()=>setActiveTab("users")} style={{...tabStyle,background:activeTab==="users"?"#1d4ed8":"#eff6ff",color:activeTab==="users"?"#fff":"#1e40af"}}>{t("Application Users")}</button>
      <button type="button" aria-pressed={activeTab==="groups"} onClick={()=>setActiveTab("groups")} style={{...tabStyle,background:activeTab==="groups"?"#1d4ed8":"#eff6ff",color:activeTab==="groups"?"#fff":"#1e40af"}}>{t("User Roles (Group)")}</button>
      <button type="button" aria-pressed={activeTab==="matrix"} onClick={()=>setActiveTab("matrix")} style={{...tabStyle,background:activeTab==="matrix"?"#1d4ed8":"#eff6ff",color:activeTab==="matrix"?"#fff":"#1e40af"}}>{t("Role Modules (Granular Matrix)")}</button>
      <button type="button" aria-pressed={activeTab==="portal"} onClick={()=>setActiveTab("portal")} style={{...tabStyle,background:activeTab==="portal"?"#1d4ed8":"#eff6ff",color:activeTab==="portal"?"#fff":"#1e40af"}}>{t("Client Portal Menus")}</button>
    </nav>
    {activeTab==="users"&&<div style={{fontSize:12,color:"#475569",marginBottom:10}}>{t("Staff accounts and role assignments · passwords are never displayed")}</div>}
    {activeTab==="users"&&    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:16}}>
      <h2 style={{fontSize:17,marginTop:0}}>{t("Assign staff role")}</h2>
      <p style={{fontSize:12,color:"#64748b"}}>A staff member receives the permissions attached to the selected role. Built-in administrator access is protected.</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:10}}>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Staff member")}<select value={staffId} onChange={e=>setStaffId(e.target.value)} style={control}><option value="">{t("Select staff")}</option>{(staff as any[]).map(s=><option key={s.id} value={s.id}>{s.name} · {s.email} {s.is_active? "":"(inactive)"}</option>)}</select></label>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Role")}<select value={staffRole} onChange={e=>setStaffRole(e.target.value)} style={control}>{(roles as any[]).filter(r=>Number(r.is_active)!==0).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
        <button disabled={!staffId||!!saving} onClick={()=>post("/api/staff/roles",{staff_id:Number(staffId),role_key:staffRole})} style={primary}>{saving==="/api/staff/roles"?"Saving…":"Assign Role"}</button>
      </div>
      <div style={{overflowX:"auto",marginTop:15}}><table style={table}><thead><tr><th style={th}>{t("Staff")}</th><th style={th}>{t("Current Role")}</th><th style={th}>{t("Status")}</th></tr></thead><tbody>{(staff as any[]).map(s=><tr key={s.id}><td style={td}>{s.name}<div style={{fontSize:11,color:"#64748b"}}>{s.email}</div></td><td style={td}>{s.role==="admin"?"Admin":s.role==="super_admin"?"Super Admin":s.assigned_roles||"Not assigned"}</td><td style={td}>{s.is_active?"Active":"Inactive"}</td></tr>)}</tbody></table></div>
    </section>
    }
    {activeTab==="users"&&<UserAccessCard staffId={Number(staffId)||null}/>}
    {activeTab==="groups"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:18,marginTop:0}}>{t("User Roles (Group)")}</h2>
      <p style={{fontSize:12,color:"#64748b"}}>Custom roles are stored in this installation. Built-in roles remain protected. Deactivating a custom role removes its grants from active sessions on the next permission refresh.</p>
      <form onSubmit={e=>{e.preventDefault();void post("/api/staff/roles",{operation:"create_role",role_key:roleKeyDraft,role_name:roleNameDraft,description:roleDescriptionDraft});}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,marginBottom:16}}>
       <label style={{display:"grid",gap:5,fontSize:12}}>Role key<input required minLength={3} maxLength={40} value={roleKeyDraft} onChange={e=>setRoleKeyDraft(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g,""))} style={control}/></label>
       <label style={{display:"grid",gap:5,fontSize:12}}>Role name<input required maxLength={80} value={roleNameDraft} onChange={e=>setRoleNameDraft(e.target.value)} style={control}/></label>
       <label style={{display:"grid",gap:5,fontSize:12}}>Description<input maxLength={500} value={roleDescriptionDraft} onChange={e=>setRoleDescriptionDraft(e.target.value)} style={control}/></label>
       <button disabled={!!saving} style={primary}>Create custom role</button>
      </form>
      <div style={{display:"grid",gap:8}}>{(roles as any[]).map(r=><article key={r.id} style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",padding:12,border:"1px solid #e2e8f0",borderRadius:9,flexWrap:"wrap"}}><div><b>{r.role_name}</b><small style={{display:"block",color:"#64748b"}}>{r.role_key} · {r.is_system?"Built-in":"Custom"} · {r.is_active?"Active":"Inactive"}</small><span>{r.description}</span></div>{!r.is_system&&<div style={{display:"flex",gap:6}}><button style={smallButton} disabled={!!saving} onClick={()=>{const name=window.prompt("Role name",r.role_name);if(name===null)return;const description=window.prompt("Description",r.description||"");if(description===null)return;void post("/api/staff/roles",{operation:"update_role",id:r.id,role_name:name,description});}}>Edit</button><button style={smallButton} disabled={!!saving} onClick={()=>post("/api/staff/roles",{operation:"set_role_status",id:r.id,is_active:!r.is_active})}>{r.is_active?"Deactivate":"Activate"}</button></div>}</article>)}</div>
    </section>}
    {activeTab==="portal"&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:18,marginTop:0}}>{t("Client Portal Menus")}</h2>
      <p style={{color:"#64748b"}}>Client portal menu visibility is not backed by a tenant-scoped preference API in this branch. Existing client portal access controls remain available here.</p>
      <a href="/modules/client-portal-manage" style={{...primary,display:"inline-block",textDecoration:"none"}}>{t("Open Client Portal Access")}</a>
    </section>}
    {activeTab==="matrix"&&    <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
      <h2 style={{fontSize:17,marginTop:0}}>{t("Role permission matrix")}</h2>
      <a href="/team-access">{t("Data access and delegation")}</a> · {branches&&<a href="/branches">{t("Assign Branch / POP scope")}</a>}
      <label style={{display:"grid",gap:6,maxWidth:320,fontSize:12}}>{t("Choose role")}<select disabled={!!saving} value={roleKey} onChange={e=>{setRoleKey(e.target.value);setOverrides({});setLevels({});}} style={control}>{(roles as any[]).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
      <div style={{display:"flex",flexWrap:"wrap",gap:12,margin:"14px 0",fontSize:12,color:"#475569"}}><span><b>Read:</b> View records only</span><span><b>Write:</b> Read + Create + Update</span><span><b>Full:</b> All module actions, including delete/approval</span></div>
      <p style={{fontSize:12,color:"#64748b"}}>Select a level to save it immediately. Export is separate from Read and Write. You can still customize individual permissions below. Full access should be limited to trusted roles.</p>
      {[...groups.entries()].map(([module,items])=><div key={module} style={{marginTop:16,border:"1px solid #e2e8f0",borderRadius:9,padding:"12px 14px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <h3 style={{fontSize:14,textTransform:"capitalize",margin:0}}>{module}</h3>
          <div style={{display:"flex",gap:7,alignItems:"center",flexWrap:"wrap"}}>
            <div role="group" aria-label={module+" access level"} style={{display:"flex",border:"1px solid #bfdbfe",borderRadius:8,overflow:"hidden"}}>
              {(["none","read","write","full"] as AccessLevel[]).map(level=><button key={level} type="button" aria-pressed={levels[module]===level} disabled={!!saving} onClick={()=>void applyLevel(module,level)} style={{border:0,padding:"7px 9px",fontSize:11,fontWeight:700,background:levels[module]===level?"#1d4ed8":"#eff6ff",color:levels[module]===level?"#fff":"#1e40af"}}>{level==="none"?"Hide":level==="read"?"Show / Read":level==="write"?"Write":"Full"}</button>)}
            </div>
          </div>
        </div>
        <button type="button" style={smallButton} onClick={()=>setDrawerModule(module)}>Open sub-actions ({items.length})</button>
      </div>)}
    </section>}

    {drawerModule&&<><button aria-label="Close permission drawer" onClick={()=>setDrawerModule("")} style={{position:"fixed",inset:0,zIndex:20,border:0,background:"#0f172a66"}}/>
      <aside role="dialog" aria-modal="true" aria-label={drawerModule+" permission actions"} style={{position:"fixed",zIndex:21,top:0,right:0,bottom:0,width:"min(480px,92vw)",overflowY:"auto",padding:20,background:"#fff",boxShadow:"-12px 0 40px #0f172a33"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><h2 style={{textTransform:"capitalize"}}>{drawerModule} actions</h2><button style={smallButton} onClick={()=>setDrawerModule("")}>Close</button></div>
        {selected.filter(p=>p.module===drawerModule).map(p=>{const checked=overrides[p.permission_key]??(Number(p.allowed)===1);return <div key={p.permission_key} style={{display:"flex",justifyContent:"space-between",gap:12,padding:"10px 0",borderBottom:"1px solid #e2e8f0"}}><div><b>{p.action.replaceAll("_"," ")}</b><small style={{display:"block",color:"#64748b"}}>{p.description||p.permission_key}</small></div><label style={{display:"flex",alignItems:"center",gap:6}}><input type="checkbox" checked={checked} onChange={e=>{const value=e.target.checked;setLevels(o=>({...o,[p.module]:"custom"}));setOverrides(o=>({...o,[p.permission_key]:value}));}}/>Allow</label><button style={smallButton} disabled={!!saving} onClick={()=>post("/api/roles/permissions",{role_key:roleKey,permission_key:p.permission_key,allowed:checked})}>Save</button></div>})}
      </aside></>}
    <p style={{fontSize:11,color:"#64748b",marginTop:14}}>Security note: permission changes are recorded in the audit log. Staff should sign in again to refresh their session permissions.</p>
  </main>;
}
function UserAccessCard({staffId}:{staffId:number|null}){
 const [account,setAccount]=useState<any>(null),[permissions,setPermissions]=useState<any[]>([]),[activity,setActivity]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[oneTime,setOneTime]=useState("");
 const load=async()=>{if(!staffId)return;setError("");try{const [a,p,l]=await Promise.all([fetch("/api/hrm/staff-account?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-permissions?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-activity?staff_id="+staffId,{cache:"no-store"})]);const [aj,pj,lj]=await Promise.all([a.json() as Promise<any>,p.json() as Promise<any>,l.json() as Promise<any>]);if(!a.ok||!aj.success)throw Error(aj.error||"Account unavailable");setAccount({...aj.staff,canManage:aj.canManage});setPermissions(pj.permissions||[]);setActivity(lj.success?lj:null)}catch(e){setError(e instanceof Error?e.message:"Unable to load staff details")}};
 useEffect(()=>{void load()},[staffId]);
 if(!staffId)return <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>Select an employee to open the four-step account control and audit timeline.</section>;
 const act=async(payload:Record<string,unknown>)=>{setBusy(true);setError("");try{const r=await fetch("/api/hrm/staff-account",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:staffId,...payload})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Account action failed");setOneTime(j.one_time_password||"");await load()}catch(e){setError(e instanceof Error?e.message:"Action failed")}finally{setBusy(false)}};
 const modules=[...new Set(permissions.map(p=>p.module))];
 return <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:16}}>
  <h2 style={{fontSize:17,marginTop:0}}>User control · {account?.name||"Loading…"}</h2>
  {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
   <article style={{border:"1px solid #e2e8f0",borderRadius:9,padding:12}}><b>1. Basic Info & Password</b><p>{account?.name} · {account?.email}</p><p>Login {account?.login_enabled?"enabled":"disabled"} · password {account?.has_password?"set":"not set"}</p><button disabled={busy||!account?.canManage} style={smallButton} onClick={()=>act({operation:"reset_password"})}>Issue one-time password</button>{oneTime&&<code style={{display:"block",overflowWrap:"anywhere",marginTop:8}}>{oneTime}</code>}</article>
   <article style={{border:"1px solid #e2e8f0",borderRadius:9,padding:12}}><b>2. HR Employee Link</b><p>HR employee association is managed by the HR staff record.</p><a href="/modules/hrm-staff">Open HR Staff</a></article>
   <article style={{border:"1px solid #e2e8f0",borderRadius:9,padding:12}}><b>3. Role Assign</b><p>Use the staff role assignment control above. Protected administrator roles cannot be assigned.</p></article>
   <article style={{border:"1px solid #e2e8f0",borderRadius:9,padding:12}}><b>4. Individual Module Override</b><p>Set an explicit choice per action. Inherit follows group roles.</p>{modules.map(module=><details key={module} style={{padding:"6px 0"}}><summary>{module}</summary>{permissions.filter(p=>p.module===module).map(p=><label key={p.permission_key} style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",padding:"4px 0",fontSize:11}}><span>{p.action}</span><select style={{...control,width:100,padding:5}} disabled={busy||!account?.canManage} value={p.override_allowed==null?"inherit":Number(p.override_allowed)===1?"allow":"deny"} onChange={e=>void act({permission_key:p.permission_key,mode:e.target.value})}><option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label>)}</details>)}</article>
  </div>
  <h3 style={{marginBottom:6}}>User Login/Logout Audit Timeline</h3><p style={{fontSize:12,color:"#64748b"}}>Recorded IP and approximate GPS are shown where available. ISP, reverse geocoded location and session duration are not recorded by the existing activity API.</p>
  <div style={{maxHeight:280,overflow:"auto",borderTop:"1px solid #e2e8f0"}}>{(activity?.login_events||[]).map((x:any)=><div key={"login"+x.id} style={{padding:8,borderBottom:"1px solid #f1f5f9",fontSize:12}}><b>{x.event_type}</b> · {x.created_at} UTC · IP {x.ip_address||"—"} · GPS {x.latitude==null?"—":x.latitude+", "+x.longitude} · ISP not recorded</div>)}{!(activity?.login_events||[]).length&&<p style={{fontSize:12,color:"#64748b"}}>No login/logout events available.</p>}</div>
 </section>;
}
const control:React.CSSProperties={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff"};
const primary:React.CSSProperties={alignSelf:"end",padding:"11px 16px",background:"#941b81",color:"#fff",border:0,borderRadius:8,fontWeight:700,cursor:"pointer"};
const smallButton:React.CSSProperties={padding:"7px 11px",border:"1px solid #cbd5e1",background:"#f8fafc",borderRadius:6,cursor:"pointer"};
const table:React.CSSProperties={width:"100%",borderCollapse:"collapse",fontSize:12};
const th:React.CSSProperties={textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #f1f5f9"};

const tabStyle={border:"1px solid #bfdbfe",borderRadius:9,padding:"10px 14px",fontSize:13,fontWeight:700,cursor:"pointer"} as const;
