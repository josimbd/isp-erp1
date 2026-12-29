import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import {StudioShell} from "../components/StudioShell";
import {useUiLanguage} from "../lib/use-ui-language";
import {useState} from "react";
import {useFetcher,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {cascade,type Capability} from "../lib/cascade.server";

async function policy({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const actor=await getStaffSession(env,request);
 if(!actor)throw new Response("Sign in required",{status:401});
 return cascade(env,actor);
}
export async function loader(args:LoaderFunctionArgs){
 return (await policy(args)).editor();
}
export async function action(args:ActionFunctionArgs){
 if(args.request.method!=="POST"||!isSameOrigin(args.request))throw new Response(null,{status:403});
 const rights=await policy(args),form=await args.request.formData();
 if(form.get("op")==="restore-access"){
  await rights.restoreAccess(String(form.get("id")));
  return {saved:true};
 }
 const value=form.get("on");
 if(!form.has("level")&&value!=="0"&&value!=="1")throw new Response(null,{status:400});
 const level=form.get("level");
 await rights.save(String(form.get("id")),String(form.get("key")) as Capability,level===null?value==="1":Number(level)>0,level===null?undefined:Number(level));
 return {saved:true};
}
export default function TeamAccess(){
 const {targets,labels,tier,pages,actions}=useLoaderData<typeof loader>(),save=useFetcher<typeof action>();
 const [selected,select]=useState("");
 const [filter,setFilter]=useState("");
 const target=targets.find(t=>t.id===selected)??targets[0];
 const bn=useUiLanguage().language==="bn";
 const l=(en:string,bd:string)=>bn?bd:en;
 const levels=bn?["লুকান","দেখুন","লিখুন","পূর্ণ"]:["Hide","Read","Write","Full"];
 const matches=(text:string)=>text.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase());
 const groups=[
  ["page",l("Menus and submenus","মেনু ও সাবমেনু")],
  ["widget",l("Dashboard widgets","ড্যাশবোর্ড উইজেট")],
  ["card",l("Summary cards","সারাংশ কার্ড")]
 ];
 const readable=(text:string)=>text.replace(/[_.-]+/g," ").replace(/^./,c=>c.toUpperCase());
 const busy=save.state!=="idle";
 return <StudioShell active="access" actions={<span role="status" className="pg-muted">
  {busy?l("Saving…","সংরক্ষণ হচ্ছে…"):save.data?.saved?l("Saved","সংরক্ষিত"):l("Changes save automatically","পরিবর্তন নিজে থেকেই সংরক্ষিত হয়")}
 </span>}>
  <p>{tier==="ISP"?l("Choose a branch, POP, role or person. Access stays within the limits set above them.","শাখা, পপ, দায়িত্ব বা কর্মী বেছে নিন। ওপরের স্তরে যতটুকু অনুমতি আছে, তার মধ্যেই দেওয়া যাবে।"):
    l("Manage staff in your area.","আপনার এলাকার কর্মীদের অনুমতি ঠিক করুন।")}</p>
  {target?<div>
   <div className="studio-grid">
    <label>{l("Set access for","যাঁকে অনুমতি দেবেন")}
     <select value={target.id} onChange={e=>select(e.target.value)} disabled={busy}>
      {targets.map(t=><option value={t.id} key={t.id}>{t.label}</option>)}
     </select>
    </label>
    <label>{l("Find a menu, card or action","মেনু, কার্ড বা কাজ খুঁজুন")}
     <input type="search" value={filter} onChange={e=>setFilter(e.target.value)}/>
    </label>
   </div>
   <RestoreSectionDefaults busy={busy} description={["Remove explicit grants for "+target.label+" and keep existing restrictions. Other assignments stay unchanged.",target.label+" এর আলাদাভাবে দেওয়া অনুমতি বন্ধ হবে। আগের সীমা ও অন্যদের অনুমতি থাকবে।"]}
    restore={()=>save.submit({id:target.id,op:"restore-access"},{method:"post"})}/>
   {groups.map(([group,label])=>{
    const items=pages.filter(p=>p.key.startsWith(group+".")&&matches(p.label+" "+p.path));
    return items.length?<details className="studio-group" key={group} open={group==="page"||!!filter}>
     <summary>{label}</summary>
     {items.map(p=><save.Form className="studio-row" key={p.key} method="post" style={{paddingInlineStart:p.parent?16:0}}>
      <input type="hidden" name="id" value={target.id}/><input type="hidden" name="key" value={p.key}/>
      <span>{p.label}</span>
      <div className="pg-pills" role="group" aria-label={p.label}>
       {levels.slice(0,p.max+1).map((name,i)=>
        <button key={i} type="submit" name="level" value={i} disabled={busy} aria-pressed={target.levels[p.key]===i}>
         {target.levels[p.key]===i?"✓ ":""}{name}
        </button>)}
      </div>
     </save.Form>)}
    </details>:null;
   })}
   {actions.length>0&&<h3>{l("Allowed actions within this role","এই দায়িত্বের আওতায় যা করতে পারবেন")}</h3>}
   {[...new Set(actions.map(p=>p.module))].map(module=>{
    const rows=actions.filter(p=>p.module===module&&matches(module+" "+readable(p.label)));
    return rows.length?<details className="studio-group" key={module} open={!!filter}>
     <summary>{readable(module)}</summary>
     {rows.map(p=>{
      const allowed=target.levels[p.key]!==0;
      return <label key={p.key} className="studio-row">
       {readable(p.label)}
       <input type="checkbox" checked={allowed} disabled={busy} onChange={()=>save.submit({id:target.id,key:p.key,level:allowed?"0":"3"},{method:"post"})}/>
      </label>;
     })}
    </details>:null;
   })}
   {target.options.length>0&&<h3>{l("Data and staff access","তথ্য ও কর্মী ব্যবস্থাপনা")}</h3>}
   {target.options.filter(key=>matches(labels[key])).map(key=>{
    const on=target.on.includes(key);
    return <save.Form method="post" className="studio-row" key={target.id+key}>
     <input type="hidden" name="id" value={target.id}/><input type="hidden" name="key" value={key}/>
     <span>{labels[key]}</span>
     <button className="studio-toggle" role="switch" aria-label={labels[key]} aria-checked={on} disabled={busy} name="on" value={on?"0":"1"}>
      {on?l("On","চালু"):l("Off","বন্ধ")}
     </button>
    </save.Form>;
   })}
  </div>:<p>{l("No staff or groups available.","কোনো কর্মী বা দল পাওয়া যায়নি।")}</p>}
 </StudioShell>;
}
