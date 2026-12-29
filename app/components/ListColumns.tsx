import {useLocalSettingsControls} from "./StudioWorkspace";
import { Children, cloneElement, isValidElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router";
import { createPortal } from "react-dom";
import { columnNames,rosterActionIds,type ListLayout,type ListName,type ListItem,type Place } from "../lib/list-layout";
import { useUiLanguage } from "../lib/use-ui-language";
import { BillReceiveButton } from "./BillReceiveButton";
import { ApprovedReceiptLink } from "./BillingStatusAction";
import { ClientNetworkDetails } from "./ClientNetworkDetails";
import { BrandIcon } from "./BrandIcon";
import { CustomerBillsPanel } from "./CustomerBillsPanel";
import { CustomerBillingSettings } from "./CustomerBillingSettings";
import { subscribeCustomerUpdates } from "../lib/customer-updates";
import {AutoSyncContext} from "../lib/staff-auto-sync";
import "../styles/client-roster.css";

export type ListView=ListLayout & {canManage:boolean};
export type ListCommands=Record<string,ReactElement<any>|undefined|false>;
export type ListGroup={id:string;label:string;columns:number[];secondary?:number[];labels?:number[]};
const paint=(i:ListItem):CSSProperties=>({color:i.text||undefined,background:i.background||undefined});

export function ListCells({list,view,row,children}:{list:ListName;view:ListView;row?:any;children:ReactNode}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
  return <>{view.items.filter(i=>i.place==="column").map(i=>{
    const tone={"--list-text":i.text||undefined,"--list-background":i.background||undefined} as CSSProperties;
    const attrs={"data-list-col":i.id,"data-list-ink":i.text||undefined,"data-list-paper":i.background||undefined,style:tone};
    if(i.id.startsWith("custom_"))return row?<td {...attrs} key={i.id}>{row.listFields?.[i.id]||"—"}</td>:<th {...attrs} key={i.id}>{i.label}</th>;
    const index=Number(i.id.slice(1)),node=cells[index];
    if(!isValidElement(node))return null;
    const cell=node as ReactElement<{children:ReactNode;style?:CSSProperties}>;
    let content=cell.props.children;
    if(!row && (i.label!==columnNames[list][index]||language==="bn"&&i.labelBn)){
      content=isValidElement<any>(content)?cloneElement(content,{},language==="bn"&&i.labelBn||t(i.label)):language==="bn"&&i.labelBn||t(i.label);
    }
    return cloneElement(cell,{...attrs,key:i.id,style:{...cell.props.style,...tone}},content);
  })}</>;
}

// Reuse the original field IDs and the server-filtered layout. Grouping changes
// presentation only: denied fields never enter a group, and user visibility,
// custom fields, labels and appearance overrides keep their existing contract.
export function GroupedListCells({list,view,row,children,groups}:{list:ListName;view:ListView;row?:any;children:ReactNode;groups:ListGroup[]}) {
  const {t,language}=useUiLanguage(), cells=Children.toArray(children);
  const referenceOrder=view.rosterOrder==="reference"||(!view.rosterOrder&&view.revision===0);
  const fields=view.items.filter(i=>i.place==="column");
  const fieldLabel=(item:ListItem)=>language==="bn"&&item.labelBn||t(item.label);
  const renderField=(item:ListItem,label=false)=>{
    const index=Number(item.id.slice(1));
    const node=cells[index];
    const cell=isValidElement(node)?node as ReactElement<{children:ReactNode}>:null;
    if(!cell&&!item.id.startsWith("custom_"))return null;
    return <div key={item.id} className="roster-field" data-list-col={item.id} data-list-ink={item.text||undefined} data-list-paper={item.background||undefined}
      style={{"--list-text":item.text||undefined,"--list-background":item.background||undefined} as CSSProperties}>
      {label&&<span className="roster-field-label">{fieldLabel(item)}</span>}
      <div className="roster-field-value">{item.id.startsWith("custom_")?row?.listFields?.[item.id]||"—":cell?.props.children}</div>
    </div>;
  };
  const custom=fields.filter(item=>item.id.startsWith("custom_"));
  const allGroups=[...groups,...(custom.length?[{id:"custom",label:t("More details"),columns:[],secondary:[]}]:[])];
  if(!referenceOrder)allGroups.sort((a,b)=>{
    const position=(group:ListGroup)=>fields.findIndex(item=>group.id==="custom"?item.id.startsWith("custom_"):[...group.columns,...group.secondary||[]].includes(Number(item.id.slice(1))));
    const first=position(a),second=position(b);return (first<0?Infinity:first)-(second<0?Infinity:second);
  });
  return <>{allGroups.map(group=>{
    const ordered=(indices:number[])=>!referenceOrder?fields.filter(item=>indices.includes(Number(item.id.slice(1)))):indices.map(index=>fields.find(item=>item.id==="c"+index)).filter((item):item is ListItem=>Boolean(item));
    const primary=group.id==="custom"?custom:ordered(group.columns);
    const secondary=ordered(group.secondary||[]);
    if(!primary.length&&!secondary.length)return null;
    // Include only this group's permitted source fields, not nested copies used
    // by presence/optical badges. Headers and rows share the same visibility map.
    const groupAttrs={"data-roster-list":list,"data-roster-fields":[...primary,...secondary].map(item=>item.id).join(" "),"data-roster-order":referenceOrder?"default":"custom"};
    if(!row){
      const links=[...primary,...secondary].map(item=>({item,node:cells[Number(item.id.slice(1))]})).filter(({node})=>isValidElement(node)&&isValidElement((node as ReactElement<any>).props.children)&&(node as ReactElement<any>).props.children.props?.to);
      return <th {...groupAttrs} key={group.id} className="roster-group" data-roster-group={group.id} scope="col">
        {links.length?<details className="roster-sort"><summary>{t(group.label)} <span aria-hidden="true">↕</span></summary><nav aria-label={t("Sort")}>{links.map(({item,node})=>cloneElement((node as ReactElement<any>).props.children,{key:item.id,"data-list-col":item.id},fieldLabel(item)))}</nav></details>:t(group.label)}
      </th>;
    }
    return <td {...groupAttrs} key={group.id} className="roster-group" data-roster-group={group.id} data-roster-label={t(group.label)}>
      <div className="roster-group-content">{primary.map(item=>renderField(item,group.labels?.includes(Number(item.id.slice(1)))))}
        {secondary.length>0&&<details className="roster-extra"><summary>{t("Details")}</summary><div>{secondary.map(item=>renderField(item,true))}</div></details>}
      </div>
    </td>;
  })}</>;
}

// Column ids differ between the invoice and customer layouts. Store semantic
// fields, never numeric ids, so the same choice follows the signed-in staff member.
const sharedColumnKeys:Record<ListName,readonly string[]>={
 clients:["code","username","name","mobile","zone","clientType","connectionType","address","package","profile","mac","expiry","monthly","received","vat","due","advance","paymentDate","server","presence","clientStatus","remaining","billingStatus","control","action"],
 billing:["code","username","name","mobile","zone","clientType","connectionType","address","package","speed","expiry","monthly","received","vat","due","advance","paymentDate","server","presence","billingStatus"]
};
const sharedColumnEvent="jupiter-shared-source-columns";
export function ListColumns({list,view,scope,owner}:{list:ListName;view:ListView;scope?:"monitoring";owner?:string}) {
  const {t}=useUiLanguage();
  const configuring=useLocalSettingsControls();
  const displayScope=scope||list;
  const key=owner?"jupiter-list-columns:v5:"+encodeURIComponent(owner):"jupiter-list-columns:v4:"+displayScope+":"+view.revision;
  const semantic=(id:string)=>sharedColumnKeys[list][Number(id.slice(1))];
  const sourceId=(name:string)=>{const i=sharedColumnKeys[list].indexOf(name);return i<0?null:"c"+i;};
  // The published defaults for customized layouts and saved personal choices remain authoritative.
  const defaultLedger=view.revision===0&&(!view.rosterOrder||view.rosterOrder==="reference");
  const ledgerIds=new Set((list==="billing"?[0,1,2,3,4,5,6,8,9,10,11,12,13,14,15,16,17,18,19]:[0,1,2,3,4,5,6,8,11,12,13,14,15,16,17,18,19,22,23]).map(n=>"c"+n));
  const base=view.items.filter(i=>i.place==="column"&&i.showByDefault===false&&!(defaultLedger&&ledgerIds.has(i.id))).map(i=>i.id);
  const [hidden,setHidden]=useState(base);
  useLayoutEffect(()=>{
    const apply=()=>{try{
      const raw=localStorage.getItem(key);
      const value:unknown=JSON.parse(raw||"null");
      if(owner){
        const defaults=["address","profile","mac","remaining","speed"];
        const saved=Array.isArray(value)?value.filter((v):v is string=>typeof v==="string"):defaults;
        setHidden(saved.map(sourceId).filter((v):v is string=>v!==null));
        if(!raw)localStorage.setItem(key,JSON.stringify(defaults));
        // These unscoped legacy preferences must never override the shared staff profile.
        for(const old of Object.keys(localStorage))if(/^jupiter-list-columns:v4:(clients|billing|monitoring):\d+$/.test(old))localStorage.removeItem(old);
      }else setHidden(Array.isArray(value)?value.filter(v=>typeof v==="string"):base);
    }catch{setHidden(base);}};
    const changed=(e:StorageEvent)=>{if(e.key===key)apply();};
    apply();window.addEventListener("storage",changed);window.addEventListener(sharedColumnEvent,apply);
    return()=>{window.removeEventListener("storage",changed);window.removeEventListener(sharedColumnEvent,apply);};
  },[key,list,view.revision]);
  function update(next:string[]){setHidden(next);try{
    if(owner){
      const saved:unknown=JSON.parse(localStorage.getItem(key)||"[]");
      const other=Array.isArray(saved)?saved.filter(v=>typeof v==="string"&&sourceId(v)===null):[];
      localStorage.setItem(key,JSON.stringify([...other,...next.map(semantic).filter(Boolean)]));
      window.dispatchEvent(new Event(sharedColumnEvent));
    }else localStorage.setItem(key,JSON.stringify(next));
  }catch{}}
  const fields=view.items.filter(i=>i.place==="column");
  const hiddenFields=fields.filter(i=>hidden.includes(i.id));
  // A revalidation can restore an Inspector column without replacing any of the old headers.
  const visibility=JSON.stringify([view.rosterOrder,fields.map(i=>hidden.includes(i.id)?"-"+i.id:i.id)]);
  const hiddenSelector=hiddenFields.map(i=>`[data-list-col="${i.id}"]`).join(",");
  const visibleGroups=fields.filter(i=>!hidden.includes(i.id)).map(i=>`[data-roster-fields~="${i.id}"]`).join(",");
  const groupScope=`.client-roster-table [data-roster-list="${displayScope}"][data-roster-fields]`;
  const visibilityCss=[
    hiddenFields.map(i=>`[data-list-col="${i.id}"],:is(#billing-list-table,#customer-list-table,#monitoring-list-table):is(#billing-list-table,#customer-list-table,#monitoring-list-table) [data-list-col="${i.id}"]{display:none!important}`).join("\n"),
    hiddenFields.map(i=>`.client-remote-username[data-remote-columns~="${i.id}"]>.client-remote-fallback{display:inline!important}`).join("\n"),
    hiddenSelector?`.client-roster-table .roster-extra:not(:has(.roster-field:not(:is(${hiddenSelector})))){display:none}`:"",
    `${groupScope}${visibleGroups?`:not(:is(${visibleGroups}))`:""}{display:none!important}`,
  ].filter(Boolean).join("\n");
  if(!configuring)return <span data-column-visibility={visibility}><style>{visibilityCss}</style></span>;
  return <details className="list-menu list-columns" data-column-visibility={visibility}><summary data-menu-key={displayScope+"-columns"}>{t("Column Visibility")}</summary>
    <div className="list-column-options">{fields.map(i=><label key={i.id}><input type="checkbox" checked={!hidden.includes(i.id)} onChange={e=>update(e.target.checked?hidden.filter(k=>k!==i.id):[...hidden,i.id])}/>{t(i.label)}</label>)}<button type="button" disabled={!hidden.length} onClick={()=>update([])}>{t("Show all columns")}</button><button type="button" onClick={()=>update(base)}>{t("Reset")}</button></div>
    <style>{visibilityCss}</style>
  </details>;
}

type ListActionDisclosureProps={
  summary:ReactNode;
  summaryProps?:ComponentPropsWithoutRef<"summary">;
  className?:string;
  panelClassName?:string;
  onToggle?:(open:boolean)=>void;
  children:ReactNode;
};

/** Portalled dialogs close their native menu; return to its visible summary. */
export function restoreDisclosureFocus(target:HTMLElement|null){
  const owner=target?.closest("details"),visible=owner&&!owner.open?owner.querySelector("summary"):target;
  if(visible instanceof HTMLElement&&visible.isConnected)visible.focus({preventScroll:true});
}

/** One native disclosure for Action and Paid menus; opening never executes an action. */
export function ListActionDisclosure({summary,summaryProps,className="list-row-actions",panelClassName="",onToggle,children}:ListActionDisclosureProps){
  const root=useRef<HTMLDetailsElement>(null),trigger=useRef<HTMLElement>(null),panel=useRef<HTMLElement>(null);
  const [open,setOpen]=useState(false);
  function position(){
    const anchor=trigger.current,menu=panel.current;
    if(!root.current?.open||!anchor||!menu)return;
    const bounds=anchor.getBoundingClientRect(),gutter=12,gap=6;
    const width=Math.min(menu.getBoundingClientRect().width,window.innerWidth-gutter*2);
    const mobileRow=root.current.classList.contains('list-row-actions')&&window.matchMedia('(max-width:760px)').matches;
    const wanted=Math.min(menu.scrollHeight+2,mobileRow?Math.min(280,window.innerHeight*.6):440,window.innerHeight-gutter*2);
    const dock=document.querySelector(".j-staff-dock"),dockBox=dock?.getBoundingClientRect();
    const bottom=dockBox&&dockBox.height>0&&dockBox.top>window.innerHeight/2?Math.min(window.innerHeight,dockBox.top):window.innerHeight;
    const below=bottom-bounds.bottom-gap-gutter,above=bounds.top-gap-gutter;
    const upwards=below<wanted&&above>below;
    const height=Math.max(1,Math.min(wanted,Math.max(80,upwards?above:below),window.innerHeight-gutter*2));
    const top=Math.max(gutter,Math.min(upwards?bounds.top-gap-height:bounds.bottom+gap,bottom-gutter-height));
    const left=Math.max(gutter,Math.min(bounds.right-width,window.innerWidth-gutter-width));
    menu.style.setProperty("--roster-menu-left",`${left}px`);
    menu.style.setProperty("--roster-menu-top",`${top}px`);
    menu.style.setProperty("--roster-menu-height",`${height}px`);
    // Native details opens before its toggle event. Reveal only once the real
    // anchor has been measured, including inside a transformed workspace.
    const placed=menu.getBoundingClientRect();
    if(Math.abs(placed.left-left)>1)menu.style.setProperty("--roster-menu-left",`${left+(left-placed.left)}px`);
    if(Math.abs(placed.top-top)>1)menu.style.setProperty("--roster-menu-top",`${top+(top-placed.top)}px`);
    menu.dataset.anchorReady="true";
  }
  function close(restoreFocus=false){if(root.current)root.current.open=false;if(panel.current)delete panel.current.dataset.anchorReady;if(restoreFocus)trigger.current?.focus({preventScroll:true});}
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target))close();};
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=="Escape"||event.target instanceof Element&&event.target.closest("dialog[open]"))return;
      event.stopPropagation();close(true);
    };
    document.addEventListener("pointerdown",outside);document.addEventListener("keydown",escape);
    window.addEventListener("resize",position);document.addEventListener("scroll",position,true);
    return()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape);window.removeEventListener("resize",position);document.removeEventListener("scroll",position,true);};
  },[open]);
  useEffect(()=>{if(open)position();},[open,children]);
  return <details className={className} ref={root} onToggle={()=>{const next=Boolean(root.current?.open);setOpen(next);if(next)position();else if(panel.current)delete panel.current.dataset.anchorReady;onToggle?.(next);}}
    onBlur={event=>{if(event.relatedTarget instanceof Node&&!event.currentTarget.contains(event.relatedTarget))close();}}>
    <summary {...summaryProps} ref={trigger} onClick={e=>{if(!root.current?.open&&panel.current)delete panel.current.dataset.anchorReady;summaryProps?.onClick?.(e)}}>{summary==="⋯"?<span className="j-more-dots" aria-hidden="true">⋯</span>:summary}</summary>
    <nav data-anchor-panel className={`roster-menu-panel ${panelClassName}`.trim()} ref={panel}>{children}</nav>
  </details>;
}

