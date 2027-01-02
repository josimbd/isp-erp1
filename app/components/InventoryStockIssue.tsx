import {useMemo,useState} from "react";
import {Form,useFetcher,useNavigation} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {parseSerialList} from "../lib/inventory-serial-list";
import type {IssueTarget,OpenIssue} from "../lib/inventory-stock-issue.server";
import "./inventory-stock.css";

type Option={id:number;name:string};
type Client=Option&{client_code:string|null};
type Item=Option&{sku:string|null;unit:string;category:string|null};
type Policy={flags:{stockTransfer:boolean;serialTracking:boolean;subscriberDeviceLink:boolean};categories?:{name:string;active:boolean;serialized:boolean}[]};
const labels:Record<IssueTarget,string>={client:"Client",location:"Branch / POP",staff:"Staff"};

export function InventoryStockIssue({action,requestRef,branches,items,staff,open,policy,message}:{action:string;requestRef:string;branches:Option[];items:Item[];staff:Option[];open:OpenIssue[];policy:Policy;message?:string}){
 const {t}=useUiLanguage(),busy=useNavigation().state!=="idle";
 const [kind,setKind]=useState<IssueTarget>("client"),[from,setFrom]=useState(""),[item,setItem]=useState(""),[serials,setSerials]=useState("");
 const [client,setClient]=useState<Client|null>(null),[query,setQuery]=useState("");
 const finder=useFetcher<{clientQuery?:string;clients?:Client[]}>();
 const targets=(["client","location","staff"] as const).filter(k=>k!=="location"||policy.flags.stockTransfer);
 const category=items.find(i=>String(i.id)===item)?.category?.trim().toLowerCase();
 const tracked=policy.flags.serialTracking&&!!policy.categories?.some(c=>c.active&&c.serialized&&c.name.trim().toLowerCase()===category);
 const list=useMemo(()=>parseSerialList(serials),[serials]);
 const matches=finder.data?.clientQuery===query.trim()?finder.data?.clients:undefined;
 return <section className="inv-card" data-section-key="inventory-stock-issue">
  <header><h2>{t("Issue stock")}</h2><p>{t("Hand out devices or materials to a client, branch / POP or staff member. Stock is reduced at once and the history is kept.")}</p></header>
  {message?<p role="status">{t(message)}</p>:null}
  <Form method="post" action={action}>
   <input type="hidden" name="ref" value={requestRef}/><input type="hidden" name="target_kind" value={kind}/>
   <div className="inv-tabs" role="group" aria-label={t("Issue to")}>{targets.map(k=><button key={k} type="button" className="btn-3d" data-variant={kind===k?"plum":"plain"} aria-pressed={kind===k} onClick={()=>setKind(k)}>{t(labels[k])}</button>)}</div>
   <div className="inv-grid">
    <label>{t("From inventory location")}<select name="from" required value={from} onChange={e=>setFrom(e.target.value)}><option value="">{t("Choose location")}</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    {kind==="client"?client?<div className="inv-choice"><span>{t("Client")}</span><strong>{client.name}{client.client_code?" · "+client.client_code:""}</strong><input type="hidden" name="target" value={client.id}/><button type="button" className="btn-3d" data-variant="plain" onClick={()=>setClient(null)}>{t("Change")}</button></div>
      :<label className="inv-find">{t("Client name or code")}<input type="search" value={query} maxLength={80} required autoComplete="off" onChange={e=>{const v=e.target.value;setQuery(v);if(v.trim().length>1)void finder.submit({intent:"issue-client-lookup",query:v},{method:"post",action});}}/>
        {matches?<ul>{matches.map(c=><li key={c.id}><button type="button" onClick={()=>{setClient(c);setQuery("");}}>{c.name}{c.client_code?" · "+c.client_code:""}</button></li>)}{!matches.length?<li>{t("No client found")}</li>:null}</ul>:null}</label>
     :<label key={kind}>{t(labels[kind])}<select name="target" required defaultValue=""><option value="">{t("Choose")}</option>{(kind==="staff"?staff:branches.filter(b=>String(b.id)!==from)).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
    <label>{t("Product")}<select name="item" required value={item} onChange={e=>setItem(e.target.value)}><option value="">{t("Select product")}</option>{items.map(i=><option value={i.id} key={i.id}>{i.name}{i.sku?" · "+i.sku:""}</option>)}</select></label>
    {tracked?null:<label>{t("Quantity")}<input name="quantity" type="number" defaultValue="1" min=".001" max="1000000" step=".001"/></label>}
    {policy.flags.serialTracking&&(tracked||!item)?<label className="inv-wide">{t("Serial / MAC list")}<textarea name="serials" rows={3} required={tracked} value={serials} onChange={e=>setSerials(e.target.value)} placeholder={"SN-0001, AA:BB:CC:DD:EE:01\nSN-0002"}/><small aria-live="polite">{list.error?t(list.error.replace(/ \(line \d+\)$/,""))+(list.error.match(/ \(line \d+\)$/)?.[0]??""):list.units.length+" "+t("devices ready")}</small></label>:null}
    <label className="inv-wide">{t("Note")}<input name="note" maxLength={200}/></label>
   </div>
   <button className="btn-3d" data-variant="plum" name="intent" value="issue-stock" disabled={busy||!!list.error&&tracked||kind==="client"&&!client}>{t("Issue stock")}</button>
  </Form>
  {open.length?<details className="inv-open"><summary>{t("Issued stock not yet returned")} ({open.length})</summary>
   <ul>{open.map(row=><li key={row.issue_id+":"+row.line_no+":"+row.open_milli}><div><strong>{row.item}</strong><small>{[row.serial,row.mac].filter(Boolean).join(" / ")||row.open_milli/1000+" "+row.unit}</small></div>
    <div><strong>{row.target_name}</strong><small>{t(labels[row.target_kind])} · {row.branch} · {row.issued_at.slice(0,10)}</small></div>
    <ReturnForm row={row} action={action} busy={busy}/></li>)}</ul></details>:null}
 </section>;
}

function ReturnForm({row,action,busy}:{row:OpenIssue;action:string;busy:boolean}){
 const {t}=useUiLanguage(),[ref,setRef]=useState("");
 return <Form method="post" action={action} onSubmit={e=>{if(!ref){e.preventDefault();setRef(crypto.randomUUID());}}}>
  <input type="hidden" name="issue" value={row.issue_id}/><input type="hidden" name="line" value={row.line_no}/><input type="hidden" name="ref" value={ref}/>
  {row.serial?<input type="hidden" name="quantity" value="1"/>:<input aria-label={t("Quantity")} name="quantity" type="number" min=".001" max={row.open_milli/1000} step=".001" required defaultValue={row.open_milli/1000}/>}
  <button className="btn-3d" data-variant={ref?"success":"plain"} name="intent" value="return-stock" disabled={busy}>{t(ref?"Confirm return":"Return to stock")}</button>
 </Form>;
}
