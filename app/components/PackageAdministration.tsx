import {Form,Link,useSearchParams} from "react-router";
import {StudioTable} from "./StudioTable";
import {useUiLanguage} from "../lib/use-ui-language";
import {useState,type ReactNode} from "react";
import {SuiteDialog,SuitePage,useCopy,type Answer} from "./BranchSuite";
import type {packageAdministration} from "../lib/package-tariff.server";
import {networkFieldNames,protocolNames} from "../lib/package-network";
type Data=NonNullable<Awaited<ReturnType<typeof packageAdministration>>>;
type Plan={operational_id:number;name:string;price:number;duration_days?:number;server_name?:string|null;profile_name?:string|null};
export function PackageAdministration({data,packages,tariffOnly=false,result}:{tariffOnly?:boolean;result?:Answer;data:Data;packages:Plan[]}){
 const {t}=useUiLanguage();
 const {copy,number,money}=useCopy(),[params]=useSearchParams(),[editing,setEditing]=useState(false);
 const requestedScope=params.get("scope")??"global";
 const validScope=requestedScope==="global"||data.pops.some(p=>"pop:"+p.id===requestedScope)||data.branches.some(b=>"branch:"+b.id===requestedScope);
 const [pkg,setPkg]=useState(String(packages[0]?.operational_id??"")), [scope,setScope]=useState(tariffOnly&&validScope?requestedScope:"global");
 const [query,setQuery]=useState(""),[page,setPage]=useState(1),[size]=useState(50);
 const [view,setView]=useState(validScope?requestedScope:"global"),[savedOnly,setSavedOnly]=useState(false);
 const rateOf=new Map(data.rates.map(r=>[r.package_id+"/"+r.scope,r]));
 // The same order the bill uses: this POP, then its branch, then the default.
 const current=(id:number)=>{
  const branch=data.pops.find(p=>"pop:"+p.id===view)?.branch_id,global=rateOf.get(id+"/global");
  const own=rateOf.get(id+"/"+view),above=branch?rateOf.get(id+"/branch:"+branch):undefined,row=own??above;
  const rate=row&&!row.use_global?row:global;
  return {own,rate,source:!rate?["Not set","দেওয়া হয়নি"] as const:rate===own?["Saved rate","নিজস্ব রেট"] as const:rate===above?["Branch rate","শাখার রেট"] as const:["Global default","ডিফল্ট রেট"] as const};
 };
 const list=packages.filter(p=>(!savedOnly||rateOf.has(p.operational_id+"/"+view))&&[p.name,p.server_name,p.profile_name].some(v=>String(v??"").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
 const savedCount=packages.filter(p=>rateOf.has(p.operational_id+"/"+view)).length;
 const pages=Math.max(1,Math.ceil(list.length/size)),visiblePage=Math.min(page,pages);
 const edit=(id:number,key:string)=>{setPkg(String(id));setScope(key);setEditing(true);};
 // Open the form on the first package that has no rate in this scope yet.
 const addPlan=()=>edit((packages.find(p=>!rateOf.has(p.operational_id+"/"+view))??packages[0])?.operational_id??0,view);
 const scopeName=(key:string)=>key==="global"?copy("Global default","ডিফল্ট রেট"):key.startsWith("pop:")?data.pops.find(p=>"pop:"+p.id===key)?.name:data.branches.find(b=>"branch:"+b.id===key)?.name;
 const dropRate=(r:Data["rates"][number],plan:Plan)=>{
  const where=scopeName(r.scope)??"";
  return <Form method="post" onSubmit={e=>{if(!window.confirm(copy(`Delete the ${plan.name} rate for ${where}? Clients there will use the branch, default or package price. Past bills and payments stay the same.`,`${where}-এর ${plan.name} রেট মুছবেন? সেখানকার গ্রাহকেরা শাখা, ডিফল্ট বা প্যাকেজের দামে চলবেন। আগের বিল ও পেমেন্ট বদলাবে না।`)))e.preventDefault();}}>
   <input type="hidden" name="package_id" value={r.package_id}/><input type="hidden" name="scope" value={r.scope}/>
   <input type="hidden" name="seen_rate" value={[r.monthly_minor,r.buy_minor,r.sell_minor,r.use_global].join("/")}/>
   <button data-tone="bad" name="intent" value="tariff-delete" data-erp-style="tariff-rate-delete" aria-label={copy("Delete","মুছুন")+" · "+plan.name+" · "+where}>{copy("Delete","মুছুন")}</button></Form>;
 };
 const global=data.rates.find(r=>String(r.package_id)===pkg&&r.scope==="global");
 const custom=data.rates.find(r=>String(r.package_id)===pkg&&r.scope===scope);
 const overrides=data.rates.filter(r=>String(r.package_id)===pkg&&r.scope!=="global"&&!r.use_global).length;
 const rate=custom&&!custom.use_global?custom:global;
 const planFrame=(form:ReactNode)=>tariffOnly?<SuiteDialog title={copy("Commission & tariff plan","কমিশন ও ট্যারিফ প্ল্যান")} onClose={()=>setEditing(false)}>{form}</SuiteDialog>:form;
 const frame=(body:ReactNode)=>!tariffOnly?body:<SuitePage title={["Commission & Tariff Plans","কমিশন ও ট্যারিফ প্ল্যান"]} result={result}
  note={["Set each plan's buy rate and sell price for a Branch or POP. The difference is the reseller's commission.","শাখা বা POP অনুযায়ী প্ল্যানের কেনা রেট ও বিক্রি মূল্য ঠিক করুন। দুইটির পার্থক্যই রিসেলারের কমিশন।"]}
  action={data.tariffsReady&&packages.length?<button type="button" className="bs-3d" onClick={addPlan} data-erp-style="tariff-plan-add">+ {copy("Add package tariff","প্যাকেজ ট্যারিফ যোগ করুন")}</button>:undefined}>{body}
  <nav className="bs-tabs" aria-label={copy("Related pages","সংশ্লিষ্ট পেজ")}><Link to="/pop/wallets">{copy("Wallet commission","ওয়ালেট কমিশন")}</Link><Link to="/pop/renewals">{copy("Auto commissions","অটো কমিশন")}</Link><Link to="/pop/package">{copy("Branch packages","শাখার প্যাকেজ")}</Link><Link to="/pop/notice">{copy("POP notices","POP নোটিশ")}</Link><Link to="?view=register">{copy("Previous tariff register","আগের ট্যারিফ রেজিস্টার")}</Link></nav></SuitePage>;
 return frame(<section className={tariffOnly?"package-admin bs-panel":"package-admin"} data-erp-style="package-administration"><h2>{tariffOnly?copy("Plans and rates","প্ল্যান ও রেট"):"Client network settings & package tariffs"}</h2>
 {tariffOnly&&data.tariffsReady&&<section data-erp-style="pop-tariff-directory" className="pop-tariff-directory">
  <div className="bs-filter"><label>{copy("Branch / POP","শাখা / POP")}<select aria-label={copy("Branch / POP","শাখা / POP")} value={view} onChange={e=>{setView(e.target.value);setPage(1);}}><option value="global">{copy("Global default (all)","ডিফল্ট রেট (সবার জন্য)")}</option>
    {data.pops.length>0&&<optgroup label="POP">{data.pops.map(p=><option key={p.id} value={"pop:"+p.id}>{p.name}</option>)}</optgroup>}{data.branches.length>0&&<optgroup label={copy("Branch","শাখা")}>{data.branches.map(b=><option key={b.id} value={"branch:"+b.id}>{b.name}</option>)}</optgroup>}</select></label>
   <label>{copy("Search package","প্যাকেজ খুঁজুন")}<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/></label>
   <label className="bs-check"><input type="checkbox" checked={savedOnly} onChange={e=>{setSavedOnly(e.target.checked);setPage(1);}}/>{copy("Only saved here","শুধু এখানে সেভ করা")}</label></div>
  <p className="bs-note">{copy(`${number(savedCount)} of ${number(packages.length)} packages have their own rate here. The rest follow the branch or default rate.`,`${number(packages.length)}টি প্যাকেজের মধ্যে ${number(savedCount)}টির নিজস্ব রেট আছে। বাকিগুলো শাখা বা ডিফল্ট রেটে চলবে।`)}</p>
  <div className="bs-table pop-tariff-table"><StudioTable tableId="pop-tariff-rates"><thead><tr>{([["Package","প্যাকেজ"],["Main ISP bill","মূল ISP বিল"],["Buy rate","কেনা রেট"],["Sell price","বিক্রি মূল্য"],["Commission","কমিশন"],["Rate from","রেটের উৎস"],["Action","অ্যাকশন"]] as const).map(([en,bn],i)=><th scope="col" key={en} className={i>0&&i<5?"bs-num":undefined}>{copy(en,bn)}</th>)}</tr></thead>
  <tbody>{list.slice((visiblePage-1)*size,visiblePage*size).map(plan=>{const {own,rate,source}=current(plan.operational_id);return <tr key={plan.operational_id}>
   <td><strong>{plan.name}</strong><small>{[plan.server_name,plan.profile_name,plan.duration_days&&number(plan.duration_days)+" "+copy("days","দিন")].filter(Boolean).join(" · ")}</small></td>
   <td className="bs-num" data-label={copy("Main ISP bill","মূল ISP বিল")}>{rate?money(rate.monthly_minor):money(Math.round(plan.price*100))}</td><td className="bs-num" data-label={copy("Buy rate","কেনা রেট")}>{rate?money(rate.buy_minor):"—"}</td><td className="bs-num" data-label={copy("Sell price","বিক্রি মূল্য")}>{rate?money(rate.sell_minor):"—"}</td><td className="bs-num bs-in" data-label={copy("Commission","কমিশন")}>{rate?money(rate.sell_minor-rate.buy_minor):"—"}</td>
   <td><span className="bs-chip" data-own={rate&&rate===own?"yes":undefined}>{copy(source[0],source[1])}</span></td>
   <td><div className="bs-actions"><button type="button" onClick={()=>edit(plan.operational_id,view)} aria-label={(own?copy("Edit","এডিট"):copy("Set rate","রেট দিন"))+" · "+plan.name}>{own?copy("Edit","এডিট"):copy("Set rate","রেট দিন")}</button>
    {own&&view!=="global"&&dropRate(own,plan)}</div></td></tr>;})}</tbody></StudioTable></div>
  {!list.length&&<p className="bs-empty" role="status">{t("No matching records")}</p>}
  {pages>1&&<nav className="bs-pages"><button type="button" disabled={visiblePage<=1} onClick={()=>setPage(visiblePage-1)}>{t("Previous")}</button><span>{number(visiblePage)} / {number(pages)}</span><button type="button" disabled={visiblePage>=pages} onClick={()=>setPage(visiblePage+1)}>{t("Next")}</button></nav>}
 </section>}
 {!tariffOnly&&
 <Form method="post"><fieldset><legend>Client form mode</legend><select name="mode" defaultValue={data.policy?.mode??"selectable"}><option value="selectable">Option 1 · Form Selectable</option><option value="package">Option 2 · Package Auto-Bind</option></select>
 <p>Enabled protocols</p>{Object.entries(protocolNames).map(([id,name])=><label key={id}><input type="checkbox" name="protocols" value={id} defaultChecked={data.policy?data.policy.protocols.some(x=>x===id):true}/>{name} </label>)}
 <p>Show in selectable mode</p>{Object.entries(networkFieldNames).map(([id,name])=><label key={id}><input type="checkbox" name="fields" value={id} defaultChecked={data.policy?data.policy.fields.some(x=>x===id):true}/>{name} </label>)}
 <label><input type="checkbox" name="require_connected" defaultChecked={data.policy?.requireConnected===true}/> Require Connected Router / সংযুক্ত রাউটার আবশ্যক</label>
 <button name="intent" value="network-policy">Save network policy</button></fieldset></Form>}
 {data.tariffsReady?<>{(!tariffOnly||editing)&&planFrame(<Form method="post" id={tariffOnly?"pop-tariff-editor":undefined} className={tariffOnly?"bs-plan-form":undefined} onSubmit={()=>setTimeout(()=>setEditing(false))}><fieldset><legend>{copy("Rates in BDT per month","প্রতি মাসের রেট (টাকা)")}</legend><label>{copy("Package","প্যাকেজ")} <select name="package_id" value={pkg} onChange={e=>setPkg(e.target.value)}>{packages.map(p=><option key={p.operational_id} value={p.operational_id}>{p.name}</option>)}</select></label>
 <label>{copy("Applies to","কার জন্য")} <select name="scope" value={scope} onChange={e=>setScope(e.target.value)}><option value="global">Global default</option>{data.branches.map(b=><option key={b.id} value={"branch:"+b.id}>Branch · {b.name}</option>)}{data.pops.map(p=><option key={p.id} value={"pop:"+p.id}>POP · {p.name}</option>)}</select></label>
 <div key={[pkg,scope,rate?.monthly_minor,rate?.buy_minor,rate?.sell_minor].join("/")}>{(["monthly","buy","sell"] as const).map((field,i)=><label key={field}>{[copy("Main ISP monthly bill","মূল ISP মাসিক বিল"),copy("Reseller buy rate","রিসেলারের কেনা রেট"),copy("Reseller sell price","রিসেলারের বিক্রি মূল্য")][i]} <input name={field} type="number" required min="0" step=".01" defaultValue={rate?rate[(field+"_minor") as "monthly_minor"|"buy_minor"|"sell_minor"]/100:field==="buy"?"":packages.find(p=>String(p.operational_id)===pkg)?.price}/></label>)}</div>
 <button className={tariffOnly?"bs-3d":undefined} name="intent" value="tariff-save">{tariffOnly?copy("Save plan","প্ল্যান সেভ করুন"):"Save rate"}</button>{scope!=="global"&&<button formNoValidate name="intent" value="tariff-reset">{copy("Reset to global default","ডিফল্ট রেটে ফেরান")}</button>}</fieldset></Form>)}
 {global&&scope==="global"&&overrides>0&&<Form method="post" key={pkg} data-erp-style="package-default-confirm"><fieldset><legend>Apply saved default to all · গ্লোবাল রেট প্রয়োগ</legend><input type="hidden" name="package_id" value={pkg}/><input type="hidden" name="scope" value="global"/><input type="hidden" name="preview_count" value={overrides}/><input type="hidden" name="saved_rates" value={[global.monthly_minor,global.buy_minor,global.sell_minor].join("/")}/><p>Saved monthly / buy / sell · ৳{global.monthly_minor/100} / ৳{global.buy_minor/100} / ৳{global.sell_minor/100}</p><label><input type="checkbox" name="confirm_default_all" required/> Replace {overrides} custom rates with the saved default for {packages.find(p=>String(p.operational_id)===pkg)?.name}. / এই প্যাকেজের {overrides}টি কাস্টম রেট বদলাবে।</label><button name="intent" value="tariff-default-all">Apply default to all</button></fieldset></Form>}</>:<p role="status">Package tariff setup is pending.</p>}
 <details className="bs-advanced" open={!tariffOnly}><summary>{copy("Payment settlement: where bKash / Nagad money is counted","পেমেন্ট সেটেলমেন্ট: bKash / Nagad টাকা কার হিসাবে যাবে")}</summary>
<h3>Dual-flow bKash / Nagad auto-settlement</h3><p>Main ISP collections credit the retail margin. Branch or POP collections debit the wholesale rate. / মূল ISP পেমেন্ট পেলে মুনাফা জমা হয়। শাখা বা POP পেলে পাইকারি মূল্য কাটা হয়।</p>
  {!data.merchants.length&&<p>Configure a Pay Bill merchant in Payment Gateways to assign its settlement flow.</p>}
  {data.merchants.map(m=><Form method="post" key={m.id}><input type="hidden" name="merchant" value={m.id}/><label>{m.provider} #{m.id} <select name="owner" defaultValue={m.owner??"legacy"}><option value="legacy">Existing settlement</option><option value="main">Main ISP merchant · credit retail margin</option><option value="local">Branch / POP merchant · debit wholesale</option></select></label>{m.pop_id===null&&data.pops.filter(p=>p.branch_id===null).map(p=><label key={p.id}><input type="checkbox" name="direct_pop" value={p.id} defaultChecked={m.direct_pops?.split(",").includes(String(p.id))??false}/>Direct POP · {p.name}</label>)}<button name="intent" value="tariff-merchant">Save merchant flow</button></Form>)}</details></section>);
}