export function ListPageDisclosure({available=true,children,...props}:ListActionDisclosureProps&{available?:boolean}){
  const menu=useContext(AutoSyncContext)?.menu;
  if(!available&&!menu)return null;
  return <ListActionDisclosure {...props}>{available&&children}{menu}</ListActionDisclosure>;
}

function actionFace(item:ListItem, label:string) {
  if (!item.display || item.display==="text") return label;
  return <><span className={item.image?"list-action-image":"list-action-symbol"} data-action-icon={item.id} aria-hidden="true">{item.image?null:item.symbol||"◆"}</span>
    <span className={item.display==="icon"?"list-action-caption":undefined}>{label}</span></>;
}

function rowActionFace(item:ListItem,label:string){
  if(item.image||(item.symbol&&item.symbol!=="◆"))return actionFace(item,label);
  const paths:Record<string,ReactNode>={
    profile:<><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
    "extend-date":<><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18m-9 3v4m-2-2h4"/></>,
    history:<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6m-6 4h6"/></>,
    edit:<><path d="m15 4 5 5M4 20l1-6L16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L10 19l-6 1Z"/></>,
    message:<><path d="M4 4h16v12H9l-5 4V4Z"/><path d="M8 8h8m-8 4h5"/></>,
    "package-scheduler":<><path d="m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5M12 12v10"/><path d="m8 4 9 5"/></>,
    "status-scheduler":<><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/></>,
    laser:<><path d="M2 12h5l3-8 4 16 3-8h5"/></>,
  };
  const path=paths[item.id];
  return path?<span className="roster-action-face"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg><span>{label}</span></span>:label;
}

