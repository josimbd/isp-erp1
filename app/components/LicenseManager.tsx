import {useEffect, useRef, useState, type FormEvent} from "react";
import {Link} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {UnifiedSearchBar} from "./UnifiedSearchBar";

import {moduleKeys} from "../config/modules.registry";
import {moduleNames} from "../config/module-names";
import type {LicenseSummary as License} from "../lib/commercial-license-registry.server";

type Editor={action:"create"}|{action:"update"|"rotate";license:License};
type KeyReceipt={domain:string;key:string};
const endpoint="/api/license/manage";
const options={credentials:"same-origin",mode:"same-origin",cache:"no-store",redirect:"error"} as const;
const slug=(domain:string)=>domain.trim().toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,63).replace(/^-+|-+$/g,"");
const todayInDhaka=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Dhaka"}).format(new Date());

// Fetch on the authorized page only. Newly issued keys never enter loader data,
// query strings, the license list or persistent browser storage.
export function LicenseManager(){
  const {language,t}=useUiLanguage(),bn=language==="bn";
  const [licenses,setLicenses]=useState<License[]>([]);
  const [query,setQuery]=useState("");
  const [reload,setReload]=useState(0);
  const [loading,setLoading]=useState(true);
  const [loadError,setLoadError]=useState(false);
  const [limitsReady,setLimitsReady]=useState(false);
  const [allModules,setAllModules]=useState(true);
  const [editing,setEditing]=useState<Editor|null>(null);
  const [receipt,setReceipt]=useState<KeyReceipt|null>(null);
  const [copy,setCopy]=useState<"copied"|"manual"|null>(null);
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState("");
  const modal=useRef<HTMLDialogElement>(null);
  const secretField=useRef<HTMLInputElement>(null);
  const [revealed,setRevealed]=useState(false);
  const today=todayInDhaka();
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      setLoading(true);setLoadError(false);
      const list:License[]=[];
      let cursor="",ready=false;
      do {
        const response=await fetch(endpoint+(cursor?"?after="+encodeURIComponent(cursor):""),{...options,signal:controller.signal});
        if(!response.ok)throw Error();
        const body=await response.json() as {success:boolean;licenses:License[];nextCursor?:string|null;limitsReady?:boolean};
        if(!body.success||!Array.isArray(body.licenses))throw Error();
        list.push(...body.licenses);ready=body.limitsReady===true;
        if(body.nextCursor&&(!body.licenses.length||body.nextCursor<=cursor))throw Error();
        cursor=body.nextCursor||"";
      } while(cursor);
      if(!controller.signal.aborted){setLicenses(list);setLimitsReady(ready);}
    }
    load().catch(()=>{
      if(!controller.signal.aborted){setLoadError(true);setLicenses([]);}
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[reload]);

  const open=Boolean(editing||receipt);
  useEffect(()=>{
    if(!open)return;
    const dialog=modal.current!;
    dialog.showModal();
    const forget=()=>{setReceipt(null);setEditing(null);setCopy(null);setRevealed(false);};
    window.addEventListener("pagehide",forget);
    return ()=>{dialog.close();window.removeEventListener("pagehide",forget);};
  },[open]);

  function close(){
    if(saving)return;
    setEditing(null);setReceipt(null);setError("");setCopy(null);setRevealed(false);
  }
  function start(editor:Editor){
    setNotice("");setError("");setAllModules(editor.action==="create"||!editor.license.modules);setEditing(editor);
  }
  async function copyKey(){
    if(!receipt)return;
    try{await navigator.clipboard.writeText(receipt.key);setCopy("copied");}
    catch{setRevealed(true);setCopy("manual");secretField.current?.select();}
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!editing||saving)return;
    const fields=new FormData(event.currentTarget);
    const {action}=editing;
    const current=editing.action==="create"?null:editing.license;
    const input=action==="rotate"?{action,domain:current!.domain,revision:current!.revision}:{
      action,domain:current?.domain||String(fields.get("domain")).trim().toLowerCase(),
      customerName:String(fields.get("customerName")).trim(),expiryDate:fields.get("expiryDate"),
      status:fields.get("status"),revision:current?.revision,
      ...(limitsReady?{tenantId:String(fields.get("tenantId")).trim().toLowerCase(),
        modules:allModules?null:["dashboard",...fields.getAll("module")],clientLimit:Number(fields.get("clientLimit"))||null}:{})
    };
    setError("");setSaving(true);
    try{
      const response=await fetch(endpoint,{...options,method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
      if(response.status===403||response.status===401){
        setEditing(null);setLoadError(true);setLicenses([]);return;
      }
      if(response.status===409){
        setError(action==="create"
          ?(bn?"এই ডোমেইনের লাইসেন্স আগে থেকেই আছে।":"A license already exists for this domain.")
          :(bn?"অন্য কেউ এই লাইসেন্স বদলেছেন। বন্ধ করে আবার খুলুন।":"This license changed. Close and reopen it to edit the latest version."));
        setReload(n=>n+1);return;
      }
      if(response.status===400||response.status===422){
        setError(bn?"নাম, ডোমেইন, মেয়াদ, Tenant ID ও ক্লায়েন্ট সীমা মিলিয়ে দেখুন।":"Check the name, domain, expiry date, tenant ID and client limit.");return;
      }
      if(!response.ok)throw Error();
      const result=await response.json() as {success:boolean;license:License;licenseKey?:string};
      if(!result.success||!result.license||!result.license.revision)throw Error();
      const row=result.license;
      setLicenses(list=>[row,...list.filter(x=>x.domain!==row.domain)]);
      setQuery("");
      if(action!=="update"){
        if(!result.licenseKey)throw Error();
        setReceipt({domain:row.domain,key:result.licenseKey});
      }else setNotice(row.domain+" · "+(bn?"পরিবর্তন সেভ হয়েছে।":"Changes saved."));
      setEditing(null);
    }catch{
      setError(bn?"পরিবর্তন নিশ্চিত করা যায়নি। আবার চেষ্টা করার আগে তালিকা রিফ্রেশ করুন।":"Could not confirm the change. Refresh the list before retrying.");
    }finally{setSaving(false);}
  }

  const rows=licenses.filter(row=>(row.domain+" "+row.customerName).toLowerCase().includes(query.trim().toLowerCase()));
  const selected=editing&&editing.action!=="create"?editing.license:null;
  const rotate=editing?.action==="rotate";
  const heading=bn?"লাইসেন্স ম্যানেজার":"License Manager";
  const add=bn?"নতুন লাইসেন্স":"New license",edit=bn?"সম্পাদনা":"Edit",replace=bn?"কী বদলান":"Rotate key";
  const name=bn?"গ্রাহকের নাম":"Customer name",host=bn?"ডোমেইন":"Domain";
  const expiry=bn?"মেয়াদ শেষের তারিখ":"Expiry date",state=bn?"অবস্থা":"Status";
  const active=bn?"সক্রিয়":"Active",suspended=bn?"স্থগিত":"Suspended";
  const refresh=bn?"রিফ্রেশ":"Refresh",code=bn?"লাইসেন্স কী":"License key";
  const everyModule=bn?"সব মডিউল":"All modules";
  const limitsOf=(row:License)=>row.tenantId?[row.tenantId,
    row.modules?(bn?`${row.modules.length}টি মডিউল`:`${row.modules.length} modules`):everyModule,
    row.clientLimit?(bn?`সর্বোচ্চ ${row.clientLimit} ক্লায়েন্ট`:`Up to ${row.clientLimit} clients`):(bn?"ক্লায়েন্ট সীমা নেই":"No client limit")].join(" · ")
    :(bn?"Tenant ID দেওয়া হয়নি":"No tenant ID set");

  return <section className="license-manager" id="license-manager" aria-labelledby="license-title">
    <nav aria-label={t("Settings")}>
      <Link to="/system-hub?section=overview">{bn?"সিস্টেম হাব":"System Hub"}</Link><span aria-hidden="true"> / </span>{heading}
    </nav>
    <header>
      <h1 id="license-title">{heading}</h1>
      <button type="button" className="license-primary" disabled={loading||loadError} onClick={()=>start({action:"create"})}>{add}</button>
    </header>
    <p id="license-lock-policy">{bn?"মেয়াদ শেষ হলে সফটওয়্যার স্বয়ংক্রিয়ভাবে লক হবে। এখনই লক করতে স্থগিত নির্বাচন করুন। পুনরায় চালু করতে বৈধ মেয়াদ ও সক্রিয় অবস্থা লাগবে।":"Access locks automatically after expiry. Select Suspended to lock early. Restoring access requires Active status and a valid expiry date."}</p>
    <div className="license-tools">
      <UnifiedSearchBar value={query} onQuery={setQuery} placeholder={bn?"গ্রাহক বা ডোমেইন খুঁজুন":"Search customers or domains"}/>
      <button type="button" disabled={loading} onClick={()=>{setNotice("");setReload(n=>n+1);}}>{refresh}</button>
    </div>
    {notice&&<p role="status">{notice}</p>}
    {loading?<p role="status">{bn?"লাইসেন্স লোড হচ্ছে…":"Loading licenses…"}</p>
    :loadError?<p role="alert">{bn?"লাইসেন্স লোড করা যায়নি। অনুমতি ও সংযোগ যাচাই করে রিফ্রেশ করুন।":"Could not load licenses. Check your access and connection, then refresh."}</p>
    :!rows.length?<p role="status">{licenses.length?(bn?"মিল পাওয়া যায়নি।":"No matching licenses."):(bn?"এখনো কোনো লাইসেন্স তৈরি হয়নি।":"No licenses issued yet.")}</p>
    :<ul className="license-list" aria-label={heading}>
      {rows.map(row=>{
        const expired=row.expiryDate<today;
        return <li key={row.domain}>
          <div><strong>{row.customerName}</strong><bdi dir="ltr">{row.domain}</bdi>
            {limitsReady&&<small className="license-limits">{limitsOf(row)}</small>}</div>
          <div><small>{expiry}</small><time dateTime={row.expiryDate}>{row.expiryDate}</time></div>
          <span className="license-state" data-state={row.status==="suspended"?"suspended":expired?"expired":"active"}>
            {row.status==="suspended"?suspended:expired?(bn?"মেয়াদ শেষ":"Expired"):active}
          </span>
          <div className="license-actions">
            <button type="button" onClick={()=>start({action:"update",license:row})}>{edit}</button>
            <button type="button" onClick={()=>start({action:"rotate",license:row})}>{replace}</button>
          </div>
        </li>;
      })}
    </ul>}
    <dialog ref={modal} aria-labelledby="license-dialog-title" onCancel={event=>{event.preventDefault();close();}}>
      {receipt?<div className="license-receipt">
        <h2 id="license-dialog-title">{code}</h2>
        <strong dir="ltr">{receipt.domain}</strong>
        <p>{bn?"এখনই কী কপি করে নিরাপদে রাখুন। বন্ধ করলে এটি আর দেখা যাবে না।":"Copy the key now and store it securely. You cannot view it again after closing."}</p>
        <input ref={secretField} aria-label={code} type={revealed?"text":"password"} autoComplete="off" readOnly dir="ltr" value={receipt.key} onFocus={e=>e.currentTarget.select()}/>
        <div className="license-actions">
          <button type="button" onClick={()=>setRevealed(v=>!v)}>{revealed?(bn?"লুকান":"Hide"):(bn?"দেখুন":"Reveal")}</button>
          <button type="button" className="license-primary" onClick={copyKey}>{bn?"কপি করুন":"Copy key"}</button>
          <button type="button" onClick={close}>{bn?"বন্ধ করুন":"Close"}</button>
        </div>
        {copy&&<p role="status">{copy==="copied"?(bn?"কী কপি হয়েছে।":"Key copied."):(bn?"নির্বাচিত কী নিজে কপি করুন।":"Copy the selected key manually.")}</p>}
      </div>:editing&&<form onSubmit={submit} autoComplete="off">
        <h2 id="license-dialog-title">{rotate?replace:selected?(bn?"লাইসেন্স সম্পাদনা":"Edit license"):add}</h2>
        {rotate?<><strong dir="ltr">{selected!.domain}</strong><p>{bn?"নতুন কী তৈরি করলে পুরোনো কী বাতিল হবে। গ্রাহককে নতুন কী দিয়ে আবার অ্যাক্টিভ করতে হবে।":"Replacing the key invalidates the old one. The customer must reactivate with the new key."}</p></>:<>
          <label>{name}<input name="customerName" maxLength={160} defaultValue={selected?.customerName} required pattern=".*\S.*" dir="auto"/></label>
          <label>{host}<input name="domain" onBlur={event=>{
              const tenant=event.currentTarget.form!.elements.namedItem("tenantId") as HTMLInputElement|null;
              if(tenant&&!tenant.value)tenant.value=slug(event.currentTarget.value);
            }} dir="ltr" maxLength={253} autoCapitalize="none" spellCheck={false} defaultValue={selected?.domain} readOnly={Boolean(selected)} placeholder="client.example.com" required/></label>
          <label>{expiry}<input aria-describedby="license-lock-policy" name="expiryDate" type="date" defaultValue={selected?.expiryDate} min={selected?undefined:today} required/>
            <small>{bn?"বাংলাদেশ সময় ওই দিন শেষ হওয়া পর্যন্ত কার্যকর।":"Valid through the selected day in Bangladesh time."}</small></label>
          <label>{state}<select aria-describedby="license-lock-policy" name="status" defaultValue={selected?.status??"active"}>
            <option value="active">{active}</option><option value="suspended">{suspended}</option>
          </select></label>
          {limitsReady?<>
            <label>Tenant ID<input name="tenantId" dir="ltr" maxLength={63} autoCapitalize="none" spellCheck={false} pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?" placeholder="client-isp" defaultValue={selected?.tenantId??""} readOnly={Boolean(selected?.tenantId)} required/>
              <small>{bn?"এই ISP-এর আলাদা আইডি। সেভ করার পরে বদলানো যাবে না।":"The ID of this ISP. It cannot change after saving."}</small></label>
            <label>{bn?"ক্লায়েন্ট সীমা":"Client limit"}<input name="clientLimit" type="number" inputMode="numeric" min={1} max={1000000} step={1} defaultValue={selected?.clientLimit??""} placeholder={bn?"সীমা নেই":"No limit"}/>
              <small>{bn?"সীমা পূর্ণ হলে শুধু নতুন ক্লায়েন্ট যোগ বন্ধ থাকবে।":"At the limit, only adding new clients stops."}</small></label>
            <fieldset>
              <legend>{bn?"অনুমোদিত মডিউল":"Allowed modules"}</legend>
              <div className="license-modules">{[true,false].map(all=><label key={String(all)}>
                <input type="radio" name="moduleMode" checked={allModules===all} onChange={()=>setAllModules(all)}/>{all?everyModule:(bn?"শুধু বাছাই করা":"Only selected")}</label>)}</div>
              {!allModules&&<div className="license-modules">{moduleKeys.map(key=><label key={key}>
                <input type="checkbox" name="module" value={key} disabled={key==="dashboard"} defaultChecked={(selected?.modules??moduleKeys).includes(key)}/>{moduleNames[key][bn?1:0]}</label>)}</div>}
            </fieldset>
          </>:<small>{bn?"ডাটাবেস আপডেটের পরে এখানে Tenant ID, মডিউল ও ক্লায়েন্ট সীমা দেওয়া যাবে।":"Tenant ID, module and client limits can be set here after the database update."}</small>}
        </>}
        {error&&<p role="alert">{error}</p>}
        <div className="license-actions">
          <button type="button" onClick={close} disabled={saving}>{t("Cancel")}</button>
          <button type="submit" className="license-primary" disabled={saving}>{saving?(bn?"সেভ হচ্ছে…":"Saving…"):rotate?(bn?"নতুন কী তৈরি করুন":"Replace key"):selected?t("Save"):(bn?"কী তৈরি করুন":"Generate key")}</button>
        </div>
      </form>}
    </dialog>
  </section>;
}
