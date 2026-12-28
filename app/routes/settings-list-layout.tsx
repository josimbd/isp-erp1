import { useEffect, useState } from "react";
import {ListActionAppearance} from "../components/ListActionAppearance";
import { ConnectionButtonFields } from "../components/AppearanceStudioPanel";
import { validConnectionButtonDesign, DEFAULT_CONNECTION_BUTTON_DESIGN, type ConnectionButtonDesign } from "../lib/erp-appearance";
import type { loader as rootLoader } from "../root";
import { Link, useRouteLoaderData, useFetcher, useLoaderData, useSearchParams, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { initialItems, isList, listItem, listPaths, locations, type ListItem, type ListLayout, type Place } from "../lib/list-layout";
import { customListFields, manageLists, readListLayout, saveList } from "../lib/list-layout.server";
import { useUiLanguage } from "../lib/use-ui-language";

async function editorContext({context,request,params}:LoaderFunctionArgs|ActionFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv, actor=await getStaffSession(env,request);
  if(!actor || !hasPermission(actor,manageLists))throw new Response("List management permission required",{status:403});
  if(!isList(params.list))throw new Response("Unknown list",{status:404});
  return {db:env.DB,list:params.list};
}
export async function loader(args:LoaderFunctionArgs) {
  const {db,list}=await editorContext(args);
  const [layout,fields,permissions]=await Promise.all([readListLayout(db,list),customListFields(db),db.prepare("SELECT permission_key FROM permissions ORDER BY permission_key").all<{permission_key:string}>()]);
  const fieldIds=new Set(fields.map(f=>f.id));
  return {list,layout:{...layout,items:layout.items.filter(i=>!i.id.startsWith("custom_")||fieldIds.has(i.id))},fields,permissions:permissions.results.map((p:{permission_key:string})=>p.permission_key)};
}
export async function action(args:ActionFunctionArgs) {
  if(args.request.method!=="POST"||!isSameOrigin(args.request))throw new Response("Invalid request",{status:403});
  const {db,list}=await editorContext(args);
  const payload=await args.request.json().catch(()=>null);
  if(!payload||typeof payload!=="object"||!("items" in payload)||!Array.isArray(payload.items)||!("revision" in payload)||typeof payload.revision!=="number")return Response.json({error:"Invalid list settings."},{status:400});
  const connectionButton="connectionButton" in payload?payload.connectionButton:undefined;
  if(connectionButton!==undefined&&connectionButton!==null&&!validConnectionButtonDesign(connectionButton))
    return Response.json({error:"Invalid ON/OFF design."},{status:400});
  const result=await saveList(db,list,{items:payload.items,revision:payload.revision,connectionButton} satisfies ListLayout);
  return Response.json({error:result.error,revision:payload.revision+(result.status===200?1:0),
    ...("count" in result?{count:result.count}:{})},{status:result.status,headers:{"Cache-Control":"private, no-store"}});
}
const placeLabels:Record<Place,string>={column:"Column",toolbar:"Top toolbar",menu:"Tools menu",selected:"Selected clients",row:"Row action menu","row-button":"Row button"};
type EditorTab = "fields"|"actions"|"rows";
function inTab(item:ListItem,tab:EditorTab){
  if(tab==="rows")return item.place==="row"||item.place==="row-button";
  return tab==="fields"?item.place==="column":item.place!=="column";
}
export default function ListLayoutSettings(){
  const data=useLoaderData<typeof loader>();
  return <ListEditor key={data.list} data={data}/>;
}
function ListEditor({data}:{data:Awaited<ReturnType<typeof loader>>}){
  const {t,language}=useUiLanguage(),bn=language==="bn";
  const [search]=useSearchParams();
  const studio=useRouteLoaderData<typeof rootLoader>("root")?.appearance;
  const inherited=studio?.studio?.connectionButton??studio?.connectionButton??DEFAULT_CONNECTION_BUTTON_DESIGN;
  const [connectionButton,setConnectionButton]=useState<ConnectionButtonDesign|null>(data.layout.connectionButton??null);
  const [editingSwitch,setEditingSwitch]=useState(search.get("tab")==="connection");
  const [changed,setChanged]=useState(false);
  const initialTab:EditorTab=search.get("tab")==="row-actions"?"rows":"fields";
  const [items,setItems]=useState<ListItem[]>(data.layout.items),[tab,setTab]=useState<EditorTab>(initialTab),[selected,setSelected]=useState(data.layout.items.find(i=>inTab(i,initialTab))?.id||"");
  const [imageReads,setImageReads]=useState(0);
  const [adding,setAdding]=useState(""),[savedRev,setSavedRev]=useState<number>(data.layout.revision);
  const fetcher=useFetcher<{error:string;revision:number}>();
  useEffect(()=>{if(fetcher.data&&!fetcher.data.error)setSavedRev(fetcher.data.revision);},[fetcher.data]);
  const item=items.find(i=>i.id===selected), rowItems=items.filter(i=>inTab(i,tab));
  const available=[...initialItems(data.list),...data.fields.map(f=>listItem(f.id,f.label,"column"))]
    .filter(i=>inTab(i,tab)&&!items.some(x=>x.id===i.id));
  function update(id:string,patch:Partial<ListItem>){setItems(current=>current.map(i=>i.id===id?{...i,...patch}:i));}
  function edit(patch:Partial<ListItem>){update(selected,patch);}
  function switchTab(next:EditorTab){setTab(next);setAdding("");setSelected(items.find(i=>inTab(i,next))?.id||"");}
  function add(){
    const entry=adding==="link"?listItem("link_"+crypto.randomUUID(),t("New link"),tab==="rows"?"row":"menu",tab==="rows"?"/customers/{id}":"/customers"):available.find(i=>i.id===adding);
    if(entry){setItems([...items,entry]);setSelected(entry.id);setAdding("");}
  }
  function move(step:number){
    const target=rowItems[rowItems.findIndex(i=>i.id===selected)+step];if(!target||!item)return;
    const next=[...items],a=next.indexOf(item),b=next.indexOf(target);[next[a],next[b]]=[next[b],next[a]];setItems(next);
  }
  function moveTo(position:number){
    if(!item||!Number.isInteger(position)||position<1||position>rowItems.length)return;
    const next=rowItems.filter(i=>i!==item);
    next.splice(position-1,0,item);
    let index=0;
    setItems(items.map(i=>inTab(i,tab)?next[index++]:i));
  }
  return <main className="list-editor"><Link to={listPaths[data.list]}>← {t(data.list==="clients"?"Client List":"Billing List")}</Link>
    <h1>{t("Customize list")}</h1>
    <div className="list-tools">{(["fields","actions","rows"] as const).map(key=><button key={key} aria-pressed={!editingSwitch&&key===tab} onClick={()=>{setEditingSwitch(false);switchTab(key)}}>{key==="rows"?(bn?"Action মেনু":"Row actions"):t(key==="fields"?"Columns":"Buttons and actions")}</button>)}
      <button type="button" aria-pressed={editingSwitch} onClick={()=>setEditingSwitch(true)}>ON/OFF</button>
    </div>
    {editingSwitch?<section className="list-switch-editor">
      <h2>{data.list==="clients"?t("Client List Settings"):t("Billing List Settings")} · ON/OFF</h2>
      <p>{data.list==="clients"?(bn?"এই নকশা ক্লায়েন্ট লিস্ট ও ক্লায়েন্ট মনিটরিংয়ে প্রযোজ্য।":"Applies to Client List and Client Monitoring."):(bn?"এই নকশা শুধু বিলিং লিস্টে প্রযোজ্য।":"Applies to Billing List.")}</p>
      <ConnectionButtonFields value={connectionButton??inherited} t={t} bn={bn} disabled={fetcher.state!=="idle"}
        onChange={next=>{setConnectionButton(next);setChanged(true)}}/>
      <button type="button" disabled={!connectionButton||fetcher.state!=="idle"} onClick={()=>{setConnectionButton(null);setChanged(true)}}>
        {bn?"সাধারণ থিমের সেটিং ব্যবহার করুন":"Use Appearance Studio settings"}
      </button>
    </section>:<div className="list-editor-grid"><section>{tab==="rows"?<fieldset className="list-action-checks"><legend>{bn?"যে অপশনগুলো দেখাবেন":"Visible row actions"}</legend>
      {rowItems.map(i=><div key={i.id}><label><input type="checkbox" checked={i.enabled} onChange={e=>update(i.id,{enabled:e.target.checked})}/> {t(i.label)}</label>
        <button type="button" aria-pressed={i.id===selected} aria-label={t("Edit")+" "+t(i.label)} onClick={()=>setSelected(i.id)}>{t("Edit")}</button></div>)}
    </fieldset>:<label>{t("List items")}<select size={8} value={selected} onChange={e=>setSelected(e.target.value)}>{rowItems.map(i=><option key={i.id} value={i.id}>{t(i.label)}{i.enabled?"":" · "+t("Hidden")}</option>)}</select></label>}
    <div className="list-tools"><select aria-label={t("Add item")} value={adding} onChange={e=>setAdding(e.target.value)}><option value="">{t("Add item")}</option>{available.map(i=><option key={i.id} value={i.id}>{t(i.label)}</option>)}{tab!=="fields"&&<option value="link">{t("New link")}</option>}</select><button disabled={!adding} onClick={add}>{t("Add")}</button></div>
    {tab==="fields"&&<Link to="/customers/new">{t("Customer form fields")} ↗</Link>}</section>
    {item&&<section><label>{t("Name")}<input value={item.label} maxLength={90} onChange={e=>edit({label:e.target.value})}/></label>
      <label>{t("Position in list")}<select value={rowItems.indexOf(item)+1} onChange={e=>moveTo(Number(e.target.value))}>{rowItems.map((entry,index)=><option key={entry.id} value={index+1}>{index+1}</option>)}</select></label>
      <label>{t("Location")}<select value={item.place} onChange={e=>edit({place:e.target.value as Place})}>{(item.id.startsWith("link_")?["toolbar","menu","selected","row","row-button"] as Place[]:locations(item)).map(p=><option key={p} value={p}>{t(placeLabels[p])}</option>)}</select></label>
      {item.id.startsWith("link_")&&<label>{t("ERP link")}<input value={item.href} maxLength={600} onChange={e=>edit({href:e.target.value})}/><small>{t("Use {id} or {code} in customer row links.")}</small></label>}
      {item.place!=="column"&&<ListActionAppearance key={item.id} item={item} bn={bn} onReading={n=>setImageReads(count=>count+n)} onEdit={patch=>update(item.id,patch)}/>}
      <label>{t("Additional permission")}<select value={item.permission} onChange={e=>edit({permission:e.target.value})}><option value="">{t("Use existing permission")}</option>{data.permissions.map(p=><option key={p}>{p}</option>)}</select></label>
      {tab!=="rows"&&<label><input type="checkbox" checked={item.enabled} onChange={e=>edit({enabled:e.target.checked})}/> {t("Visible")}</label>}
      {item.place==="column"&&<label><input type="checkbox" checked={item.showByDefault!==false} onChange={e=>edit({showByDefault:e.target.checked})}/> {t("Show column by default")}</label>}
      <div className="list-tools">{(["text","background"] as const).map(k=><label key={k}>{t(k==="text"?"Text color":"Background color")}<input type="color" value={item[k]||(k==="text"?"#292334":"#ffffff")} onChange={e=>edit({[k]:e.target.value})}/></label>)}<button onClick={()=>edit({text:"",background:""})}>{t("Reset colors")}</button></div>
      <div className="list-tools"><button disabled={rowItems[0]===item} onClick={()=>move(-1)}>↑ {t("Move up")}</button><button disabled={rowItems.at(-1)===item} onClick={()=>move(1)}>↓ {t("Move down")}</button><button onClick={()=>{setItems(items.filter(i=>i.id!==item.id));setSelected(rowItems.find(i=>i.id!==item.id)?.id||"");}}>{t("Remove from list")}</button></div>
    </section>}</div>}
    <div className="list-tools"><button disabled={fetcher.state!=="idle"||imageReads>0} onClick={()=>{setChanged(false);fetcher.submit({revision:savedRev,items,connectionButton},{method:"post",encType:"application/json"})}}>{t("Save")}</button>
      {!changed&&fetcher.state==="idle"&&fetcher.data&&<span role="status">{t(fetcher.data.error||"Saved")}</span>}</div>
  </main>;
}