function CustomerProfileBody({customerId}:{customerId:number}){
  const {t}=useUiLanguage(),[data,setData]=useState<Record<string,any>|null>(null),[error,setError]=useState(false);
  const [tab,setTab]=useState<"details"|"invoices">("details"),[revision,setRevision]=useState(0);
  useEffect(()=>{const controller=new AbortController();setError(false);
    void fetch(`/api/customers?view=profile&customer_id=${customerId}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal})
      .then(async response=>{const result=await response.json() as Record<string, any>;if(!response.ok||!result.success||result.customer_id!==customerId)throw Error();setData({...result.customer,can_view_bills:result.canViewBilling===true});})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});return()=>controller.abort();
  },[customerId,revision]);
  useEffect(()=>subscribeCustomerUpdates(update=>{if(update.customerId===customerId)setRevision(value=>value+1);}),[customerId]);
  if(error&&!data)return <p role="alert">{t("Customer details unavailable. Open the full profile or try again.")}</p>;
  if(!data)return <p role="status">{t("Loading…")}</p>;
  const fields:[[string,string],...[string,string][]]=[["name","Customer Name"],["client_code","Customer Code"],["username","PPPoE ID"],["phone","Mobile Number"],["address","Registered Address"],["package_name","Package"],["speed_mbps","Speed"],["monthly_bill","Monthly Bill"],["expire_date","Expire Date"],["billing_status","Billing Status"]];
  return <><nav className="roster-profile-tabs" aria-label={t("Client Profile")}><button type="button" aria-current={tab==="details"?"page":undefined} onClick={()=>setTab("details")}>{t("Service Information")}</button>{data.can_view_bills&&<button type="button" data-menu-key="profile-generated-bills-tab" aria-current={tab==="invoices"?"page":undefined} onClick={()=>setTab("invoices")}>{t("Generated Bills")}</button>}</nav>
    {tab==="invoices"&&data.can_view_bills?<CustomerBillsPanel customerId={customerId} compact/>:<dl className="roster-profile-fields">{fields.filter(([key])=>data[key]!==undefined).map(([key,label])=><div key={key}><dt>{t(label)}</dt><dd>{data[key]===null||data[key]===""?"—":key==="monthly_bill"?"৳"+Number(data[key]).toLocaleString("en-BD"):String(data[key])}</dd></div>)}</dl>}</>;
}

function CustomerMessageBody({customerId}:{customerId:number}){
  const {t,language}=useUiLanguage(),bn=language==="bn";
  const [data,setData]=useState<{customer_id:number;name?:string;client_code?:string;phone:string|null;can_send:boolean;gateway_ready:boolean}|null>(null);
  const [message,setMessage]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[status,setStatus]=useState("");
  const requestId=useRef(crypto.randomUUID()),lock=useRef(false),mounted=useRef(true);
  useEffect(()=>{const controller=new AbortController();mounted.current=true;
    void fetch(`/api/sms-send?customer_id=${customerId}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal}).then(async response=>{
      const result=await response.json() as Record<string, any>;if(!response.ok||!result.success||result.customer_id!==customerId)throw Error(result.error||"Customer unavailable.");setData(result as {customer_id:number;name?:string;client_code?:string;phone:string|null;can_send:boolean;gateway_ready:boolean});
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message||"Customer unavailable.");});return()=>{mounted.current=false;controller.abort();};
  },[customerId]);
  async function send(){
    if(lock.current||status||!data?.can_send||!data.gateway_ready||!data.phone||!message.trim())return;
    lock.current=true;setBusy(true);setError("");
    try{const response=await fetch("/api/sms-send",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({customer_id:customerId,message:message.trim(),request_id:requestId.current})});
      const result=await response.json() as Record<string, any>;if(!mounted.current)return;
      if(response.ok&&result.success&&result.customer_id===customerId){setStatus("accepted");}
      else{setError(result.error||"Message could not be submitted.");if(response.status>=500||result.status)setStatus(result.status||"unknown");}
    }catch{if(mounted.current){setStatus("unknown");setError("Delivery could not be confirmed. Check the gateway before sending again.");}}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  return <div className="roster-message-compose">
    {!data&&!error&&<p role="status">{t("Loading…")}</p>}
    {data&&<><p><strong>{data.name||data.client_code}</strong><span>{data.phone?"+"+data.phone:t("Valid mobile number unavailable")}</span></p>
      <label>{t("Message")}<textarea rows={5} maxLength={640} value={message} disabled={busy||Boolean(status)} onChange={event=>setMessage(event.target.value)} placeholder={bn?"গ্রাহকের জন্য বার্তা লিখুন…":"Write a message for this client…"}/></label>
      <small>{message.length}/640</small>
      {data.phone&&<div className="roster-message-links"><a data-menu-key="client-message-whatsapp" href={`https://wa.me/${data.phone}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer"><BrandIcon brand="whatsapp"/> WhatsApp</a>
        <a data-menu-key="client-message-sms-app" href={`sms:+${data.phone}?body=${encodeURIComponent(message)}`}>{t("Open SMS app")}</a></div>}
      {data.can_send&&data.gateway_ready?<button type="button" className="roster-primary" data-menu-key="client-message-send" disabled={busy||Boolean(status)||!data.phone||!message.trim()} onClick={()=>void send()}>{t(busy?"Sending…":"Send SMS")}</button>
        :<small>{t(!data.can_send?"Invoice notification permission is required to send through the SMS gateway.":"SMS gateway is not configured. WhatsApp and your SMS app remain available.")}</small>}
    </>}
    {status==="accepted"&&<p role="status">{t("Message submitted to the SMS gateway.")}</p>}
    {error&&<p role="alert">{t(error)}</p>}
  </div>;
}

function CustomerRowDialogAction({kind,customerId,customerName,href,label,face,style,menuKey}:{kind:"profile"|"message"|"history";customerId:number;customerName:string;href:string;label:string;face:ReactNode;style:CSSProperties;menuKey:string}){
  const {t}=useUiLanguage();const [open,setOpen]=useState(false);const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(!open)return;const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>restoreDisclosureFocus(previous);},[open]);
  useEffect(()=>setOpen(false),[customerId]);
  return <><button ref={trigger} type="button" data-menu-key={menuKey} data-roster-action={kind} style={style} onClick={()=>setOpen(true)}>{face}</button>{open&&createPortal(<dialog ref={dialog} data-roster-dialog={kind} className={kind==="profile"?"client-profile-drawer":"roster-action-dialog"} aria-label={label} onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}>
    <header><div><strong>{label}</strong><small>{customerName}</small></div><button type="button" aria-label={t("Close")} onClick={()=>setOpen(false)}>×</button></header>
    <section className="roster-action-body">{kind==="profile"?<CustomerProfileBody customerId={customerId}/>:kind==="message"?<CustomerMessageBody customerId={customerId}/>:<><ApprovedReceiptLink customerId={customerId}/><p>{t("Only approved payments have printable receipts.")}</p></>}</section>
    {kind!=="message"&&<footer><Link to={href}>{t(kind==="history"?"Payment History":"Open full page")} ↗</Link></footer>}
  </dialog>,trigger.current?.closest(".j-shell")||document.body)}</>;
}
// The same permission-filtered command moves up to the table toolbar on selection.
export function SelectedSync({list,view,ids,disabled=false,onUpdated}:{
  list:ListName|"monitoring";view:ListView;ids:readonly number[];disabled?:boolean;onUpdated:()=>void;
}){
  const {t,language}=useUiLanguage();
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState<{message:string;failed:boolean}|null>(null);
  useEffect(()=>{if(!notice)return;const timer=window.setTimeout(()=>setNotice(null),8000);return()=>window.clearTimeout(timer);},[notice]);
  const feedback=notice&&createPortal(<div className="connection-sync-toast" data-selected-sync-feedback={notice.failed?"failed":"success"} role={notice.failed?"alert":"status"}><span>{notice.message}</span><button type="button" aria-label={t("Close")} onClick={()=>setNotice(null)}>×</button></div>,document.body);
  const inFlight=useRef(false);
  const item=view.items.find(i=>i.id==="sync"&&i.enabled);
  if(!item||!ids.length)return feedback;
  const label=item.label==="Sync Selected PPPoE Status"
    ? (language==="bn"?"নির্বাচিত সিঙ্ক":"Selected Sync")
    : language==="bn"&&item.labelBn?item.labelBn:t(item.label);
  async function sync(){
    if(disabled||inFlight.current||!ids.length||ids.length>100)return;
    inFlight.current=true;
    setBusy(true);setNotice(null);
    try{
      const response=await fetch("/api/mikrotik/sync-selected-clients",{
        method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({ids})
      });
      const failure=t("MikroTik status sync failed. Refresh the list before retrying.");
      if(response.status===401||response.redirected)throw Error(t("Authentication required"));
      if(!response.headers.get("Content-Type")?.toLowerCase().includes("application/json"))throw Error(failure);
      const result=await response.json().catch(()=>null) as {success?:boolean;error?:string;message?:string;synced?:number;online?:number;offline?:number;unmapped?:number;errors?:Array<{router?:string;error?:string}>}|null;
      if(!result||!response.ok||!result.success){
        if(typeof result?.synced==="number"&&result.synced>0)onUpdated();
        throw Error(t(result?.error||result?.message||failure));
      }
      const messages=[
        result.message||t("{count} client statuses synced").replace("{count}",String(result.synced||0)),
        t("Online")+": "+(result.online||0)+" · "+t("Offline")+": "+(result.offline||0)+" · "+t("Unmapped")+": "+(result.unmapped||0)
      ];
      for(const error of result.errors||[])messages.push((error.router||t("Router"))+": "+(error.error||t("MikroTik status sync failed")));
      setNotice({message:messages.join("\n"),failed:!!result.errors?.length});
      onUpdated();
    }catch(error){
      setNotice({message:error instanceof Error?error.message:t("MikroTik status sync failed"),failed:true});
    }finally{inFlight.current=false;setBusy(false);}
  }
  return <><button type="button" data-menu-key={list+"-sync"} data-selected-sync="" style={paint(item)}
    disabled={disabled||busy||ids.length>100} aria-busy={busy} aria-label={label+" ("+ids.length+")"}
    title={t(item.label)} onClick={sync}>{busy?t("Refreshing…"):actionFace(item,label)} ({ids.length})</button>{feedback}</>;
}

export function ListActions({list,view,commands,selected=0,row,mode,compact=false,exclude=[],receiveAllowed=false,receivePeriod,returnTo,rowDetails}:{list:ListName;view:ListView;commands:ListCommands;selected?:number;row?:any;mode:"page"|"row";compact?:boolean;exclude?:string[];receiveAllowed?:boolean;receivePeriod?:string;returnTo?:"clients"|"billing"|"monitoring";rowDetails?:ReactNode}) {
  const {t,language}=useUiLanguage();
  const [showMore,setShowMore]=useState(false);
  const referenceRow=view.rosterActionsVersion===1||view.rosterOrder==="reference"||view.revision===0;
  function render(i:ListItem):ReactNode {
    if(i.id==="receive" && row){
      const paid=row.list_payment_status==="paid";
      const defaultLabel=t(paid?"Paid":row.list_payment_status==="partial"?"Partially paid":row.list_payment_status==="unpaid"?"Unpaid":"Receive Bill");
      return <BillReceiveButton key={i.id} id={Number(row.id)} paid={paid} allowed={receiveAllowed} period={receivePeriod} customerName={row.name} customerCode={row.client_code} phone={row.mobile_number||row.phone} label={i.label==="Receive Bill"?defaultLabel:t(i.label)} face={actionFace(i,i.label==="Receive Bill"?defaultLabel:t(i.label))} style={paint(i)}/>;
    }
    if(i.href){
      let href=i.href.replaceAll("{id}",encodeURIComponent(String(row?.id||row?.customer_id||""))).replaceAll("{code}",encodeURIComponent(row?.client_code||row?.username||""));
      if(mode==="row"&&["package-scheduler","status-scheduler"].includes(i.id))href+="&from="+(returnTo||list);
      if(mode==="row"&&i.id==="extend-date"&&returnTo==="monitoring")href=href.replace(/from=(?:clients|billing)/,"from=monitoring");
      const defaultLabels:Record<string,string>={"Extend Date":"Extend Expire Date","Received Bill History":"Money Receipt","Edit":"Edit Client"};
      const label=t(mode==="row"&&referenceRow?defaultLabels[i.label]||i.label:i.label);
      const face=mode==="row"&&referenceRow?rowActionFace(i,label):actionFace(i,label);
      if(mode==="row"&&i.id==="extend-date")return <CustomerBillingSettings key={i.id} customerId={Number(row?.id||row?.customer_id)} customerName={row?.name||row?.client_code||""} allowed variant="menu" from={returnTo||list} label={label} focusField="expiry" triggerProps={{"data-roster-action":"extend-date","data-menu-key":list+"-extend-date",title:language==="bn"?"মেয়াদ ও গ্রেস পিরিয়ড":"Extend expiry / Grace period",style:paint(i)}}>{face}</CustomerBillingSettings>;
      if(mode==="row"&&["profile","message","history"].includes(i.id))return <CustomerRowDialogAction key={i.id} kind={i.id as "profile"|"message"|"history"} customerId={Number(row?.id||row?.customer_id)} customerName={row?.name||row?.client_code||""} menuKey={list+"-"+i.id} href={href} label={label} face={face} style={paint(i)}/>;
      if(mode==="row"&&i.id==="laser")return <ClientNetworkDetails key={i.id} customerId={Number(row?.id||row?.customer_id)} allowed label={face} modal triggerProps={{"data-roster-action":"laser","data-menu-key":list+"-laser",style:paint(i)}}/>;
      return <Link key={i.id} data-menu-key={list+"-"+i.id} data-roster-action={mode==="row"?i.id:undefined} style={paint(i)} title={i.display==="icon"?label:undefined} to={href}>{face}</Link>;
    }
    const control=commands[i.id];
    if(!control)return null;
    if(i.id==="status" && i.display && i.display!=="text") {
      const face=actionFace(i,t(i.label));
      return control.type==="button"
        ? cloneElement(control,{key:i.id,title:t(i.label),style:{...control.props.style,...paint(i)}},face)
        : cloneElement(control,{key:i.id,face,title:t(i.label),style:paint(i)});
    }
    if(i.id==="status")return <span key={i.id} style={paint(i)}>{i.label!=="Customer Status"&&t(i.label)} {control}</span>;
    return cloneElement(control,{key:i.id,"data-menu-key":list+"-"+i.id,style:{...control.props.style,...paint(i)}},actionFace(i,t(i.label)));
  }
  const at=(place:Place)=>view.items.filter(i=>i.place===place&&!exclude.includes(i.id)).map(render).filter(Boolean);
  const menu=(items:ReactNode[],label:string,perRow=false)=>(items.length>0||(perRow&&Boolean(rowDetails)))&&(perRow
    ?<ListActionDisclosure onToggle={open=>{if(!open)setShowMore(false)}} panelClassName={items.length>3&&!showMore?"roster-primary-only":""}
      summary="⋯" summaryProps={{"data-menu-key":list+"-row-actions","aria-label":label+" · "+String(row?.name||row?.client_code||""),title:label} as ComponentPropsWithoutRef<"summary">}>
      {items}{rowDetails}
      {items.length>3&&<button type="button" className="roster-more-actions" data-menu-key={list+"-more-actions"} aria-expanded={showMore} onClick={()=>setShowMore(v=>!v)}>
        {language==="bn"?(showMore?"কম দেখুন":"আরও"):(showMore?"Show less":"More")} <span aria-hidden="true">{showMore?"▴":"▾"}</span>
      </button>}
    </ListActionDisclosure>
    :<details className="list-menu"><summary data-menu-key={list+"-tools"}>{label}</summary><nav className="list-menu-items">{items}</nav></details>);
  if(mode==="row"){
    if(referenceRow){
      const order:readonly string[]=rosterActionIds;
      const items=view.items.filter(item=>["row","row-button"].includes(item.place)&&item.id!=="receive"&&!exclude.includes(item.id)).sort((a,b)=>{
        const priority=(id:string)=>{const index=order.indexOf(id);return index<0?order.length:index;};
        return priority(a.id)-priority(b.id);
      }).map(render).filter(Boolean);
      return <div className="list-row-tools">{menu(items,t("Action"),true)}</div>;
    }
    return <div className="list-row-tools">{at("row-button")}{menu(at("row"),t("Action"),true)}</div>;
  }
  const referenceToolbar=compact&&list==="clients";
  const available=(id:string)=>view.items.find(item=>item.id===id&&!exclude.includes(id));
  const create=available("new"),importAction=available("import");
  const exports=[available("excel"),available("csv")].filter((item):item is ListItem=>Boolean(item)).map(render).filter(Boolean);
  const defaultMore=view.items.filter(item=>["toolbar","menu"].includes(item.place)&&!["new","import","excel","csv"].includes(item.id)&&!exclude.includes(item.id)).map(render).filter(Boolean);
  const customization=view.canManage?<><Link data-menu-key={list+"-settings"} to={"/settings/list-layout/"+list}>{t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{t("Customize actions")}</Link></>:null;
  return <div className="list-tools" role="toolbar" aria-label={t(list==="billing"?"Billing list actions":"Client list actions")}>
    <style>{view.items.filter(i=>i.image&&i.display!=="text").map(i=>
      '[data-action-icon="'+i.id+'"]{background-image:url("'+i.image+'")}').join("\n")}</style>
    {referenceToolbar?<>
      {create&&render({...create,label:create.label==="Add Customer"?"Add Client":create.label})}
      {importAction&&render({...importAction,label:importAction.label==="Bulk Import Preview"?"Import":importAction.label})}
      {exports.length>0&&<ListActionDisclosure className="list-menu roster-page-export" summary={t("Export")} summaryProps={{"data-menu-key":"clients-export"} as ComponentPropsWithoutRef<"summary">}>{exports}</ListActionDisclosure>}
      <ListPageDisclosure available={defaultMore.length>0||!!customization} className="list-menu roster-page-more" summary="⋯" summaryProps={{"data-menu-key":"clients-tools","aria-label":t("Tools"),title:t("Tools")} as ComponentPropsWithoutRef<"summary">}>{defaultMore}{customization}</ListPageDisclosure>
    </>:<>{at("toolbar")}{menu(at("menu"),t("Tools"))}</>}
    {selected>0&&menu(at("selected"),t("Selected clients")+" ("+selected+")")}
    {!referenceToolbar&&view.canManage&&(compact?<details className="list-menu roster-customize"><summary data-menu-key={list+"-customize"} aria-label={t("Customize list")}>⚙</summary><nav className="list-menu-items">{customization}</nav></details>:<><Link data-menu-key={list+"-settings"} className="list-config-link" to={"/settings/list-layout/"+list}>⚙ {t("Customize list")}</Link><Link data-menu-key={list+"-action-settings"} to={"/settings/list-layout/"+list+"?tab=row-actions"}>{language==="bn"?"Action মেনু সাজান":"Customize actions"}</Link></>)}
  </div>;
}
