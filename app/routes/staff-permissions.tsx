import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {moduleAccess} from "../lib/module-access.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import "../styles/app-users.css";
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
  // Modules each person can actually use: active role grants plus individual Allow, minus individual Deny.
  const catalog=await env.DB.prepare("SELECT id,module,permission_key FROM permissions WHERE module<>'ui_resources'").all<{id:number;module:string;permission_key:string}>();
  const usable=(catalog.results||[]).filter(p=>access.permissionAllowed(p.module,p.permission_key)).map(p=>Number(p.id)).filter(Number.isSafeInteger);
  const grants=usable.length?await env.DB.prepare("SELECT x.staff_id,GROUP_CONCAT(DISTINCT p.module) AS modules FROM (SELECT a.staff_id,rp.permission_id FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id AND r.is_active=1 JOIN role_permissions rp ON rp.role_id=r.id AND rp.allowed=1 UNION SELECT staff_id,permission_id FROM hrm_staff_permission_overrides WHERE allowed=1) x JOIN permissions p ON p.id=x.permission_id WHERE p.id IN ("+usable.join(",")+") AND NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides o WHERE o.staff_id=x.staff_id AND o.permission_id=x.permission_id AND o.allowed=0) GROUP BY x.staff_id").all<{staff_id:number;modules:string}>():{results:[]};
  const modules=Object.fromEntries((grants.results||[]).map(g=>[String(g.staff_id),String(g.modules).split(",").sort()]));
  return {modules,branches:access.has("branches"),canOnboard:access.pathAllowed("/modules/hrm-staff")&&(session.permissions.includes("*")||session.permissions.includes("hrm.view")),canPortal:access.pathAllowed("/modules/client-portal-manage"),roles:roles.results,staff:staff.results};
}

