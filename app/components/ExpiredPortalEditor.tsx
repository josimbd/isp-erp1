import {useState} from "react";
import {ExpiryDesigner} from "./ExpiryDesigner";
import {newDesign} from "../lib/expiry-design";
import {Form,Link,useNavigation} from "react-router";
import type {editorData} from "../lib/expired-portal-admin.server";
import {customerFields,fieldLabels,kinds,newBlock,type Block,type PortalLink,type Identity} from "../lib/expired-portal";
import {ExpiredPortal} from "./ExpiredPortal";
import "./expired-portal.css";
type Editor=Awaited<ReturnType<typeof editorData>>&{lookup:boolean};
const captions:Record<keyof Identity,string>={name:"ISP name",tagline:"Tagline",logo:"Logo URL or uploaded asset",favicon:"Favicon URL or uploaded asset",primary:"Primary brand color",secondary:"Secondary brand color",helplines:"Support numbers",domain:"Provisioned domain or subdomain"};
function ordered<T>(rows:T[],index:number,move:number){
  const next=[...rows];const [current]=next.splice(index,1);next.splice(index+move,0,current);return next;
}
function RowTools({index,total,swap,remove}:{index:number;total:number;swap:(d:number)=>void;remove:()=>void}){
  return <div>{index>0&&<button type="button" onClick={()=>swap(-1)}>Up</button>}{index+1<total&&<button type="button" onClick={()=>swap(1)}>Down</button>}<button type="button" onClick={remove}>Remove</button></div>;
}
export function ExpiredPortalEditor({data}:{data:Editor}){
  const navigation=useNavigation();
  const [t,set]=useState(()=>data.revision?data.template:{...data.template,design:newDesign(),blocks:data.template.blocks.map(b=>b.kind==="info"?{...b,fields:["client","package","expiry","due"] as Block["fields"]}:b)}),[kind,setKind]=useState<Block["kind"]>("notice"),[error,setError]=useState(""),[uploading,setUploading]=useState(false);
  const scoped=data.scope!=="tenant",visible=!scoped||t.enabled&&t.branding;
  const identity=(k:keyof Identity,v:string)=>set(t=>({...t,identity:{...t.identity,[k]:v}}));
  const block=(id:string,patch:Partial<Block>)=>set(t=>({...t,blocks:t.blocks.map(b=>b.id===id?{...b,...patch}:b)}));
  const link=(id:string,patch:Partial<PortalLink>)=>set(t=>({...t,links:t.links.map(l=>l.id===id?{...l,...patch}:l)}));
  async function upload(k:"logo"|"favicon",file?:File){
    if(!file)return;setUploading(true);setError("");
    try{const form=new FormData();form.set("file",file);form.set("purpose",k);
      const result=await fetch("/api/ui-settings/assets",{method:"POST",body:form});if(!result.ok)throw Error("Upload failed ("+result.status+")");
      const {asset}=await result.json() as {asset:string};identity(k,"/ui-assets/"+asset);
    }catch(e){setError(String(e))}finally{setUploading(false)}
  }
  return <section className="expired-editor" data-menu-key="expired-portal-builder"><h2>ডিজাইন ও লেখা</h2>
    {data.global&&(scoped||t.overrides)&&<nav aria-label="Portal scope"><Link to="?scope=tenant">Main ISP</Link>{data.choices.map(c=><Link key={c.key} to={"?scope="+c.key}> · {c.key.split(":")[0]} / {c.name}</Link>)}</nav>}
    <Form method="post"><input type="hidden" name="op" value="template"/><input type="hidden" name="scope" value={data.scope}/><input type="hidden" name="revision" value={data.revision}/><input type="hidden" name="template" value={JSON.stringify(t)}/>
    {scoped?<><label><input type="checkbox" checked={t.enabled} onChange={e=>set({...t,enabled:e.target.checked})}/>Enable this portal override</label>{t.enabled&&<label><input type="checkbox" checked={t.branding} onChange={e=>set({...t,branding:e.target.checked})}/>Use scoped branding</label>}</>:<label><input type="checkbox" checked={t.overrides} onChange={e=>set({...t,overrides:e.target.checked})}/>Allow POP and reseller overrides</label>}
    {visible&&<>
    {t.design?<ExpiryDesigner template={t} update={set} lookup={data.lookup}/>:<button type="button" onClick={()=>set({...t,design:newDesign()})}>থিম ও বাংলা মেসেজ যোগ করুন</button>}
    <details open={!t.design}><summary>অতিরিক্ত সেটিংস · Branding, blocks & links</summary><fieldset><legend>Portal identity</legend><div className="expired-grid">{(Object.keys(captions) as (keyof Identity)[]).map(k=><div key={k}><label>{captions[k]}<input value={t.identity[k]} onChange={e=>identity(k,e.target.value)}/></label>{(k==="logo"||k==="favicon")&&<label>Upload {k}<input type="file" accept="image/png,image/jpeg,image/webp,image/x-icon" onChange={e=>void upload(k,e.target.files?.[0])}/></label>}</div>)}</div></fieldset>
    <h3>Portal blocks</h3>{t.blocks.map((b,i)=><fieldset key={b.id}><legend>{b.kind}</legend><label><input type="checkbox" checked={b.enabled} onChange={e=>block(b.id,{enabled:e.target.checked})}/>Show block</label>
    {b.enabled&&<><label>English title or notice<input value={b.en} onChange={e=>block(b.id,{en:e.target.value})}/></label><label>বাংলা শিরোনাম বা নোটিশ<input value={b.bn} onChange={e=>block(b.id,{bn:e.target.value})}/></label>
    {b.kind==="notice"&&<><label>Banner style<select value={b.style} onChange={e=>block(b.id,{style:e.target.value as Block["style"]})}>{["info","warning","critical"].map(s=><option key={s}>{s}</option>)}</select></label><label><input type="checkbox" checked={b.shared} onChange={e=>block(b.id,{shared:e.target.checked})}/>Publish notice to all audiences</label></>}
    {b.kind==="info"&&customerFields.map(f=><label key={f}><input type="checkbox" checked={b.fields.includes(f)} onChange={e=>block(b.id,{fields:e.target.checked?[...b.fields,f]:b.fields.filter(v=>v!==f)})}/>{fieldLabels[f]}</label>)}
    {b.kind==="grace"&&<label>Grace duration in hours (24 per day)<input type="number" min="1" max="720" value={b.hours} onChange={e=>block(b.id,{hours:Number(e.target.value)})}/></label>}
    {["gateway","voucher"].includes(b.kind)&&<label>{b.kind==="voucher"?"Discount code":"Approved provider ID (empty for all)"}<input value={b.provider} onChange={e=>block(b.id,{provider:e.target.value.toUpperCase()})}/></label>}
    {["manual","voucher"].includes(b.kind)&&<label>{b.kind==="voucher"?"Discount amount":"Manual payment number"}<input value={b.value} onChange={e=>block(b.id,{value:e.target.value})}/></label>}</>}
    <RowTools index={i} total={t.blocks.length} swap={d=>set({...t,blocks:ordered(t.blocks,i,d)})} remove={()=>set({...t,blocks:t.blocks.filter(x=>x.id!==b.id)})}/></fieldset>)}
    <div><label>Block type<select value={kind} onChange={e=>setKind(e.target.value as Block["kind"])}>{kinds.map(k=><option key={k}>{k}</option>)}</select></label><button type="button" onClick={()=>set({...t,blocks:[...t.blocks,newBlock(kind,crypto.randomUUID())]})}>Add block</button></div>
    <h3>Custom links</h3>{t.links.map((l,i)=><fieldset key={l.id}><label><input type="checkbox" checked={l.enabled} onChange={e=>link(l.id,{enabled:e.target.checked})}/>Show link</label>{l.enabled&&<><label>Button label<input value={l.label} onChange={e=>link(l.id,{label:e.target.value})}/></label><label>HTTPS URL<input type="url" value={l.url} onChange={e=>link(l.id,{url:e.target.value})}/></label><label><input type="checkbox" checked={l.shared} onChange={e=>link(l.id,{shared:e.target.checked})}/>Publish to all audiences</label></>}<RowTools index={i} total={t.links.length} swap={d=>set({...t,links:ordered(t.links,i,d)})} remove={()=>set({...t,links:t.links.filter(x=>x.id!==l.id)})}/></fieldset>)}
    <button type="button" onClick={()=>set({...t,links:[...t.links,{id:crypto.randomUUID(),enabled:true,shared:false,url:"",label:""}],blocks:t.blocks.some(b=>b.kind==="links")?t.blocks:[...t.blocks,newBlock("links",crypto.randomUUID())]})}>Add custom link / button</button>
    </details>{!t.design&&<><h3>Local preview</h3><ExpiredPortal preview portal={{identity:t.identity,blocks:t.blocks.filter(b=>b.enabled).map(b=>({...b,items:b.kind==="info"?b.fields.map(f=>({label:fieldLabels[f],value:"—"})):undefined,text:b.kind==="manual"?b.value:undefined,links:b.kind==="links"?t.links.filter(l=>l.enabled).map(l=>({label:l.label,url:"#"})):undefined}))}}/></>}</>}
    {error&&<p role="alert">{error}</p>}<button className="ep-save" disabled={uploading||navigation.state!=="idle"}>{navigation.state==="submitting"?"সংরক্ষণ হচ্ছে…":"Save · Publish portal settings"}</button></Form>
    {data.global&&visible&&data.scope.startsWith("reseller:")&&<Form method="post"><input type="hidden" name="op" value="assign"/><input type="hidden" name="scope" value={data.scope}/><label>Customer code<input name="client" required/></label><button>Assign reseller</button><button name="unlink" value="yes">Remove assignment</button></Form>}
    {data.requests.length>0&&<section><h3>Pending customer requests</h3>{data.requests.map(r=><Form method="post" key={r.id}><input type="hidden" name="op" value="review"/><input type="hidden" name="scope" value={data.scope}/><input type="hidden" name="id" value={r.id}/>{r.client_code} · {r.kind} · {r.reference} <button>Mark reviewed</button></Form>)}</section>}
  </section>;
}
