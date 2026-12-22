import {useUiLanguage} from "../lib/use-ui-language";
import {CollectorPresetSelect} from "./CollectorPresetSelect";
import type {CollectorPreset} from "../lib/collector-profiles";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {fields,oltTypeTemplates,type Category,type Device,type Inventory,type Profile} from "../lib/olt-switch";
export type MibVendor={profile_key:string;label:string;template_key:string|null;notes:string;preset:number;profile:Profile};
type ManagedDevice=Device&{vendor_profile_key?:string|null};
export function readMappings(form:FormData):Profile{
 const str=(key:string)=>String(form.get(key)??"").trim(),profile:Profile={};
 for(const key of Object.keys(fields) as (keyof Profile)[]){
   const oid=str(key+".oid");if(!oid)continue;
   const scale=str(key+".scale"),values:Record<string,string>={};
   for(const pair of str(key+".values").split(",").filter(v=>v.trim())){
     const parts=pair.split("=").map(v=>v.trim());
     if(parts.length!==2||!parts[0]||!parts[1])throw Error("Enter mappings as raw=value.");
     values[parts[0]]=parts[1];
   }
   profile[key]={oid,...(scale?{scale:Number(scale)}:{}),...(Object.keys(values).length?{values}:{})};
 }
 return profile;
}
export function MappingFields({profile={},bn,locked=false}:{profile?:Profile;bn:boolean;locked?:boolean}){
  const {t}=useUiLanguage();
 return <>{(Object.entries(fields) as [keyof Profile,string][]).map(([key,title])=>{
   const field=profile[key];
   return <fieldset key={key}><legend>{t(title)}</legend>
     <label>OID<input readOnly={locked} name={key+".oid"} defaultValue={field?.oid??""}/></label>
     <label>{t("Scale")}<input readOnly={locked} name={key+".scale"} type="number" step="any" defaultValue={field?.scale??""}/></label>
     <label>{bn?"মান ম্যাপিং":"Value mapping"}<input readOnly={locked} name={key+".values"} defaultValue={Object.entries(field?.values??{}).map(([k,v])=>k+"="+v).join(", ")}/></label>
   </fieldset>;
 })}</>;
}
export function VendorProfileForm({catalog,bn,close,save}:{catalog:MibVendor[];bn:boolean;close:()=>void;save:(b:Record<string,unknown>)=>Promise<void>}){
 const modal=useRef<HTMLDialogElement>(null),[key,select]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{const el=modal.current;el?.showModal();return ()=>el?.close()},[]);
 const selected=catalog.find(p=>p.profile_key===key);
 async function submit(e:FormEvent<HTMLFormElement>){
   e.preventDefault();if(busy)return;setBusy(true);setError("");
   try{const f=new FormData(e.currentTarget);await save({label:f.get("label"),template_key:key||null,profile:readMappings(f)})}
   catch(err){setError(err instanceof Error?err.message:"Save failed.");setBusy(false)}
 }
 return <dialog className="os-dialog" ref={modal} aria-labelledby="mib-vendor-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
   <form onSubmit={submit}><header><h2 id="mib-vendor-title">{bn?"ভেন্ডর প্রোফাইল যোগ":"Add Vendor Profile"}</h2></header>
   <fieldset className="os-form" disabled={busy}><label>{bn?"প্রোফাইলের নাম":"Profile name"}<input name="label" required maxLength={100}/></label>
   <label>{bn?"প্রিসেট টেমপ্লেট লোড করুন":"Load Preset Template"}<select value={key} onChange={e=>select(e.target.value)}>
   <option value="">{bn?"খালি প্রোফাইল":"Blank profile"}</option>{catalog.filter(p=>p.preset).map(p=><option key={p.profile_key} value={p.profile_key}>{p.label}</option>)}</select></label>
   {selected?.notes&&<p className="os-wide">{selected.notes}</p>}<MappingFields key={key} bn={bn} profile={selected?.profile}/></fieldset>
   {error&&<p role="alert">{error}</p>}<footer><button type="button" disabled={busy} onClick={close}>{bn?"বাতিল":"Cancel"}</button>
   <button className="os-primary" disabled={busy}>{bn?"প্রোফাইল সংরক্ষণ":"Save Profile"}</button></footer></form></dialog>;
}
export type SavedSnmpTest={access:"private"|"dst_nat";host:string;port:number;sysName:string;sysObject:string};
type Props={fixedCategory?:boolean;catalogEnabled?:boolean;initialCategory?:Category;canConfigureOracle?:boolean;oracle?:import("../lib/olt-switch").InspectorOracle;testLive?:()=>void;testResult?:string|null;readOnlySnmp?:boolean;data:Inventory;device:ManagedDevice|null;catalog?:MibVendor[];enable?:"ro"|"rw";bn:boolean;close:()=>void;save:(body:Record<string,unknown>,test?:SavedSnmpTest)=>Promise<void>};
export function OltSwitchForm({fixedCategory=false,catalogEnabled=false,initialCategory,canConfigureOracle,oracle,testLive,testResult,data,device:d,enable,bn,close,save,catalog=[]}:Props){
  const {t}=useUiLanguage();
 const L=(en:string,b:string)=>bn?b:en,dialog=useRef<HTMLDialogElement>(null);
 const [category,setCategory]=useState<Category>(d?.device_category??initialCategory??data.canAdd[0]),[profileKey,setProfileKey]=useState(d?.vendor_profile_key??"");
 const [dirty,setDirty]=useState(false);
 const [ready,applyReady]=useState<CollectorPreset|null>(null);
 const selected=category==="OLT"?catalog.find(p=>p.profile_key===profileKey):undefined;
 const hasCatalog=category==="OLT"&&catalog.length>0;
 const isOlt=category==="OLT";
 const [access,setAccess]=useState<"private"|"dst_nat">(d?.snmp_access??"private");
 const isPublic=access==="dst_nat";
 const waitingForTypes=isOlt&&catalogEnabled&&!catalog.length;
 const [ro,setRo]=useState(enable==="ro"||(d?!!d.snmp_ro_enabled:isOlt)),[version,setVersion]=useState(d?.snmp_version||"2c"),[branch,setBranch]=useState(String(d?.branch_id??""));
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{const n=dialog.current;n?.showModal();return ()=>n?.close()},[]);
 async function submit(e:FormEvent<HTMLFormElement>){
 e.preventDefault();if(busy)return;const f=new FormData(e.currentTarget),str=(k:string)=>String(f.get(k)??"").trim(),num=(k:string)=>str(k)===""?null:Number(str(k));
 try{const testing=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="save-test";
 const test=testing?{access,host:isPublic?str("host"):str("oracleHost")||str("host"),port:num("port")??161,sysName:str("sysName"),sysObject:str("sysObject")}:undefined;
 if(test&&!d?.enrolled&&(!test.sysName||!test.sysObject))throw Error(L("Enter the verified sysName and sysObjectID before testing.","পরীক্ষার আগে যাচাই করা sysName ও sysObjectID দিন।"));
 if(version==="3"&&["ro"].some(k=>(str(k+"_auth")||str(k+"_priv"))&&!str(k+"_user")))throw Error(L("Enter the username with the new SNMPv3 passwords.","নতুন SNMPv3 পাসওয়ার্ডের সঙ্গে ব্যবহারকারীর নাম দিন।"));
 const profile=ready?.mappings??selected?.profile??readMappings(f);
 const credential=(key:string)=>version==="2c"?f.get(key+"_community")||undefined:str(key+"_user")?{user:str(key+"_user"),auth:f.get(key+"_auth"),priv:f.get(key+"_priv"),authProtocol:str(key+"_ap"),privProtocol:str(key+"_pp")}:undefined;
 setBusy(true);setError("");
 await save({revision:d?.revision,name:str("name")||(isOlt?str("host"):""),device_category:category,host:str("host"),branch_id:num("branch"),pop_id:num("pop"),
 snmp_access:access,snmp_version:version,snmp_port:num("port"),polling_interval_sec:num("interval"),high_temp_c:num("temperature"),rx_warning_dbm:num("warn"),rx_critical_dbm:num("critical"),snmp_ro_enabled:ro,snmp_rw_enabled:!!d?.snmp_rw_enabled,
 ro_credential:ro||isOlt?credential("ro"):undefined,profile,...(hasCatalog?{vendor_profile_key:selected?.profile_key??null}:{})},test);
 }catch(err){setError(err instanceof Error?err.message:L("Save failed.","সেভ হয়নি।"));setBusy(false)}
 }
 const numeric=(name:string,label:string,v:number|null|undefined,required=false,step="1")=><label key={name+String(v)}>{label}<input name={name} type="number" step={step} defaultValue={v??""} required={required}/></label>;
 const credentials=(key:"ro",on:boolean)=>!on&&!(isOlt&&version==="2c")?null:version==="2c"?<label>{isOlt?L("Community","কমিউনিটি"):L("Read Community","রিড কমিউনিটি")}<input name={key+"_community"} type="password" autoComplete="new-password" required={on&&(!d||d.snmp_version!==version)} placeholder={d?L("Leave blank to keep","রাখতে খালি রাখুন"):""}/></label>:
 <fieldset><legend>SNMPv3 {key.toUpperCase()} · authPriv</legend><label>{t("USM username")}<input name={key+"_user"} required={on&&(!d||d.snmp_version!==version)}/></label><label>{t("Auth protocol")}<select name={key+"_ap"}>{["SHA-256","SHA","SHA-512","MD5"].map(v=><option key={v}>{v}</option>)}</select></label><label>{t("Auth passphrase")}<input type="password" autoComplete="new-password" name={key+"_auth"} required={on&&(!d||d.snmp_version!==version)}/></label><label>{t("Privacy protocol")}<select name={key+"_pp"}>{["AES","AES-256","DES"].map(v=><option key={v}>{v}</option>)}</select></label><label>{t("Privacy passphrase")}<input type="password" autoComplete="new-password" name={key+"_priv"} required={on&&(!d||d.snmp_version!==version)}/></label></fieldset>;
 return <dialog ref={dialog} className="os-dialog" aria-labelledby="os-form-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}><form onChange={()=>setDirty(true)} onSubmit={submit}><header><h2 id="os-form-title">{isOlt?(d?L("Edit OLT Manage","OLT এডিট"):L("Add OLT Manage","OLT যোগ")):d?L("Edit Device","ডিভাইস এডিট"):L("Add Device","ডিভাইস যোগ")}</h2><button type="button" disabled={busy} onClick={close} aria-label={L("Close","বন্ধ")}>×</button></header>
 <fieldset disabled={busy} className="os-form" data-section-key="snmp-device-settings">
 {!d&&!fixedCategory&&data.canAdd.length>1&&<label>{L("Device category","ডিভাইসের ধরন")}<select name="category" value={category} onChange={e=>{const next=e.target.value as Category;setCategory(next);setAccess("private");setVersion("2c");setRo(next==="OLT");applyReady(null);setProfileKey("");}}>
 {data.canAdd.map(c=><option key={c}>{c}</option>)}</select></label>}
 <label>{isOlt?L("IP Address *","আইপি ঠিকানা *"):L("Host / IP","হোস্ট / আইপি")}<input name="host" defaultValue={d?.host} required/></label>
 {(version==="2c"||isPublic||category==="ROUTER")&&credentials("ro",ro)}
 <label>{isOlt?L("OLT Name","OLT নাম"):L("Device name","ডিভাইসের নাম")}<input name="name" defaultValue={d?.name} required={!isOlt} maxLength={140}/></label>
 {hasCatalog&&<label>{L("OLT Type","OLT ধরন")}{(!d||d.vendor_profile_key)?" *":""}<select name="olt_type" required={!d||!!d.vendor_profile_key} value={profileKey} onChange={e=>{applyReady(null);setProfileKey(e.target.value);}}>
 <option value="">{d?L("Existing device mappings","বর্তমান ডিভাইস ম্যাপিং"):L("Select","নির্বাচন করুন")}</option>
 {Object.keys(oltTypeTemplates).filter(key=>catalog.some(p=>p.profile_key===key)).map(key=><option key={key} value={key}>{key}</option>)}
 {catalog.filter(p=>!Object.hasOwn(oltTypeTemplates,p.profile_key)).map(p=><option key={p.profile_key} value={p.profile_key}>{p.label}</option>)}
 <option value="@manual">{L("Manual mappings","নিজস্ব ম্যাপিং")}</option>
 {ready&&<option value="@collector">{ready.name}</option>}
 </select></label>}
 <label className="os-check"><input type="checkbox" name="polling" checked={ro} onChange={e=>setRo(e.target.checked)}/>{isOlt?L("Is Active","সক্রিয়"):L("Enable SNMP polling (read-only)","SNMP পোলিং চালু (রিড-অনলি)")}</label>
 </fieldset><details className="os-wide" data-section-key="snmp-device-advanced"><summary>{L("Advanced settings","অতিরিক্ত সেটিংস")}</summary><fieldset className="os-form" disabled={busy}>
 {!d&&<CollectorPresetSelect key={category} driver={category} apply={p=>{applyReady(p);setProfileKey("@collector");setRo(true);}}/>}
 {selected?.notes&&<p className="os-wide">{selected.notes}</p>}
 <label>{L("Branch","ব্রাঞ্চ")}<select name="branch" value={branch} onChange={e=>setBranch(e.target.value)}><option value="">—</option>{data.branches.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
 <label>POP<select key={branch} name="pop" defaultValue={String(d?.branch_id??"")===branch?d?.pop_id??"":""}><option value="">—</option>{data.pops.filter(x=>String(x.branch_id??"")===branch).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
 {category!=="ROUTER"&&<label>{L("SNMP connection path","SNMP সংযোগপথ")}<select name="snmp_access" value={access} disabled={!!d?.snmp_rw_enabled} onChange={e=>{
   const next=e.target.value==="dst_nat"?"dst_nat":"private";
   setAccess(next);setVersion(next==="dst_nat"?"3":d?.snmp_access!=="dst_nat"&&d?.snmp_version==="3"?"3":"2c");if(next==="dst_nat")setRo(true)
 }}>
 <option value="private">{L("Management LAN / VPN","ম্যানেজমেন্ট LAN / VPN")}</option>
 <option value="dst_nat">{L("Public DST NAT / SNMPv3 authPriv","পাবলিক DST NAT / SNMPv3 authPriv")}</option></select></label>}
 {category==="ROUTER"&&<label>{L("SNMP version","SNMP সংস্করণ")}<select name="snmp_version" disabled={!!d?.snmp_rw_enabled} value={version} onChange={e=>setVersion(e.target.value)}><option value="2c">v2c</option><option value="3">v3 authPriv</option></select></label>}
 {numeric("port",isPublic?L("Custom UDP port","কাস্টম UDP পোর্ট"):L("SNMP port","SNMP পোর্ট"),d?.snmp_port??ready?.port??161,ro)}{numeric("interval",L("Polling interval (seconds)","পোলিং বিরতি (সেকেন্ড)"),d?.polling_interval_sec??ready?.interval??60,ro)}
 {numeric("temperature",L("High temperature (°C)","উচ্চ তাপমাত্রা (°C)"),d?.high_temp_c,false,"any")}{numeric("warn",L("Warning Rx (dBm)","সতর্কতা Rx (dBm)"),d?.rx_warning_dbm,false,"any")}{numeric("critical",L("Critical Rx (dBm)","সংকটজনক Rx (dBm)"),d?.rx_critical_dbm,false,"any")}
 <details className="os-wide"><summary>{L("Vendor OID mappings","ভেন্ডর OID ম্যাপিং")}</summary><p>{L("Enter numeric OIDs. For tables, use the column OID without an instance. Map device codes to up/down, online/offline/los/dyinggasp or pon/interface/uplink.","সংখ্যায় OID দিন। টেবিলের জন্য ইনস্ট্যান্স ছাড়া কলাম OID দিন। স্ট্যাটাস বা পোর্টের ধরন ম্যাপ করুন।")}</p>
 <MappingFields key={ready?JSON.stringify(ready.mappings):selected?.profile_key??"manual"} bn={bn} profile={ready?.mappings??selected?.profile??d?.profile} locked={!!ready||!!selected}/></details></fieldset>
 {canConfigureOracle&&!d?.enrolled&&ro&&category!=="ROUTER"&&<fieldset data-section-key="snmp-test-identity"><legend>{L("Oracle live test","Oracle লাইভ পরীক্ষা")}</legend>
 {!isPublic&&<label>{L("Management IPv4 over LAN/VPN","LAN/VPN দিয়ে ম্যানেজমেন্ট IPv4")}<input name="oracleHost" defaultValue={oracle?.host||""} placeholder={L("Use device host","ডিভাইসের হোস্ট ব্যবহার করুন")}/></label>}
 <label>sysName<input name="sysName" defaultValue={oracle?.sysName} maxLength={255}/></label>
 <label>sysObjectID<input name="sysObject" defaultValue={oracle?.sysObject} maxLength={128}/></label></fieldset>}
 </details>
 {testLive&&<><button type="button" disabled={busy||dirty} onClick={testLive}>{L("Test Live SNMP","লাইভ SNMP পরীক্ষা")}</button>{dirty&&<small>{L("Save changes before testing.","পরীক্ষার আগে পরিবর্তন সেভ করুন।")}</small>}{testResult&&<p role="status">{testResult}</p>}</>}{error&&<p role="alert">{error}</p>}<footer><button type="button" disabled={busy} onClick={close}>{L("Cancel","বাতিল")}</button><button className="os-primary" disabled={busy||waitingForTypes}>{L("Save Device","ডিভাইস সেভ")}</button>{ro&&category!=="ROUTER"&&(canConfigureOracle||d?.enrolled)&&<button value="save-test" disabled={busy||waitingForTypes} data-menu-key="save-test-live-snmp">{L("Save & Test Live SNMP","সেভ ও লাইভ SNMP পরীক্ষা")}</button>}</footer></form></dialog>;
}
