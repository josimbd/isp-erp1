import {useState} from "react";
import {SuiteDialog,useCopy} from "./BranchSuite";
import "../styles/role-access.css";
import {emptyDraft,roleAccess,rolePayload,stageLevel,type AccessAction,type AccessPage,type Draft,type RoleLimits} from "../lib/role-access";

export type AccessRole={id:number;role_key:string;role_name:string;description:string|null;is_active:number;is_system:number;created_at:string;users:number};
type Props={roles:AccessRole[];pages:AccessPage[];actions:AccessAction[];granted:Record<string,string[]>;limits:RoleLimits[];labels:Record<string,string>;
 roleKey:string;onRole:(key:string)=>void;draft:Draft;onDraft:(draft:Draft)=>void;busy:boolean;onSave:(payload:Record<string,unknown>)=>void};
export const readable=(text:string)=>text.replace(/[_.-]+/g," ").trim().replace(/^./,c=>c.toUpperCase());

export function RoleAccessEditor({roles,pages,actions,granted,limits,labels,roleKey,onRole,draft,onDraft,busy,onSave}:Props){
 const {copy,number}=useCopy(),[open,setOpen]=useState<Record<string,boolean>>({}),[find,setFind]=useState(""),[popup,setPopup]=useState<{key:string;title:string}|null>(null),[leave,setLeave]=useState<string|null>(null);
 const role=roles.find(r=>r.role_key===roleKey),limit=limits.find(l=>l.id===role?.id);
 const view=roleAccess(pages,actions,granted[roleKey]??[],limit,draft),payload=rolePayload(view,draft,limit);
 const names=[copy("Hide","লুকান"),copy("Read","দেখা"),copy("Write","লেখা"),copy("Full","পূর্ণ")];
 const stage=(keys:string[],level:number)=>onDraft(stageLevel(draft,pages,actions,keys,level,view.level));
 const family=(key:string):string[]=>[key,...view.children(key).flatMap(p=>family(p.key))];
 const query=find.trim().toLowerCase();
 const hits=(p:AccessPage):boolean=>!query||(p.label+" "+(p.path??"")).toLowerCase().includes(query)||view.attached(p.key).some(a=>(a.permission_key+" "+(a.description??"")).toLowerCase().includes(query))||view.children(p.key).some(hits);
 const everything=(on:boolean)=>onDraft({levels:Object.fromEntries(pages.map(p=>[p.key,on?p.max:0])),actions:Object.fromEntries(actions.map(a=>[a.permission_key,on])),rights:Object.fromEntries((limit?.options??[]).map(k=>[k,on]))});
 const choose=(key:string)=>payload.count?setLeave(key):onRole(key);
 const loose=view.attached("");

 function row(p:AccessPage,depth:number):React.ReactNode{
  if(!hits(p))return null;
  const subs=view.children(p.key).filter(c=>!view.isPart(c)),parts=view.children(p.key).filter(view.isPart),own=view.attached(p.key),level=view.level(p.key);
  const total=own.length+parts.length,given=own.filter(a=>view.allowed(a.permission_key)).length+parts.filter(c=>view.level(c.key)>0).length,shown=!!query||open[p.key];
  return <div key={p.key} className="ra-node" data-access-page={p.key}>
   <div className="ra-row" data-root={depth===0} style={{paddingInlineStart:12+Math.min(depth,3)*22}}>
    <label className="bs-check ra-name"><input type="checkbox" checked={level>0} disabled={busy||!role} onChange={e=>stage(family(p.key),e.target.checked?3:0)}/><span>{p.label}<small>{p.path}</small></span></label>
    <div className="ra-levels" role="radiogroup" aria-label={p.label}>{[3,2,1].filter(n=>n<=p.max).map(n=><label key={n}><input type="radio" name={"level-"+p.key} checked={level===n} disabled={busy||!role} onChange={()=>stage(subs.length?family(p.key):[p.key],n)}/>{names[n]}</label>)}</div>
    <div className="ra-more">
     {total>0&&<button type="button" className="bs-plain" disabled={!role} onClick={()=>setPopup({key:p.key,title:p.label})}>{copy("Options","অপশন")} {number(given)}/{number(total)}</button>}
     {subs.length>0&&<button type="button" className="bs-plain" aria-expanded={shown} onClick={()=>setOpen(o=>({...o,[p.key]:!o[p.key]}))}>{number(subs.length)} {copy("pages","পেজ")} {shown?"▴":"▾"}</button>}
    </div>
   </div>
   {shown&&subs.map(c=>row(c,depth+1))}
  </div>;
 }
 return <div className="branch-suite"><div className="ra-layout">
  <aside className="ra-side">
   <h2>{copy("Select role","রোল বাছাই")}</h2>
   <label>{copy("Role","রোল")}<select value={roleKey} disabled={busy} onChange={e=>choose(e.target.value)}><option value="">{copy("Select a role","একটি রোল বাছাই করুন")}</option>{roles.map(r=><option key={r.id} value={r.role_key} disabled={!r.is_active}>{r.role_name}{r.is_active?"":" · "+copy("Inactive","বন্ধ")}</option>)}</select></label>
   {role&&<dl><div><dt>{copy("Pages","পেজ")}</dt><dd>{number(view.counts.pages)}/{number(view.counts.allPages)}</dd></div><div><dt>{copy("Options","অপশন")}</dt><dd>{number(view.counts.actions)}/{number(view.counts.allActions)}</dd></div><div><dt>{copy("Users","ইউজার")}</dt><dd>{number(role.users)}</dd></div></dl>}
   <button type="button" className="bs-3d" disabled={busy||!role||!payload.count} onClick={()=>onSave({role_key:roleKey,changes:payload.changes,levels:payload.levels,rights:payload.rights})}>{busy?copy("Saving…","সেভ হচ্ছে…"):copy("Save permissions","পারমিশন সেভ করুন")}{payload.count?" ("+number(payload.count)+")":""}</button>
   {payload.count>0&&<button type="button" className="bs-plain" disabled={busy} onClick={()=>onDraft(emptyDraft())}>{copy("Discard changes","পরিবর্তন বাদ দিন")}</button>}
   <p className="bs-note">{copy("Read: view only. Write: add and edit. Full: also delete, export and settings.","দেখা: শুধু দেখতে পারবে। লেখা: যোগ ও এডিট করতে পারবে। পূর্ণ: ডিলিট, এক্সপোর্ট ও সেটিংসও পারবে।")}</p>
  </aside>
  <section className="ra-tree">
   <div className="bs-filter">
    <label>{copy("Find a menu or option","মেনু বা অপশন খুঁজুন")}<input type="search" value={find} onChange={e=>setFind(e.target.value)}/></label>
    <div className="bs-actions">
     <button type="button" className="bs-plain" disabled={busy||!role} onClick={()=>everything(true)}>{copy("Full permission","সব অনুমতি")}</button>
     <button type="button" className="bs-plain" disabled={busy||!role} onClick={()=>everything(false)}>{copy("No permission","কোনো অনুমতি নয়")}</button>
     <button type="button" className="bs-plain" onClick={()=>setOpen(Object.fromEntries(pages.map(p=>[p.key,true])))}>{copy("Expand all","সব খুলুন")}</button>
     <button type="button" className="bs-plain" onClick={()=>setOpen({})}>{copy("Collapse","গুটিয়ে নিন")}</button>
    </div>
   </div>
   {!role&&<p className="bs-empty">{copy("Select a role to see and change its access.","অনুমতি দেখতে ও বদলাতে একটি রোল বাছাই করুন।")}</p>}
   {role&&<div className="ra-scroll">
    {view.roots.map(p=>row(p,0))}
    {[["common",copy("Common permissions","সাধারণ অনুমতি"),loose.filter(a=>view.allowed(a.permission_key)).length,loose.length],["transfer",copy("Import, export and print","ইমপোর্ট, এক্সপোর্ট ও প্রিন্ট"),(limit?.options??[]).filter(view.right).length,limit?.options.length??0]].map(([key,title,given,total])=>Number(total)>0&&<div className="ra-row" data-root key={key}><strong className="ra-name">{title}</strong><div className="ra-more"><button type="button" className="bs-plain" onClick={()=>setPopup({key:String(key),title:String(title)})}>{copy("Options","অপশন")} {number(Number(given))}/{number(Number(total))}</button></div></div>)}
   </div>}
  </section>
  {popup&&<OptionsDialog title={popup.title} onClose={()=>setPopup(null)} rows={popup.key==="transfer"?(limit?.options??[]).map(k=>({id:k,group:"",label:labels[k]??readable(k),hint:"",on:view.right(k)})):
   [...(popup.key==="common"?[]:view.children(popup.key).filter(view.isPart)).map(c=>({id:c.key,group:c.key.startsWith("card.")?copy("Dashboard cards","ড্যাশবোর্ড কার্ড"):copy("Dashboard sections","ড্যাশবোর্ড অংশ"),label:c.label,hint:"",on:view.level(c.key)>0})),
    ...view.attached(popup.key==="common"?"":popup.key).map(a=>({id:"action."+a.permission_key,group:readable(a.module),label:readable(a.action),hint:a.description??a.permission_key,on:view.allowed(a.permission_key)}))]}
   onApply={values=>{
    const next={actions:{...draft.actions},levels:{...draft.levels},rights:{...draft.rights}};
    for(const [id,on] of Object.entries(values)){
     if(popup.key==="transfer")next.rights[id]=on;
     else if(id.startsWith("action."))next.actions[id.slice(7)]=on;
     else next.levels[id]=on?3:0;
    }
    onDraft(next);setPopup(null);
   }}/>}
  {leave!==null&&<SuiteDialog title={copy("Unsaved changes","পরিবর্তন সেভ হয়নি")} onClose={()=>setLeave(null)}><div className="bs-login-panel"><p>{copy("Changes to this role are not saved. Leave without saving?","এই রোলের পরিবর্তন সেভ হয়নি। সেভ না করেই যাবেন?")}</p><div className="bs-actions"><button type="button" className="bs-3d" data-tone="bad" onClick={()=>{onRole(leave);setLeave(null);}}>{copy("Leave without saving","সেভ না করে যান")}</button><button type="button" className="bs-plain" onClick={()=>setLeave(null)}>{copy("Stay here","এখানেই থাকুন")}</button></div></div></SuiteDialog>}
 </div></div>;
}
type Option={id:string;group:string;label:string;hint:string;on:boolean};
function OptionsDialog({title,rows,onClose,onApply}:{title:string;rows:Option[];onClose:()=>void;onApply:(values:Record<string,boolean>)=>void}){
 const {copy,number}=useCopy(),[values,setValues]=useState(()=>Object.fromEntries(rows.map(r=>[r.id,r.on])));
 const given=rows.filter(r=>values[r.id]).length;
 return <SuiteDialog title={title} onClose={onClose}><div className="bs-login-panel">
  <label className="bs-check"><input type="checkbox" checked={given===rows.length} onChange={e=>setValues(Object.fromEntries(rows.map(r=>[r.id,e.target.checked])))}/>{copy("Select all","সব বাছাই")} · {number(given)}/{number(rows.length)}</label>
  {[...new Set(rows.map(r=>r.group))].map(group=><fieldset key={group} className="ra-options">{group&&<legend>{group}</legend>}{rows.filter(r=>r.group===group).map(r=><label key={r.id} className="bs-check"><input type="checkbox" checked={values[r.id]} onChange={e=>setValues(v=>({...v,[r.id]:e.target.checked}))}/><span>{r.label}{r.hint&&<small>{r.hint}</small>}</span></label>)}</fieldset>)}
  <p className="bs-note">{copy("Nothing is stored until you press Save permissions.","পারমিশন সেভ করুন না চাপা পর্যন্ত কিছু সেভ হবে না।")}</p>
  <div className="bs-actions"><button type="button" className="bs-3d" onClick={()=>onApply(Object.fromEntries(rows.filter(r=>values[r.id]!==r.on).map(r=>[r.id,values[r.id]])))}>{copy("Apply","প্রয়োগ করুন")}</button><button type="button" className="bs-plain" onClick={onClose}>{copy("Cancel","বাতিল")}</button></div>
 </div></SuiteDialog>;
}
