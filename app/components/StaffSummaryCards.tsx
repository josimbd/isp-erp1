import {usePreferenceMenu} from "./use-preference-menu";
import {Children,cloneElement,isValidElement,useLayoutEffect,useState,type CSSProperties,type ReactElement} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {useRouteLoaderData} from "react-router";
import {useMasterDirectory} from "./SettingsWorkspaceNav";
import {useLocalSettingsControls, type NativeTool} from "./StudioWorkspace";

type Choice={off?:boolean;size?:"small"|"standard"|"large";color?:string};
type Choices=Record<string,Choice>;
function restore(key:string):Choices{
 try{const data=JSON.parse(localStorage.getItem(key)||"{}");return Object.fromEntries(Object.entries(data).slice(0,64).flatMap(([id,v])=>{
  if(!/^[a-z0-9-]{1,64}$/.test(id)||!v||typeof v!=="object")return [];const raw=v as Choice;
  return [[id,{off:typeof raw.off==="boolean"?raw.off:undefined,size:["small","standard","large"].includes(raw.size||"")?raw.size:undefined,color:/^#[a-f0-9]{6}$/i.test(raw.color||"")?raw.color:undefined}]];
 }))}catch{return {}}
}
export function StaffSummaryCards({children,owner,list}:{children:ReactElement<any>;owner?:string;list:string}){
 const menu=usePreferenceMenu();
 const shell=useRouteLoaderData("root") as {studioTools?: NativeTool[]} | undefined;
 const master=useMasterDirectory();
 const configuring=useLocalSettingsControls();
 const showEditor=configuring && (!Array.isArray(shell?.studioTools) || (shell.studioTools.length>0 && master!==null));
 const {t}=useUiLanguage(),[prefs,setPrefs]=useState<Choices>({}),[store,setStore]=useState(""),[selected,setSelected]=useState("");
 useLayoutEffect(()=>{const key=owner?"jupiter.staff-cards.v1."+location.host+"."+encodeURIComponent(owner)+"."+list:"";setStore(key);setPrefs(key?restore(key):{});setSelected("")},[owner,list]);
 const save=(next:Choices)=>{setPrefs(next);try{if(store)localStorage.setItem(store,JSON.stringify(next))}catch{}};
 const change=(id:string,patch:Choice)=>save({...prefs,[id]:{...prefs[id],...patch}});
 const cards=Children.toArray(children.props.children).filter(isValidElement).map(el=>{const node=el as ReactElement<any>,p=node.props;return {node,id:String(p["data-menu-key"]||p["data-status"]||""),name:String(p["data-card-title"]||p["data-status"]||""),optional:!!p["data-optional-card"],guard:p["data-menu-key"]}}).filter(c=>c.id&&c.name);
 const off=(c:typeof cards[number])=>prefs[c.id]?.off??c.optional;
 const available=cards.filter(off),choice=available.some(c=>c.id===selected)?selected:available[0]?.id||"";
 return <>{cloneElement(children,{},cards.filter(c=>!off(c)).map(c=>{const p=prefs[c.id]||{};return cloneElement(c.node,{key:c.id,"data-summary-card":c.id,"data-card-size":p.size||undefined,"data-card-color":p.color||undefined,style:{...c.node.props.style,"--staff-card-tint":p.color} as CSSProperties})}))}
 {showEditor&&<div className="staff-card-editor" data-erp-style={children.props["data-erp-style"]}><details ref={menu.ref}><summary>{t("Customize cards")}</summary><div className="staff-col-panel"><strong>{t("Summary cards")}</strong><div className="staff-card-add"><select aria-label={t("Available cards")} value={choice} onChange={e=>setSelected(e.target.value)}>{!available.length&&<option value="">{t("All cards are shown")}</option>}{available.map(c=><option key={c.id} value={c.id} data-menu-key={c.guard}>{c.name}</option>)}</select><button type="button" disabled={!choice} onClick={()=>change(choice,{off:false})}>{t("Add card")}</button></div>
 {available.some(c=>c.node.props["data-connection-card"])&&<div className="staff-card-shortcuts">{available.filter(c=>c.node.props["data-connection-card"]).map(c=><button key={c.id} data-menu-key={c.guard} type="button" onClick={()=>change(c.id,{off:false})}>+ {c.name}</button>)}</div>}
 <ul>{cards.filter(c=>!off(c)).map(c=><li key={c.id} data-card-choice={c.id} data-menu-key={c.guard}><b>{c.name}</b><select aria-label={t("Card size")+" · "+c.name} value={prefs[c.id]?.size||"standard"} onChange={e=>change(c.id,{size:e.target.value as Choice["size"]})}>{(["small","standard","large"] as const).map(v=><option key={v} value={v}>{t(v==="small"?"Small":v==="large"?"Large":"Standard")}</option>)}</select><input type="color" aria-label={t("Card color")+" · "+c.name} value={prefs[c.id]?.color||"#0088cc"} onChange={e=>change(c.id,{color:e.target.value})}/><button type="button" aria-label={t("Remove card")+" · "+c.name} onClick={()=>change(c.id,{off:true})}>×</button></li>)}</ul><button type="button" onClick={()=>save({})}>{t("Restore default cards")}</button><button type="button" onClick={()=>menu.close(true)}>{t("Save")}</button></div></details></div>}</>;
}
