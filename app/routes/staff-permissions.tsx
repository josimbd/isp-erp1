import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { lazy, Suspense, useEffect, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import {PortalSectionSwitches} from "../components/PortalSectionSwitches";
import AppUserLauncher from "../components/AppUserLauncher";
const RoleAccessPanel=lazy(()=>import("../components/RoleAccessPanel").then(m=>({default:m.RoleAccessPanel})));
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, type AuthEnv } from "../lib/auth.server";

export async function loader({context,request}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv;
  const session=await getStaffSession(env,request);
  if(!session || !await tenantSettingsAdmin(env,session)) throw new Response("Administrator permission required",{status:403});
  const [roles,staff]=await Promise.all([
    env.DB.prepare("SELECT id,role_key,role_name,description,is_active,is_system FROM roles WHERE role_key NOT IN ('admin','super_admin') ORDER BY role_name").all(),
    env.DB.prepare("SELECT s.id,s.name,s.email,s.role,s.is_active,ac.login_id,COALESCE(ac.login_enabled,1) AS login_enabled,CASE WHEN sa.staff_id IS NULL THEN 0 ELSE 1 END AS has_password,GROUP_CONCAT(r.role_key) AS assigned_roles FROM staff s LEFT JOIN hrm_staff_account_controls ac ON ac.staff_id=s.id LEFT JOIN staff_auth sa ON sa.staff_id=s.id LEFT JOIN staff_role_assignments a ON a.staff_id=s.id LEFT JOIN roles r ON r.id=a.role_id AND r.is_active=1 GROUP BY s.id ORDER BY s.name").all()
  ]);
  const access=await moduleAccess(env);
  return {branches:access.has("branches"),canOnboard:access.pathAllowed("/modules/hrm-staff")&&(session.permissions.includes("*")||session.permissions.includes("hrm.view")),canPortal:access.pathAllowed("/modules/client-portal-manage"),roles:roles.results,staff:staff.results};
}

