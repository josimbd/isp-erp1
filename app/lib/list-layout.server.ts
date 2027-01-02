import {customerValues,countValues,dependencyMessage} from "./studio-dependencies.server";
import {pageColumnsFor} from "./ui-fields.server";
import { validConnectionButtonDesign } from "./erp-appearance";
import {entryValueTable} from "./customer-entry-storage";
import { hasPermission, type StaffSession } from "./auth.server";
import { readEntryLayout } from "./customer-entry.server";
import { billingRosterUsesReferenceOrder, clientRosterUsesReferenceOrder, columnNames, initialItems, normalizeRosterLayout, validListItems, type ListLayout, type ListName } from "./list-layout";

export const manageLists = "settings.list_layout.manage";
const settingKey = (list:ListName) => "staff_list_layout_v1:" + list;
/** Explicit action grants are authorization; enabled/placement are presentation. */
export function listActionGranted(actor:StaffSession,layout:ListLayout,id:string):boolean{
  const item=layout.items.find(item=>item.id===id);
  return !item||(!item.permission||hasPermission(actor,item.permission))&&(!item.resourcePermission||hasPermission(actor,item.resourcePermission));
}
export function listFieldsGranted(actor:StaffSession,list:ListName,layout:ListLayout,labels:readonly string[]):boolean{
  return layout.items.filter(item=>item.place==="column"&&labels.includes(columnNames[list][Number(item.id.slice(1))]))
    .every(item=>(!item.permission||hasPermission(actor,item.permission))&&(!item.resourcePermission||hasPermission(actor,item.resourcePermission)));
}
export async function readListLayout(db:D1Database, list:ListName):Promise<ListLayout> {
  const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(settingKey(list)).first<{value:string}>();
  if (!row) return normalizeRosterLayout(list,{ revision:0, items:initialItems(list) });
  const stored = JSON.parse(row.value) as ListLayout;
  const fieldIds = new Set<string>((Array.isArray(stored?.items) ? stored.items : [])
    .map(item=>item?.id).filter(id=>typeof id==="string" && /^custom_[a-f0-9-]{36}$/.test(id)));
  if (!Number.isSafeInteger(stored?.revision) || stored.revision<1 || !validListItems(list,stored.items,fieldIds))
    throw new Error("Invalid saved list layout");
  // Invalid historical overrides must never take down the staff directory.
  if (!validConnectionButtonDesign(stored.connectionButton)) delete stored.connectionButton;
  if (!("version" in stored)) {
    const added = initialItems(list).filter(i=>(["extend-date","grace-date","grace-settings"].includes(i.id)||
      (list==="clients" && i.place==="column" && ["Internet ON/OFF","Action"].includes(i.label))) && !stored.items.some(old=>old.id===i.id));
    return normalizeRosterLayout(list,{revision:stored.revision,items:[...stored.items,...added]});
  }
  return normalizeRosterLayout(list,stored);
}
export async function customListFields(db:D1Database) {
  const layout=await readEntryLayout(db);
  return layout.fields.filter(f=>f.kind!=="standard"&&!f.hidden).map(f=>({id:f.id,label:f.label}));
}
const actionRights:Record<string,string> = {
  "extend-date":"customers.expiry.extend","grace-date":"customers.grace.manage","grace-settings":"settings.billing_grace.manage",
  new:"customers.create",import:"customers.create",edit:"customers.update",kyc:"customers.update",status:"customers.update",
  receive:"payments.create",sync:"network.mikrotik.manage",sms:"billing.create_invoice",email:"billing.create_invoice",bulk:"customers.update",
  billing:"billing.view",profile:"customers.view",usage:"customers.view",devices:"customers.view",monitor:"customers.view",
  invoices:"billing.view",history:"billing.view",changelog:"customers.view",statuslog:"customers.view",
  message:"customers.view","package-scheduler":"customers.update","status-scheduler":"network.mikrotik.manage",laser:"network.nms.view",
};
const protectedKeys:Record<string,string[]> = {
  "Customer Code":["client_code"],"Customer Name":["name","email"],"ID / PPPoE":["username"],"ID / PPPoE Username":["username"],
  "Mobile Number":["phone","mobile_number"],"Zone":["zone_name","sub_zone_name","box_name"],"Zone / Sub Zone / Box":["zone_name","sub_zone_name","box_name"],
  "Client Type":["client_type"],"Connection Type":["connection_type"],"Registered Address":["address","present_address","permanent_address"],
  "Package / Speed":["package_name","speed_mbps"],"Package":["package_name"],"Speed":["speed_mbps"],"MikroTik Profile":["mikrotik_profile"],
  "Device MAC / Serial":["device_serial"],"Expire Date":["expire_date"],"Monthly Bill":["monthly_bill"],"Received":["received"],
  "Due":["due","balance"],"Advance":["advance"],"Payment Date":["last_payment"],"Server":["server_name"],"B.Status":["billing_status"],"C.Status":["connection_status"],
  "M.Status / Last Seen":["connection_status","observed_connection_status","last_checked_at","last_online_at","online_since","offline_since","connection_history","live_traffic"],"R.Days":["expire_date"],
};
export async function listForStaff(db:D1Database, actor:StaffSession, list:ListName, rows:Record<string,any>[], saved?:ListLayout, env?:import("./auth.server").AuthEnv) {
  const layout=normalizeRosterLayout(list,saved||await readListLayout(db,list));
  let graceVisible=!env;
  if(env&&hasPermission(actor,"customers.grace.manage")){
    try{
      const {installationTenant}=await import("./installation-identity.server");
      const {staffGraceVisible}=await import("./staff-grace.server");
      graceVisible=await staffGraceVisible(db,await installationTenant(env),actor);
    }catch{graceVisible=false;}
  }
  const permitted=(key:string)=>!key||hasPermission(actor,key);
  const financeHidden=!permitted("billing.view")&&!permitted("payments.view");
  const restrictedColumn=(item:ListLayout["items"][number])=>{
    if(item.place!=="column")return false;
    const label=columnNames[list][Number(item.id.slice(1))];
    return (label==="Client Type"&&!permitted("customers.type.view"))||
      (financeHidden&&["Monthly Bill","Received","VAT","Due","Advance","Payment Date"].includes(label));
  };
  const networkFieldsReadable=layout.items.filter(item=>item.place==="column"&&["Server","M.Status / Last Seen"].includes(columnNames[list][Number(item.id.slice(1))]))
    .every(item=>permitted(item.permission)&&permitted(item.resourcePermission||""));
  const hidden=env?new Set(await pageColumnsFor(env,list==="clients"?"/customers":"/billing/list")):new Set<string>();
  const items=layout.items.filter(i=>!restrictedColumn(i)&&(i.place!=="column"||!hidden.has(i.id))&&i.enabled&&permitted(i.resourcePermission||"")&&permitted(i.permission)&&permitted(i.id.startsWith("bulk-")?"customers.update":actionRights[i.id]||"")&&
    (i.id!=="grace-date" || graceVisible) &&
    (i.id!=="bulk-extend-expiry" || permitted("customers.expiry.extend")) &&
    (i.id!=="receive" || permitted("payments.view")) &&
    (i.id!=="history" || permitted("payments.view")) &&
    (!["package-scheduler","status-scheduler"].includes(i.id) || permitted("network.mikrotik.manage")&&permitted("customers.update")&&permitted("customers.view")) &&
    (i.id!=="laser" || permitted("customers.view")&&networkFieldsReadable) &&
    (i.id!=="download" || permitted(list==="clients"?"billing.view":"customers.update")));
  for(const i of layout.items){
    if(i.place!=="column"||(!restrictedColumn(i)&&permitted(i.permission)&&permitted(i.resourcePermission||"")))continue;
    const label=columnNames[list][Number(i.id.slice(1))];
    for(const row of rows){
      for(const key of protectedKeys[label]||[])delete row[key];
      if(label==="Server"&&row.live_traffic){delete row.live_traffic.live_pppoe_ip;delete row.live_traffic.ip_state;}
      if(label==="Due"||label==="Received")delete row.list_payment_status;
    }
  }
  for(const row of rows){
    if(!permitted("customers.type.view"))delete row.client_type;
    if(financeHidden)for(const key of Object.keys(row))if(/bill|discount|price|amount|vat_|balance|due|received|advance|payment|tariff|credit|commission/i.test(key)&&key!=="billing_status")delete row[key];
  }
  const requested = items.filter(i=>i.place==="column"&&i.id.startsWith("custom_")).map(i=>i.id);
  if(requested.length && rows.length){
    const valid = new Set((await customListFields(db)).map(f=>f.id));
    const allowed = requested.filter(id=>valid.has(id));
    for(let start=0;allowed.length && start<rows.length;start+=75){
      const batch=rows.slice(start,start+75);
      const fields=await db.prepare("SELECT id,custom_form_data FROM "+await entryValueTable(db)+" WHERE id IN ("+batch.map(()=>"?").join(",")+")")
        .bind(...batch.map(r=>r.id)).all<{id:number;custom_form_data:string}>();
      const values=new Map<number,Record<string,unknown>>(fields.results.map((r:{id:number;custom_form_data:string})=>[r.id,JSON.parse(r.custom_form_data||"{}")]));
      for(const r of batch)r.listFields=Object.fromEntries(allowed.map(id=>[id,String(values.get(r.id)?.[id]??"")]));
    }
    return { connectionButton:layout.connectionButton, revision:layout.revision, rosterVersion:layout.rosterVersion, rosterOrder:layout.rosterOrder, rosterActionsVersion:layout.rosterActionsVersion, ...(list==="billing"?{billingRosterVersion:layout.billingRosterVersion}:{}), items:items.filter(i=>!i.id.startsWith("custom_")||valid.has(i.id)),canManage:permitted(manageLists)};
  }
  return { connectionButton:layout.connectionButton, revision:layout.revision, rosterVersion:layout.rosterVersion, rosterOrder:layout.rosterOrder, rosterActionsVersion:layout.rosterActionsVersion, ...(list==="billing"?{billingRosterVersion:layout.billingRosterVersion}:{}), items,canManage:permitted(manageLists)};
}
export async function saveList(db:D1Database,list:ListName,layout:ListLayout) {
  const fieldIds=new Set((await customListFields(db)).map(f=>f.id));
  if(!Number.isSafeInteger(layout?.revision)||layout.revision<0||!validListItems(list,layout.items,fieldIds))
    return {error:"Invalid list settings.",status:400};
  // A legacy editor omits this key. Only an explicit null restores Studio defaults.
  const connectionButton=layout.connectionButton===undefined && layout.revision>0
    ? (await readListLayout(db,list)).connectionButton : layout.connectionButton;
  if(connectionButton!=null&&!validConnectionButtonDesign(connectionButton))return {error:"Invalid ON/OFF design.",status:400};
  const usesReferenceOrder=list==="billing"?billingRosterUsesReferenceOrder:clientRosterUsesReferenceOrder;
  const rosterOrder=usesReferenceOrder(layout.items)?"reference":"custom";
  const next=JSON.stringify({...(connectionButton?{connectionButton}:{}),version:3,rosterVersion:4,rosterOrder,rosterActionsVersion:1,...(list==="billing"?{billingRosterVersion:1}:{clientRosterVersion:1}),revision:layout.revision+1,items:layout.items});
  const retained=new Set(layout.items.filter(i=>i.place==="column").map(i=>i.id));
  const removed=layout.revision>0?(await readListLayout(db,list)).items.filter(i=>i.place==="column"&&i.id.startsWith("custom_")&&!retained.has(i.id)).map(i=>i.id):[];
  const q=removed.length?customerValues(await entryValueTable(db),removed):null;
  const result=layout.revision===0
    ? await db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(settingKey(list),next).run()
    : await db.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND json_extract(value,'$.revision')=?"+(q?" AND NOT EXISTS("+q.sql+")":""))
      .bind(next,settingKey(list),layout.revision,...(q?.args??[])).run();
  if(!result.meta.changes&&q){
    const count=await countValues(db,q);
    if(count)return {error:dependencyMessage(count),count,status:409};
  }
  return result.meta.changes ? {error:"",status:200} : {error:"List settings changed. Reload before saving.",status:409};
}