export default function StaffPermissionsPage() {
    const { t } = useUiLanguage();
const {roles,staff,modules,canOnboard,canPortal}=useLoaderData<typeof loader>();
  const revalidator=useRevalidator();
  const activeRoles=(roles as any[]).filter(r=>Number(r.is_active)!==0);
  const [search,setSearch]=useState("");
  const [statusFilter,setStatusFilter]=useState("");
  const [roleFilter,setRoleFilter]=useState("");
  const [staffFilter,setStaffFilter]=useState("");
  const [page,setPage]=useState(1);
  const [pageSize,setPageSize]=useState(25);
  const [staffId,setStaffId]=useState("");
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
  const visibleStaff=(staff as any[]).filter(s=>(!statusFilter||userStatus(s)===statusFilter)&&(!staffFilter||String(s.id)===staffFilter)&&(!roleFilter||String(s.assigned_roles??"").split(",").includes(roleFilter))&&`${s.name} ${s.email} ${s.login_id??""}`.toLowerCase().includes(search.trim().toLowerCase()));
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
  const roleNames=(s:any)=>isProtected(s)?s.role==="admin"?"Admin":"Super Admin":String(s.assigned_roles||"").split(",").filter(Boolean).map(key=>(roles as any[]).find(r=>r.role_key===key)?.role_name||key).join(", ")||t("Not assigned");
  const selected=(staff as any[]).find(s=>String(s.id)===staffId);
  const tabs=[["users","Staff Access"],["groups","User Roles (Group)"],["matrix","Role Modules (Granular Matrix)"],...(canPortal?[["portal","Client Portal Menus"]]:[])] as [typeof activeTab,string][];
  return <main className="au-page">
    <header className="au-head"><div><h1>{t("Staff Access")}</h1><span>{t("Staff accounts and role assignments · passwords are never displayed")}</span></div><span>JupiterBD ERP › {t("Staff Access")}</span></header>
    {notice&&<p role="status" className="au-note au-ok">{notice}</p>}
    {error&&<p role="alert" className="au-note au-bad">{error}</p>}
    <div className="au-card">
    <div className="au-bar">
      <nav aria-label={t("User management sections")} className="au-tabs">
        {tabs.map(([key,label])=><button key={key} type="button" aria-pressed={activeTab===key} disabled={!canNavigate} onClick={()=>switchTab(key)}>{t(label)}</button>)}
      </nav>
      {activeTab==="users"&&canOnboard&&<AppUserLauncher onSaved={()=>revalidator.revalidate()}/>}
    </div>
    {activeTab==="users"&&<section>
      <div className="au-filters">
        <label>{t("User status")}<select value={statusFilter} onChange={e=>{setStatusFilter(e.target.value);setPage(1);}}><option value="">{t("All statuses")}</option><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="notassigned">{t("Login not assigned")}</option></select></label>
        <label>{t("Staff")}<select value={staffFilter} onChange={e=>{setStaffFilter(e.target.value);setPage(1);}}><option value="">{t("All staff")}</option>{(staff as any[]).map(s=><option key={s.id} value={String(s.id)}>{s.name}</option>)}</select></label>
        <label>{t("User role")}<select value={roleFilter} onChange={e=>{setRoleFilter(e.target.value);setPage(1);}}><option value="">{t("All roles")}</option>{(roles as any[]).map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select></label>
      </div>
      <div className="au-tools">
        <label>{t("Show")} <select value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,25,50,100].map(n=><option key={n} value={n}>{n}</option>)}</select> {t("entries")}</label>
        <label>{t("Search")}: <input type="search" aria-label={t("Search users")} value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}} placeholder={t("Name, login ID or email")}/></label>
      </div>
      <div className="au-scroll"><table className="au-table"><thead><tr><th>{t("Sr. No.")}</th><th>{t("Login ID")}</th><th>{t("Status")}</th><th>{t("Staff")}</th><th>{t("Role / Group")}</th><th>{t("Assigned Modules")}</th><th>{t("Action")}</th></tr></thead><tbody>
      {visibleStaff.slice((currentPage-1)*pageSize,currentPage*pageSize).map((s,index)=>{const state=userStatus(s),own=(modules as Record<string,string[]>)[String(s.id)]||[];return <tr key={s.id}>
        <td>{(currentPage-1)*pageSize+index+1}</td><td>{s.login_id||s.email}</td>
        <td><span className={"au-badge au-"+state}>{t(state==="active"?"Active":state==="inactive"?"Inactive":"Login not assigned")}</span></td>
        <td><b>{s.name}</b><small>{s.email}</small></td><td>{roleNames(s)}</td>
        <td title={isProtected(s)?undefined:own.map(moduleName).join(", ")}>{isProtected(s)?<span className="au-chip">{t("All modules")}</span>:own.length?<>{own.slice(0,3).map(m=><span key={m} className="au-chip">{moduleName(m)}</span>)}{own.length>3&&<span className="au-chip">+{own.length-3}</span>}</>:"—"}</td>
        <td><button type="button" className="au-btn" disabled={!!saving} aria-haspopup="dialog" onClick={()=>setStaffId(String(s.id))}>{t("Manage access")}</button></td></tr>})}
      {!visibleStaff.length&&<tr><td colSpan={7}>{t("No matching staff")}</td></tr>}
      </tbody></table></div>
      <div className="au-foot">
        <span>{t("Showing")} {visibleStaff.length?(currentPage-1)*pageSize+1:0}–{Math.min(currentPage*pageSize,visibleStaff.length)} {t("of")} {visibleStaff.length}</span><div><button type="button" className="au-btn" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>{t("Previous")}</button><span className="au-pageno">{currentPage}</span><button type="button" className="au-btn" disabled={currentPage>=pages} onClick={()=>setPage(currentPage+1)}>{t("Next")}</button></div>
      </div>
    </section>}
    {activeTab==="groups"&&<section>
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
    {activeTab==="portal"&&<section>
      <h2 style={{fontSize:18,marginTop:0}}>{t("Client Portal Menus")}</h2>
      <PortalSectionSwitches/>
      {canPortal&&<a href="/modules/client-portal-manage" style={{...primary,display:"inline-block",textDecoration:"none"}}>{t("Open Client Portal Access")}</a>}
    </section>}
    {activeTab==="matrix"&&<section><h2 style={{fontSize:17,marginTop:0}}>{t("Role permission matrix")}</h2><Suspense fallback={<p role="status">{t("Loading…")}</p>}><RoleAccessPanel roleKey={roleKey} onRole={setRoleKey} onNotice={setNotice} onDirty={setDirty}/></Suspense></section>}

    </div>
    {activeTab==="users"&&selected&&<UserAccessDrawer key={staffId} staffId={Number(staffId)} roles={activeRoles} currentRole={String(selected.assigned_roles||"").split(",")[0]||""} canOnboard={canOnboard} onClose={()=>setStaffId("")} onAccountUpdated={()=>revalidator.revalidate()}/>}
    <p style={{fontSize:11,color:"var(--color-text-main)",marginTop:14}}>Security note: permission changes are recorded in the audit log. The server evaluates effective permissions and applicable access limits.</p>
  </main>;
}
const moduleName=(key:string)=>key.replace(/[._]/g," ").replace(/\b\w/g,c=>c.toUpperCase());
function UserAccessDrawer({staffId,roles,currentRole,canOnboard,onClose,onAccountUpdated}:{staffId:number;roles:any[];currentRole:string;canOnboard:boolean;onClose:()=>void;onAccountUpdated:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),[role,setRole]=useState(currentRole),[notice,setNotice]=useState("");
 const [account,setAccount]=useState<any>(null),[permissions,setPermissions]=useState<any[]>([]),[activity,setActivity]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[oneTime,setOneTime]=useState(""),[ownPassword,setOwnPassword]=useState("");
 const load=async()=>{setError("");try{const [a,p,l]=await Promise.all([fetch("/api/hrm/staff-account?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-permissions?staff_id="+staffId,{cache:"no-store"}),fetch("/api/hrm/staff-activity?staff_id="+staffId,{cache:"no-store"})]);const [aj,pj,lj]=await Promise.all([a.json() as Promise<any>,p.json() as Promise<any>,l.json() as Promise<any>]);if(!a.ok||!aj.success)throw Error(aj.error||"Account unavailable");setAccount({...aj.staff,canManage:aj.canManage,canManageAdmin:aj.canManageAdmin,canManagePermissions:pj.canManage});if(!p.ok||!pj.success)throw Error(pj.error||"Permissions unavailable");setPermissions(pj.permissions||[]);setActivity(lj.success?lj:null)}catch(e){setError(e instanceof Error?e.message:"Unable to load staff details")}};
 useEffect(()=>{void load()},[staffId]);
 useEffect(()=>{const node=dialog.current;if(node&&!node.open)node.showModal();return()=>node?.close();},[]);
 const assign=async()=>{setBusy(true);setError("");setNotice("");try{const r=await fetch("/api/staff/roles",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:staffId,role_key:role})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Could not save changes");setNotice(j.message||"Saved successfully");await load();onAccountUpdated()}catch(e){setError(e instanceof Error?e.message:"Could not save changes")}finally{setBusy(false)}};
 const act=async(payload:Record<string,unknown>)=>{setBusy(true);setError("");try{const url=payload.permission_key?"/api/hrm/staff-permissions":"/api/hrm/staff-account";const r=await fetch(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({staff_id:staffId,...payload})});const j=await r.json() as any;if(!r.ok||!j.success)throw Error(j.error||"Account action failed");if(payload.operation==="reset_password")setOneTime(j.one_time_password||"");else if(payload.operation==="set_login_enabled")setOneTime("");await load();onAccountUpdated()}catch(e){setError(e instanceof Error?e.message:"Action failed")}finally{setBusy(false)}};
 const modules=[...new Set(permissions.map(p=>p.module))];
 const protectedRole=account&&["admin","super_admin"].includes(account.role),manage=account?.canManage||account?.canManageAdmin;
 return <dialog ref={dialog} className="au-drawer" aria-label={"User control · "+(account?.name||"")} onCancel={e=>{e.preventDefault();if(!busy&&!oneTime)onClose();}} onClick={e=>{if(e.target===e.currentTarget&&!busy&&!oneTime)onClose();}}>
  <div className="au-drawer-body">
  <div className="au-drawer-head"><div><h2>{account?.name||"Loading…"}</h2><small>{account?.email}</small></div><button type="button" className="au-btn" disabled={busy} onClick={onClose}>Close ✕</button></div>
  {error&&<p role="alert" className="au-note au-bad">{error}</p>}
  {notice&&<p role="status" className="au-note au-ok">{notice}</p>}
  {account&&<>
  <article><b>Role</b>{protectedRole?<p>Protected administrator roles cannot be changed here.</p>:!account.is_active?<p>This employee is inactive, so a role cannot be assigned.</p>:<div className="au-row"><select aria-label="Role" value={role} disabled={busy} onChange={e=>setRole(e.target.value)} style={control}><option value="">Select role</option>{roles.map(r=><option key={r.role_key} value={r.role_key}>{r.role_name}</option>)}</select><button type="button" className="au-btn au-primary" disabled={busy||!role||role===currentRole} onClick={()=>void assign()}>Assign Role</button></div>}</article>
  <article><b>Login & password</b><p>Login <span className={"au-badge au-"+(account.login_enabled?"active":"inactive")}>{account.login_enabled?"Enabled":"Disabled"}</span> · password {account.has_password?"set":"not set"}</p>
   {manage?<><div className="au-row">{Boolean(account.is_active)&&<button type="button" disabled={busy} className="au-btn" onClick={()=>act({operation:"set_login_enabled",enabled:!account.login_enabled,current_password:ownPassword})}>{account.login_enabled?"Disable login":"Enable login"}</button>}<button type="button" disabled={busy} className="au-btn" onClick={()=>act({operation:"reset_password",current_password:ownPassword})}>Issue one-time password</button></div>{oneTime&&<code className="au-secret">{oneTime}</code>}<AccountDetailsForm key={[account.id,account.login_id,account.email,account.phone].join("|")} account={account} busy={busy} password={ownPassword} onPassword={setOwnPassword} onSave={act}/></>:<p>These sign-in details cannot be changed here. Your own details are in <a href="/my-profile">My Profile</a>.</p>}</article>
  {account.canManagePermissions&&<article><b>Individual module override</b><p>Set an explicit choice per action. Inherit follows group roles.</p>{modules.map(module=><details key={module}><summary>{moduleName(module)}</summary>{permissions.filter(p=>p.module===module).map(p=><label key={p.permission_key} className="au-override"><span>{p.action}</span><select style={{...control,width:100,padding:5}} disabled={busy} value={p.override_allowed==null?"inherit":Number(p.override_allowed)===1?"allow":"deny"} onChange={e=>void act({permission_key:p.permission_key,mode:e.target.value})}><option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label>)}</details>)}</article>}
  <article><b>Login / logout history</b><p>Recorded IP and approximate GPS are shown where available.</p><div className="au-history">{(activity?.login_events||[]).map((x:any)=><div key={"login"+x.id}><b>{x.event_type}</b> · {x.created_at} UTC · IP {x.ip_address||"—"} · GPS {x.latitude==null?"—":x.latitude+", "+x.longitude}</div>)}{!(activity?.login_events||[]).length&&<p>No login/logout events available.</p>}</div></article>
  {canOnboard&&<p><a href="/modules/hrm-staff">Open HR Staff</a></p>}
  </>}
  </div>
 </dialog>;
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