export default function StaffPermissionsPage() {
    const { t } = useUiLanguage();
const {roles,staff,branches,canOnboard,canPortal}=useLoaderData<typeof loader>();
  const revalidator=useRevalidator();
  const activeRoles=(roles as any[]).filter(r=>Number(r.is_active)!==0);
  const [search,setSearch]=useState("");
  const [statusFilter,setStatusFilter]=useState("");
  const [roleFilter,setRoleFilter]=useState("");
  const [page,setPage]=useState(1);
  const [pageSize,setPageSize]=useState(25);
  const [staffId,setStaffId]=useState("");
  const [staffRole,setStaffRole]=useState("");
  const [selectedRole,setRoleKey]=useState("");
  const roleKey=activeRoles.some(r=>r.role_key===selectedRole)?selectedRole:(activeRoles[0]?.role_key??"");
  const [activeTab,setActiveTab]=useState<"users"|"groups"|"matrix"|"portal">("users");
  const [roleKeyDraft,setRoleKeyDraft]=useState("");const [roleNameDraft,setRoleNameDraft]=useState("");const [roleDescriptionDraft,setRoleDescriptionDraft]=useState("");
  const [saving,setSaving]=useState("");
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [dirty,setDirty]=useState(false);
  const canNavigate=!dirty&&!saving;
  const switchTab=(tab:typeof activeTab)=>{if(canNavigate){setActiveTab(tab);}};
  const isProtected=(s:any)=>["admin","super_admin"].includes(s.role);
  const userStatus=(s:any)=>!s.is_active?"inactive":!s.has_password?"notassigned":!s.login_enabled?"inactive":"active";
  const visibleStaff=(staff as any[]).filter(s=>(!statusFilter||userStatus(s)===statusFilter)&&(!roleFilter||String(s.assigned_roles??"").split(",").includes(roleFilter))&&`${s.name} ${s.email} ${s.login_id??""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(visibleStaff.length/pageSize));
  const currentPage=Math.min(page,pages);
  async function post(url:string,payload:Record<string,unknown>) {
    setSaving(url);setNotice("");setError("");
    try {
      const response=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const result=await response.json() as {success?:boolean;error?:string;message?:string};
      if(!response.ok||!result.success) throw new Error(result.error||"Could not save changes");
      setNotice(result.message||"Saved successfully");
      if(url==="/api/staff/roles") revalidator.revalidate();
    } catch(e) {setError(e instanceof Error?e.message:"Could not save changes");}
    finally {setSaving("");}
  }
  return <main style={{maxWidth:1260,margin:"0 auto",color:"var(--color-text-main)"}}>
    <header style={{marginBottom:20}}><div style={{fontSize:12,color:"var(--color-text-main)"}}>JupiterBD ERP / Security</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("App Users & Access")}</h1><p style={{color:"var(--color-text-main)",margin:0}}>Control staff access by role and module with Read, Write and Full access levels.</p></header>
    {notice&&<p role="status" style={{padding:12,background:"#ecfdf5",color:"#047857",borderRadius:8}}>{notice}</p>}
    {error&&<p role="alert" style={{padding:12,background:"#fef2f2",color:"#b91c1c",borderRadius:8}}>{error}</p>}
    <nav aria-label={t("User management sections")} style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:14}}>
      <button type="button" aria-pressed={activeTab==="users"} disabled={!canNavigate} onClick={()=>switchTab("users")} style={{...tabStyle,background:activeTab==="users"?"var(--color-primary)":"var(--bg-surface)",color:activeTab==="users"?"var(--color-on-primary, white)":"var(--color-text-main)"}}>{t("Application Users")}</button>
      <button type="button" aria-pressed={activeTab==="groups"} disabled={!canNavigate} onClick={()=>switchTab("groups")} style={{...tabStyle,background:activeTab==="groups"?"var(--color-primary)":"var(--bg-surface)",color:activeTab==="groups"?"var(--color-on-primary, white)":"var(--color-text-main)"}}>{t("User Roles (Group)")}</button>
      <button type="button" aria-pressed={activeTab==="matrix"} disabled={!canNavigate} onClick={()=>switchTab("matrix")} style={{...tabStyle,background:activeTab==="matrix"?"var(--color-primary)":"var(--bg-surface)",color:activeTab==="matrix"?"var(--color-on-primary, white)":"var(--color-text-main)"}}>{t("Role Modules (Granular Matrix)")}</button>
      {canPortal&&<button type="button" aria-pressed={activeTab==="portal"} disabled={!canNavigate} onClick={()=>switchTab("portal")} style={{...tabStyle,background:activeTab==="portal"?"var(--color-primary)":"var(--bg-surface)",color:activeTab==="portal"?"var(--color-on-primary, white)":"var(--color-text-main)"}}>{t("Client Portal Menus")}</button>}
    </nav>
    {activeTab==="users"&&<div style={{fontSize:12,color:"var(--color-text-main)",marginBottom:10}}>{t("Staff accounts and role assignments · passwords are never displayed")}</div>}
    {activeTab==="users"&&    <section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18,marginBottom:16}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8}}>
      <h2 style={{fontSize:17,margin:0}}>{t("Application Users")}</h2>
      <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
        {canOnboard&&<AppUserLauncher onSaved={()=>revalidator.revalidate()}/>}
        <button type="button" style={smallButton} onClick={()=>switchTab("groups")}>{t("New Role")}</button>
        <button type="button" style={primary} onClick={()=>switchTab("matrix")}>{t("Set Role Permissions")}</button>
      </div>
    </div>
      <p style={{fontSize:12,color:"var(--color-text-main)"}}>A staff member receives the permissions attached to the selected role. Built-in administrator access is protected.</p>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:10}}>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Staff member")}<select value={staffId} onChange={e=>setStaffId(e.target.value)} style={control}><option value="">{t("Select staff")}</option>{(staff as any[]).filter(s=>Number(s.is_active)===1&&!isProtected(s)).map(s=><option key={s.id} value={s.id}>{s.name} · {s.email} {s.is_active? "":"(inactive)"}</option>)}</select></label>
        <label style={{display:"grid",gap:6,fontSize:12}}>{t("Role")}<select value={staffRole} onChange={e=>setStaffRole(e.target.value)} style={control}><option value="">{t("Select role")}</option>{activeRoles.map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
        <button disabled={!staffId||!staffRole||!!saving||!(staff as any[]).some(s=>String(s.id)===staffId&&Number(s.is_active)===1&&!isProtected(s))} onClick={()=>post("/api/staff/roles",{staff_id:Number(staffId),role_key:staffRole})} style={primary}>{saving==="/api/staff/roles"?"Saving…":"Assign Role"}</button>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,marginTop:16}}>
        <label>{t("Search users")}<input type="search" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} style={control} placeholder={t("Name, login ID or email")}/></label>
        <label>{t("User status")}<select style={control} value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);setPage(1);}}><option value="">{t("All statuses")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="notassigned">{t("Login not assigned")}</option></select></label>
        <label>{t("User role")}<select style={control} value={roleFilter} onChange={e=>{setRoleFilter(e.target.value);setPage(1);}}><option value="">{t("All roles")}</option>{(roles as any[]).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
        <label>{t("Rows per page")}<select style={control} value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,25,50,100].map(n=><option key={n} value={n}>{n}</option>)}</select></label>
      </div>
      <div style={{overflowX:"auto",marginTop:15}}><table style={table}><thead><tr><th style={th}>{t("Staff")}</th><th style={th}>{t("Login ID")}</th><th style={th}>{t("Role / Group")}</th><th style={th}>{t("Login status")}</th><th style={th}>{t("Action")}</th></tr></thead><tbody>
      {visibleStaff.slice((currentPage-1)*pageSize,currentPage*pageSize).map(s=><tr key={s.id}><td style={td}>{s.name}<div style={{fontSize:12,color:"var(--color-text-main)"}}>{s.email}</div></td><td style={td}>{s.login_id||s.email}</td><td style={td}>{isProtected(s)?s.role==="admin"?"Admin":"Super Admin":String(s.assigned_roles||"").split(",").filter(Boolean).map(key=>(roles as any[]).find(r=>r.role_key===key)?.role_name||key).join(", ")||t("Not assigned")}</td><td style={td}>{t(userStatus(s)==="active"?"Active":userStatus(s)==="inactive"?"Inactive":"Login not assigned")}</td><td style={td}><button type="button" disabled={!!saving} style={smallButton} aria-pressed={staffId===String(s.id)} onClick={()=>{setStaffId(String(s.id));setStaffRole("");}}>{t("Manage access")}</button></td></tr>)}
      {!visibleStaff.length&&<tr><td colSpan={5} style={td}>{t("No matching staff")}</td></tr>}
      </tbody></table></div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap",marginTop:12}}>
        <span>{visibleStaff.length} {t("users")} · {currentPage}/{pages}</span><div style={{display:"flex",gap:8}}><button style={smallButton} disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>{t("Previous")}</button><button style={smallButton} disabled={currentPage>=pages} onClick={()=>setPage(currentPage+1)}>{t("Next")}</button></div>
      </div>
    </section>
    }
    {activeTab==="users"&&<UserAccessCard key={staffId} staffId={Number(staffId)||null} canOnboard={canOnboard} onAccountUpdated={()=>revalidator.revalidate()}/>}
    {activeTab==="groups"&&<section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18}}>
      <h2 style={{fontSize:18,marginTop:0}}>{t("User Roles (Group)")}</h2>
      <p style={{fontSize:12,color:"var(--color-text-main)"}}>Custom roles are stored in this installation. Built-in roles remain protected. Deactivating a custom role removes its grants from active sessions on the next permission refresh.</p>
      <form onSubmit={e=>{e.preventDefault();void post("/api/staff/roles",{operation:"create_role",role_key:roleKeyDraft,role_name:roleNameDraft,description:roleDescriptionDraft});}} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10,marginBottom:16}}>
       <label style={{display:"grid",gap:5,fontSize:12}}>Role key<input required minLength={3} maxLength={40} value={roleKeyDraft} onChange={e=>setRoleKeyDraft(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g,""))} style={control}/></label>
       <label style={{display:"grid",gap:5,fontSize:12}}>Role name<input required maxLength={80} value={roleNameDraft} onChange={e=>setRoleNameDraft(e.target.value)} style={control}/></label>
       <label style={{display:"grid",gap:5,fontSize:12}}>Description<input maxLength={500} value={roleDescriptionDraft} onChange={e=>setRoleDescriptionDraft(e.target.value)} style={control}/></label>
       <button disabled={!!saving} style={primary}>Create custom role</button>
      </form>
      <div style={{display:"grid",gap:8}}>{(roles as any[]).map(r=><article key={r.id} style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center",padding:12,border:surfaceBorder,borderRadius:9,flexWrap:"wrap"}}><div><b>{r.role_name}</b><small style={{display:"block",color:"var(--color-text-main)"}}>{r.role_key} · {r.is_system?"Built-in":"Custom"} · {r.is_active?"Active":"Inactive"}</small><span>{r.description}</span> · <small>{(staff as any[]).filter(s=>String(s.assigned_roles||"").split(",").includes(r.role_key)).length} {t("users")}</small></div>{Number(r.is_active)===1&&<button style={smallButton} disabled={!!saving} onClick={()=>{setRoleKey(r.role_key);switchTab("matrix");}}>{t("Permissions")}</button>}{!r.is_system&&<div style={{display:"flex",gap:6}}><button style={smallButton} disabled={!!saving} onClick={()=>{const name=window.prompt("Role name",r.role_name);if(name===null)return;const description=window.prompt("Description",r.description||"");if(description===null)return;void post("/api/staff/roles",{operation:"update_role",id:r.id,role_name:name,description});}}>Edit</button><button style={smallButton} disabled={!!saving} onClick={()=>post("/api/staff/roles",{operation:"set_role_status",id:r.id,is_active:!r.is_active})}>{r.is_active?"Deactivate":"Activate"}</button></div>}</article>)}</div>
    </section>}
    {activeTab==="portal"&&<section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18}}>
      <h2 style={{fontSize:18,marginTop:0}}>{t("Client Portal Menus")}</h2>
      <PortalSectionSwitches/>
      {canPortal&&<a href="/modules/client-portal-manage" style={{...primary,display:"inline-block",textDecoration:"none"}}>{t("Open Client Portal Access")}</a>}
    </section>}
    {activeTab==="matrix"&&<section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18}}><h2 style={{fontSize:17,marginTop:0}}>{t("Role permission matrix")}</h2><Suspense fallback={<p role="status">{t("Loading…")}</p>}><RoleAccessPanel roleKey={roleKey} onRole={setRoleKey} onNotice={setNotice} onDirty={setDirty}/></Suspense></section>}

    <p style={{fontSize:11,color:"var(--color-text-main)",marginTop:14}}>Security note: permission changes are recorded in the audit log. The server evaluates effective permissions and applicable access limits.</p>
  </main>;
}
function UserAccessCard({staffId,canOnboard,onAccountUpdated}:{staffId:number|null;canOnboard:boolean;onAccountUpdated:()=>void}){
 const [account,setAccount]=useState<any>(null),[permissions,setPermissions]=useState<any[]>([]),[activity,setActivity]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[oneTime,setOneTime]=useState(""),[ownPassword,setOwnPassword]=useState("");
 const load=async()=>{if(!staffId)return;setError("");try{const [a,p,l]=await Promise.all([fetch("/api/hrm/staff-account?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-permissions?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-activity?staff_id="+staffId,{cache:"no-store"})]);const [aj,pj,lj]=await Promise.all([a.json() as Promise<any>,p.json() as Promise<any>,l.json() as Promise<any>]);if(!a.ok||!aj.success)throw Error(aj.error||"Account unavailable");setAccount({...aj.staff,canManage:aj.canManage,canManageAdmin:aj.canManageAdmin,canManagePermissions:pj.canManage});if(!p.ok||!pj.success)throw Error(pj.error||"Permissions unavailable");setPermissions(pj.permissions||[]);setActivity(lj.success?lj:null)}catch(e){setError(e instanceof Error?e.message:"Unable to load staff details")}};
 useEffect(()=>{void load()},[staffId]);
 if(!staffId)return <section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18}}>Select an employee to open the four-step account control and audit timeline.</section>;
 const act=async(payload:Record<string,unknown>)=>{setBusy(true);setError("");try{const url=payload.permission_key?"/api/hrm/staff-permissions":"/api/hrm/staff-account";const r=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:staffId,...payload})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Account action failed");if(payload.operation==="reset_password")setOneTime(j.one_time_password||"");else if(payload.operation==="set_login_enabled")setOneTime("");await load();onAccountUpdated()}catch(e){setError(e instanceof Error?e.message:"Action failed")}finally{setBusy(false)}};
 const modules=[...new Set(permissions.map(p=>p.module))];
 return <section style={{background:"var(--bg-surface)",border:surfaceBorder,borderRadius:12,padding:18,marginBottom:16}}>
  <h2 style={{fontSize:17,marginTop:0}}>User control · {account?.name||"Loading…"}</h2>
  {error&&<p role="alert" style={{color:"#b91c1c"}}>{error}</p>}
  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
   <article style={{border:surfaceBorder,borderRadius:9,padding:12}}><b>1. Basic Info & Password</b><p>{account?.name} · {account?.email}</p><p>Login {account?.login_enabled?"enabled":"disabled"} · password {account?.has_password?"set":"not set"}</p>{(account?.canManage||account?.canManageAdmin)&&Boolean(account.is_active)&&<button disabled={busy} style={smallButton} onClick={()=>act({operation:"set_login_enabled",enabled:!account.login_enabled,current_password:ownPassword})}>{account.login_enabled?"Disable login":"Enable login"}</button>} {(account?.canManage||account?.canManageAdmin)&&<button disabled={busy} style={smallButton} onClick={()=>act({operation:"reset_password",current_password:ownPassword})}>Issue one-time password</button>}{oneTime&&<code style={{display:"block",overflowWrap:"anywhere",marginTop:8}}>{oneTime}</code>}{(account?.canManage||account?.canManageAdmin)&&<AccountDetailsForm key={[account.id,account.login_id,account.email,account.phone].join("|")} account={account} busy={busy} password={ownPassword} onPassword={setOwnPassword} onSave={act}/>}</article>
   <article style={{border:surfaceBorder,borderRadius:9,padding:12}}><b>2. HR Employee Link</b><p>HR employee association is managed by the HR staff record.</p>{canOnboard&&<a href="/modules/hrm-staff">Open HR Staff</a>}</article>
   <article style={{border:surfaceBorder,borderRadius:9,padding:12}}><b>3. Role Assign</b><p>Use the staff role assignment control above. Protected administrator roles cannot be assigned.</p></article>
   {account?.canManagePermissions&&<article style={{border:surfaceBorder,borderRadius:9,padding:12}}><b>4. Individual Module Override</b><p>Set an explicit choice per action. Inherit follows group roles.</p>{modules.map(module=><details key={module} style={{padding:"6px 0"}}><summary>{module}</summary>{permissions.filter(p=>p.module===module).map(p=><label key={p.permission_key} style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",padding:"4px 0",fontSize:11}}><span>{p.action}</span><select style={{...control,width:100,padding:5}} disabled={busy} value={p.override_allowed==null?"inherit":Number(p.override_allowed)===1?"allow":"deny"} onChange={e=>void act({permission_key:p.permission_key,mode:e.target.value})}><option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label>)}</details>)}</article>}
  </div>
  <h3 style={{marginBottom:6}}>User Login/Logout Audit Timeline</h3><p style={{fontSize:12,color:"var(--color-text-main)"}}>Recorded IP and approximate GPS are shown where available. ISP, reverse geocoded location and session duration are not recorded by the existing activity API.</p>
  <div style={{maxHeight:280,overflow:"auto",borderTop:"1px solid #e2e8f0"}}>{(activity?.login_events||[]).map((x:any)=><div key={"login"+x.id} style={{padding:8,borderBottom:"1px solid #f1f5f9",fontSize:12}}><b>{x.event_type}</b> · {x.created_at} UTC · IP {x.ip_address||"—"} · GPS {x.latitude==null?"—":x.latitude+", "+x.longitude} · ISP not recorded</div>)}{!(activity?.login_events||[]).length&&<p style={{fontSize:12,color:"var(--color-text-main)"}}>No login/logout events available.</p>}</div>
 </section>;
}
function AccountDetailsForm({account,busy,password,onPassword,onSave}:{account:any;busy:boolean;password:string;onPassword:(v:string)=>void;onSave:(payload:Record<string,unknown>)=>Promise<void>}){
 const [loginId,setLoginId]=useState(account.login_id||""),[email,setEmail]=useState(account.email||""),[phone,setPhone]=useState(account.phone||"");
 const row={display:"flex",gap:6,alignItems:"end",marginTop:8} as const,label={display:"grid",gap:4,fontSize:11,flex:1,minWidth:0} as const;
 return <div>
  <label style={{...label,marginTop:10}}>Your current password (needed for email, mobile and administrator accounts)<input type="password" autoComplete="current-password" maxLength={256} value={password} onChange={e=>onPassword(e.target.value)} style={control}/></label>
  <div style={row}><label style={label}>Login ID<input value={loginId} maxLength={32} onChange={e=>setLoginId(e.target.value)} style={control}/></label><button type="button" disabled={busy||loginId.trim().length<4} style={smallButton} onClick={()=>onSave({operation:"set_login_id",login_id:loginId,current_password:password})}>Save</button></div>
  <div style={row}><label style={label}>Email<input type="email" value={email} maxLength={254} onChange={e=>setEmail(e.target.value)} style={control}/></label><button type="button" disabled={busy||!email.trim()||!password} style={smallButton} onClick={()=>onSave({operation:"set_email",value:email,current_password:password})}>Save</button></div>
  <div style={row}><label style={label}>Mobile<input type="tel" value={phone} maxLength={20} onChange={e=>setPhone(e.target.value)} style={control}/></label><button type="button" disabled={busy||!phone.trim()||!password} style={smallButton} onClick={()=>onSave({operation:"set_mobile",value:phone,current_password:password})}>Save</button></div>
 </div>;
}
const surfaceBorder="1px solid color-mix(in srgb, var(--color-accent) 22%, transparent)";
const control:React.CSSProperties={color:"var(--color-text-main)",minWidth:0,width:"100%",padding:10,border:surfaceBorder,borderRadius:8,background:"var(--bg-surface)"};
const primary:React.CSSProperties={alignSelf:"end",padding:"11px 16px",background:"var(--color-primary)",color:"var(--color-on-primary, white)",border:0,borderRadius:8,fontWeight:700,cursor:"pointer"};
const smallButton:React.CSSProperties={color:"var(--color-text-main)",padding:"7px 11px",border:surfaceBorder,background:"var(--bg-app)",borderRadius:6,cursor:"pointer"};
const table:React.CSSProperties={width:"100%",borderCollapse:"collapse",fontSize:12};
const th:React.CSSProperties={textAlign:"left",padding:10,background:"var(--bg-app)",borderBottom:"1px solid #e2e8f0"};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #f1f5f9"};

const tabStyle={border:surfaceBorder,borderRadius:9,padding:"10px 14px",fontSize:13,fontWeight:700,cursor:"pointer"} as const;
