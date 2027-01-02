import {checkPublication,transactionChecks,removedBindings,customerValues} from "./studio-dependencies.server";
import {entryValueTable} from "./customer-entry-storage";
import type {Item as StudioItem} from "../services/zeroCodeEngine.server";
import {adoptMenuDestinations,addedMenuDestinations,branchSuiteMenu,inventorySuiteMenu,isRetiredInventoryRoute,networkMenu,paymentsSuiteMenu,smsSuiteMenu,menuAliases,menuNodes,type MenuAliases} from "./sidebar-menu";
import {sidebarTenant,storageKey,savedMenu,menuState,readMenu,draftMenuWrite,revisionMenuWrite,revisionNavigation} from "./sidebar-store.server";
import {inventoryPanels} from "./inventory-navigation";
import {ownerSettingsLinks} from "./owner-settings-menu";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {mikrotikMenuItems,networkSections,clientMonitoringLink,canVisitClientMonitoring,inactivePendingClientsLink} from "./ui-navigation";
import {destinations,routeKey as pathKey,label,defaultMenu,defaultMenuAliases,defaultUi,capability,type StaffUi} from "./ui-catalog";
import {listActionGranted,readListLayout} from "./list-layout.server";
import {mergeTable,tableSettings} from "./ui-table.server";
import {safeBillReceiveDesign} from "./bill-receive-design";
import {validateUi} from "./ui-contract";
import type {UiConfig,UiNavItem} from "./ui-types";

export type UiEnv=AuthEnv & {BRAND_ASSETS:R2Bucket;BACKUPS:R2Bucket};
type Snapshot={revision:number;config:UiConfig;aliases?:MenuAliases};
export async function sidebarPublication(env:PaymentPolicyEnv & {CACHE?:KVNamespace}){
 return published(env.DB,env.CACHE,await sidebarTenant(env));
}
export async function published(db:D1Database,cache?:KVNamespace,tenant?:string):Promise<Snapshot>{
 // Pointer, branding and menu in one read: always current, no waiting between them.
 let top:{revision_id:number|null;config_json:string|null;menu:string|null}|null;
 try{top=await db.prepare(`SELECT p.revision_id,r.config_json,${tenant?"(SELECT value FROM settings WHERE key=?||p.revision_id)":"NULL"} AS menu
   FROM erp_ui_publication p LEFT JOIN erp_ui_revisions r ON r.id=p.revision_id WHERE p.singleton=1`)
   .bind(...(tenant?[storageKey(tenant,"revision.")]:[])).first();}
 catch(e){if(!/no such table: (?:main\.)?erp_ui_/.test(String(e)))throw e;return {revision:0,config:defaultUi()};}
 const revision=top?.revision_id||0;
 if(!revision)return {revision:0,config:defaultUi()};
 // Published custom labels, role visibility and branding are not safe shared-KV metadata.
 if(!top?.config_json)throw new Error("Published revision is missing");
 const config=JSON.parse(top.config_json) as UiConfig;
 const state=tenant?savedMenu(top.menu,config.navigation):null;
 if(state)config.navigation=state.navigation;
 const result:Snapshot={revision,config,aliases:state?.aliases};
 return result;
}
export async function requireUi(env:UiEnv,request:Request,permission:string){
 const staff=await getStaffSession(env,request,false,{throwOnError:true}).catch(()=>{
   throw new Response("Session verification temporarily unavailable; retry shortly",{status:503,headers:{"Cache-Control":"private, no-store"}});
 });
 if(!staff||!hasPermission(staff,permission))throw new Response("Permission required",{status:staff?403:401});
 if(request.method!=="GET"&&(!isSameOrigin(request)||request.method!=="POST"))throw new Response("Invalid request",{status:403});
 return staff;
}
export async function staffProjection(db:D1Database,staff:StaffSession,{revision,config,aliases={}}:Snapshot,permissionFor?:((path:string,method:string)=>string|null),controls:Record<string,string>={},hiddenRoutes:ReadonlySet<string>=new Set(), studioItems?:StudioItem[],platformOwner=false):Promise<StaffUi>{
 const entries=await db.prepare("SELECT p.permission_key FROM erp_ui_capabilities c JOIN permissions p ON p.id=c.permission_id").all<{permission_key:string}>().then(r=>r.results).catch(error=>{
   if(!revision && String(error).includes("no such table: erp_ui_capabilities"))return [];
   throw error;
 });
 const managed=new Set(entries.map(r=>r.permission_key));
 const allowed=(kind:string,key:string)=>!managed.has(capability(kind,key))||hasPermission(staff,capability(kind,key));
 // The menu itself would disclose a saved Billing Status category. Match the
 // roster loader's existing c22 filter grant, and fail closed only for this entry.
 const canUseInactivePending=hasPermission(staff,"customers.view") && await Promise.all([
   readListLayout(db,"clients"),tableSettings(db,"clients")
 ]).then(([layout,table])=>mergeTable(db,"clients",layout,table)).then(layout=>
   layout.items.some(item=>item.id==="c22"&&item.enabled)&&listActionGranted(staff,layout,"c22")
 ).catch(()=>false);
 const mayVisit=(key:string|null)=>{
   if(!key)return false;
   const path=destinations[key]?.path;
   if(!path||hiddenRoutes.has(path)||isRetiredInventoryRoute(key))return false;
   const inventory=inventoryPanels.find(panel=>panel.policyPath===path);
   if(inventory){
     const inventoryAdmin=staff.role==="admin"||staff.role==="super_admin";
     if(inventory.id==="overview")return inventoryAdmin||hasPermission(staff,"inventory.view");
     if(inventory.id==="pos"||inventory.id==="stock")return inventoryAdmin&&hasPermission(staff,"inventory.pos.manage");
     if(inventory.id==="vendors")return inventoryAdmin&&hasPermission(staff,"inventory.manage");
     return inventoryAdmin;
   }
   if(path==="/inventory/customers")return ["admin","super_admin"].includes(staff.role)&&hasPermission(staff,"inventory.pos.manage");
   if(path==="/settings/enterprise-control")return ["admin","super_admin"].includes(staff.role);
   if(path==="/finance/journal")return hasPermission(staff,"finance.journal.manage");
   if(path==="/settings/cache-licenses"||path==="/settings/cache-enrollment")return platformOwner&&hasPermission(staff,"cache.server.license");
   if(path==="/finance-controls")return hasPermission(staff,"dashboard.view")&&
     ["payments.ledger.view","records.delete.request","records.delete.approve"].some(p=>hasPermission(staff,p));
   if(path==="/payments/transfers")return hasPermission(staff,"payments.view");
   if(path===inactivePendingClientsLink.to&&!canUseInactivePending)return false;
   if(path===clientMonitoringLink.to&&!canVisitClientMonitoring(staff.role,staff.permissions))return false;
   if(path==="/settings/nocode-studio")return true;
   if(path==="/network/collector/ubuntu")return staff.role==="super_admin";
   if(path==="/network/vpn-nodes")return staff.role==="admin"||staff.role==="super_admin";
   if(staff.role==="admin"||staff.role==="super_admin")return true;
   // This page's loader authorizes any permitted graph category; the Worker
   // intentionally has no single permission for it.
   if(path==="/support/noc")return staff.role==="technician"||hasPermission(staff,"tickets.manage");
   if(path==="/network/olt-switch")return ["mikrotik","olt","switch"].some(type=>hasPermission(staff,"network."+type+".view"));
   if(path==="/network/traffic-graphs")return ["mikrotik","olt","switch"].some(type=>hasPermission(staff,"network."+type+".view"));
   const p=permissionFor?.(path,"GET");
   return p?hasPermission(staff,p):path==="/my-profile"||path==="/customers/requests"&&hasPermission(staff,"customers.view");
 };
 // Keep previously published group locks effective for destinations restored to the default sidebar.
 const rootGroups=["dashboard","clients","billing","hr","network","branch","support","network","inventory","billing","reports","reports","billing","network","fiber","sms"];
 const oldSections:Record<string,string>={
  "network-cache-server":"network","settings-cache-server":"network","settings-cache-licenses":"network","settings-cache-enrollment":"network","payments-transfers":"billing","finance-controls":"billing",
  "network-collector":"network","network-collector-ubuntu":"network","network-vpn-nodes":"network",
  "modules-olts":"fiber","modules-switches":"fiber","modules-sms":"sms","settings-billing-grace":"clients",
  "settings-expired-access":"billing","settings-payments":"billing","settings-invoice-brand":"billing","security-geofence":"hr","finance-reseller-wallets":"branch",
  "customers-turbo-boost":"clients","customer-retention":"clients","finance-journal":"billing","field-tasks":"support","inventory-pos":"inventory","inventory-vendors":"inventory","settings-upstream-failover":"network","settings-attendance-shifts":"hr"
 };
 type MenuIdentity=Pick<UiNavItem,"key"|"routeKey">;
 function legacyGroupAllowed(n:MenuIdentity){
  const index=/^nav0\.(\d+)/.exec(n.key)?.[1];
  const group=oldSections[n.routeKey||""]||(index?rootGroups[Number(index)]:null);
  if(!group)return true;
  const key="group."+group;
  return allowed("menu",key)&&controls["menu."+key]!=="locked"&&(config.navigation.items.length>0||controls["menu."+key]!=="default_off");
 }
 const publishedAliases=menuAliases([],aliases);
 const routeAliases=menuAliases(config.navigation.items,defaultMenuAliases);
 const permitsItem=(n:MenuIdentity)=>{
   const keys=n.routeKey?new Set([n.key,...(routeAliases[n.routeKey]||[]),...(publishedAliases[n.routeKey]||[])]):[n.key];
   const newlyAdded=addedMenuDestinations.some(route=>route===n.routeKey);
   return [...keys].every(key=>allowed("menu",key)&&controls["menu."+key]!=="locked"&&
      (!newlyAdded&&config.navigation.items.length>0||controls["menu."+key]!=="default_off"));
 };
 const groupedNetwork=!config.navigation.items.length||menuNodes(config.navigation.items).some(n=>
   networkSections.some(section=>section.key===n.key));
 // Old folder capabilities still protect the same destinations after moving their links.
 const formerFolders:MenuIdentity[]=[
   {key:"nav0.4",routeKey:"network"},{key:"nav0.4.1",routeKey:"network-traffic-analytics"},
   {key:"nav0.4.4",routeKey:"modules-mikrotik"},{key:"nav0.4.5",routeKey:"modules-olts"},
   {key:"nav0.4.5.3",routeKey:"network-olt-router-discovery"}
 ];
 function inheritedNetworkAccess(n:UiNavItem){
   return !groupedNetwork||formerFolders.every(parent=>
     !(n.key.startsWith(parent.key+".")||(n.key===parent.key&&!n.routeKey))||
     (permitsItem(parent)&&legacyGroupAllowed(parent)));
 }
 const menu=(items:UiNavItem[]):UiNavItem[]=>items.filter(n=>legacyGroupAllowed(n)&&n.visible===true&&permitsItem(n)&&inheritedNetworkAccess(n)).flatMap(n=>{const children=menu(n.children),routeKey=mayVisit(n.routeKey)?n.routeKey:null;return routeKey||children.length?[{...n,routeKey,children}]:[];});
 // Older published layouts stored the MikroTik manager as a leaf. Keep published labels,
 // explicit hidden links and capability checks when exposing its former workspace tabs.
 const configuredPaths=new Set<string>();
 function collectPaths(items:UiNavItem[]){
   for(const n of items){if(n.routeKey){const path=destinations[n.routeKey]?.path;if(path)configuredPaths.add(path.split("#")[0]);}collectPaths(n.children);}
 }
 collectPaths(config.navigation.items);
 let expanded=false;
 function legacyRouterMenu(items:UiNavItem[]):UiNavItem[]{
   return items.map(n=>{
     if(n.children.length)return {...n,children:legacyRouterMenu(n.children)};
     if(expanded||!n.visible||n.routeKey!==pathKey("/modules/mikrotik")||!allowed("menu",n.key)||!mayVisit(n.routeKey))return n;
     const children=mikrotikMenuItems.filter(link=>!configuredPaths.has(link.to)).map(link=>({
       key:n.key+"."+link.catalogIndex,label:label(link.label),icon:"network",routeKey:pathKey(link.to),visible:true,children:[]
     }));
     expanded=true;return children.length?{...n,children}:n;
   });
 }
 const configuredMenu=config.navigation.items.length?(groupedNetwork?config.navigation.items:legacyRouterMenu(config.navigation.items)):defaultMenu();
 const defaults=defaultMenu();
 // Adopt the new destination in older Settings folders before applying role and Studio visibility.
 const existing=menuNodes(configuredMenu);
 const expiry=menuNodes(defaults).find(n=>n.routeKey==="settings-expired-access");
 const withExpiry=expiry&&!existing.some(n=>n.routeKey===expiry.routeKey||n.key===expiry.key)
   ?configuredMenu.map(n=>n.routeKey==="modules-settings"?{...n,children:[...n.children,expiry]}:n)
   :configuredMenu;
 const native=ownerSettingsLinks(smsSuiteMenu(paymentsSuiteMenu(inventorySuiteMenu(networkMenu(branchSuiteMenu(adoptMenuDestinations(withExpiry,defaults,aliases),defaults),defaults),defaults),defaults),defaults),defaults,platformOwner);
 const project=studioItems?(await import("../services/zeroCodeEngine.server")).studioMenu:null;
 const base=studioItems&&project?project(studioItems,native,false):native;
 const approved=menu(base);
 const allowedRoutes=new Set(menuNodes(approved).map(n=>n.routeKey));
 const custom=new Set(studioItems?.filter(n=>n.kind==="menu"&&!n.spec.original).map(n=>n.id));
 function restrict(nodes:UiNavItem[]):UiNavItem[]{
   return nodes.map(n=>({...n,routeKey:custom.has(n.key)&&!allowedRoutes.has(n.routeKey)?null:n.routeKey,children:restrict(n.children)}));
 }
 const navigation={...config.navigation,items:studioItems&&project?menu(restrict(project(studioItems,native))):approved};
 return {revision,billReceiveDesign:safeBillReceiveDesign(config.billReceiveDesign),customNav:config.navigation.items.length>0,branding:config.branding,theme:config.theme,navigation,actions:config.actions.filter(a=>a.visible&&allowed("action",a.key)&&mayVisit(a.commandKey)),
 widgets:config.widgets.map(w=>({...w,visible:w.visible&&allowed("widget",w.key)&&(w.renderer!=="shortcut"||mayVisit(w.sourceKey))})),tables:config.tables.map(t=>({...t,columns:t.columns.filter(c=>allowed("column",t.key+"."+c.key))})),
 helpLocations:config.helpLocations,appearanceOverrides:config.appearanceOverrides};
}
export async function requirePrint(db:D1Database,actor:StaffSession,kind:"receipt"|"invoice"){
 if(actor.role==="admin"||actor.role==="super_admin")return;
 let rule;try{rule=await db.prepare("SELECT 1 FROM erp_ui_capabilities WHERE resource_kind='document' AND resource_key=? AND verb='print'").bind(kind).first();}catch(e){if(!String(e).includes("no such table: erp_ui_capabilities"))throw e;}
 if(rule&&!hasPermission(actor,capability("document",kind,"print")))throw new Response("Print permission required",{status:403});
}
export async function configuration(db:D1Database,tenant?:string){
 const snapshot=await published(db,undefined,tenant);
 if(snapshot.revision)return snapshot;
 const initial=await db.prepare("SELECT value FROM settings WHERE key='billing.invoice_brand.v1'").first<{value:string}>();
 if(initial){const saved=JSON.parse(initial.value);snapshot.config.branding.address=saved.address||"";for(const d of snapshot.config.documents){d.showAddress=!!saved.showAddress;d.showLogo=!!saved.showLogo;}}
 return snapshot;
}
export async function editPage(env:UiEnv,staff:StaffSession){
 const tenant=await sidebarTenant(env);
 const [state,draft,history]=await Promise.all([configuration(env.DB,tenant),
 env.DB.prepare("SELECT config_json,base_revision,version FROM erp_ui_drafts WHERE actor_id=?").bind(staff.staffId).first<{config_json:string;base_revision:number|null;version:number}>(),
 env.DB.prepare("SELECT r.id,r.operation,r.created_at,s.name FROM erp_ui_revisions r LEFT JOIN staff s ON s.id=r.actor_id ORDER BY r.id DESC LIMIT 60").all<{id:number;operation:string;created_at:string;name:string}>()]);
 const config=draft?JSON.parse(draft.config_json) as UiConfig:state.config;
 if(draft)config.navigation=(await readMenu(env.DB,tenant,`draft.${staff.staffId}.${draft.version}`,config.navigation)).navigation;
 return {config,base:draft?draft.base_revision:state.revision||null,version:draft?.version||0,
 revision:state.revision,history:history.results,permissions:staff.permissions,role:staff.role};
}
export async function persist(env:UiEnv,request:Request){
 const staff=await requireUi(env,request,"ui.customize");
 const type=request.headers.get("content-type")||"";if(!type.startsWith("application/json"))throw new Response("JSON required",{status:415});
 if(Number(request.headers.get("content-length")||0)>830000)throw new Response("Settings too large",{status:413});
 const raw=await request.text();if(raw.length>830000)throw new Response("Settings too large",{status:413});
 const body=JSON.parse(raw); const {op,base,version}=body;
 if(!["draft","publish","import","reset","restore"].includes(op)||!(base===null||Number.isSafeInteger(base))||!Number.isSafeInteger(version)||version<0)throw Error("Invalid settings request");
 const db=env.DB,tenant=await sidebarTenant(env);
 if(op!=="draft"&&!hasPermission(staff,"ui.publish")||op==="reset"&&!hasPermission(staff,"ui.reset")||op==="import"&&!hasPermission(staff,"ui.settings.import"))throw new Response("Permission required",{status:403});
 const live=await published(db);
 const currentMenu=live.revision?await readMenu(db,tenant,`revision.${live.revision}`,live.config.navigation):menuState(live.config.navigation);
 let config:UiConfig, inheritedAliases=currentMenu.aliases;
 if(version>0){
   const draft=await db.prepare("SELECT config_json FROM erp_ui_drafts WHERE actor_id=? AND version=?").bind(staff.staffId,version).first<{config_json:string}>();
   if(draft){
     const prior=await readMenu(db,tenant,`draft.${staff.staffId}.${version}`,(JSON.parse(draft.config_json) as UiConfig).navigation);
     inheritedAliases=menuAliases([],prior.aliases);
   }
 }
 if(op==="restore"){const old=await db.prepare("SELECT config_json FROM erp_ui_revisions WHERE id=?").bind(Number(body.restore)).first<{config_json:string}>();if(!old)throw Error("Revision not found");config=JSON.parse(old.config_json);
 const restored=await readMenu(db,tenant,`revision.${Number(body.restore)}`,config.navigation);
 config.navigation=restored.navigation;inheritedAliases=restored.aliases;}
 else if(op==="reset"){
  const current={...live.config,navigation:currentMenu.navigation};config=defaultUi();
  const linked=await db.prepare("SELECT DISTINCT entity,field_key FROM erp_ui_field_values UNION SELECT entity,field_key FROM erp_ui_record_links WHERE kind='option'").all<{entity:string;field_key:string}>();
  const keys=new Set(linked.results.map(v=>v.entity+"."+v.field_key));
  config.forms=current.forms.map(f=>({...f,sections:f.sections.map(s=>({...s,fields:s.fields.filter(v=>keys.has(f.entity+"."+v.key)).map(v=>({...v,visible:false,required:false}))})).filter(s=>s.fields.length)})).filter(f=>f.sections.length);
  const links=await db.prepare("SELECT DISTINCT resource_key FROM erp_ui_record_links WHERE kind='menu'").all<{resource_key:string}>();
  const ids=new Set(links.results.map(v=>v.resource_key));const types=await db.prepare("SELECT EXISTS(SELECT 1 FROM customers) customers,EXISTS(SELECT 1 FROM invoices) invoices,EXISTS(SELECT 1 FROM payments) payments").first<{customers:number;invoices:number;payments:number}>();function protect(items:UiNavItem[]){for(const n of items){if(n.routeKey&&(types?.customers&&["customers","customers-new"].includes(n.routeKey)||types?.invoices&&["billing","billing-list"].includes(n.routeKey)||types?.payments&&n.routeKey==="billing-collections"))ids.add(n.key);protect(n.children);}}protect(current.navigation.items);function keep(items:UiNavItem[]):UiNavItem[]{return items.flatMap(n=>{const children=keep(n.children);return ids.has(n.key)||children.length?[{...n,visible:false,children}]:[];});}
  if(ids.size){const inherited=defaultMenu();const baseKeys=new Set<string>();function collect(items:UiNavItem[]){for(const n of items){baseKeys.add(n.key);collect(n.children);}}collect(inherited);config.navigation.items=[...inherited,...keep(current.navigation.items).filter(n=>!baseKeys.has(n.key))];}
 }else{config=body.config;}
 const state=menuState(config.navigation,inheritedAliases);
 config={...config,navigation:state.navigation};
 validateUi(config);
 // The default group is implicit until the first menu edit.
 const legacy=revisionNavigation(config.navigation,live.config.navigation);
 const json=JSON.stringify({...config,navigation:legacy});
 if(new TextEncoder().encode(json).length>800000)throw new Response("Settings too large",{status:413});
 const assets=[["logo",config.branding.logoAsset],["logo",config.branding.loginLogoAsset??null],["favicon",config.branding.faviconAsset],["banner",config.branding.bannerAsset],...config.documents.map(d=>["signature",d.signatureAsset])].filter(([,id])=>id);
 if(assets.length){const matches=await db.batch(assets.map(([purpose,id])=>db.prepare("SELECT 1 FROM erp_ui_assets WHERE asset_id=? AND purpose=?").bind(id,purpose)));if(matches.some(r=>!r.results.length))throw Error("Asset missing or wrong image purpose");}
 if(op==="draft"){
 const draftUpdate=db.prepare(`INSERT INTO erp_ui_drafts(actor_id,base_revision,config_json,version) SELECT ?,?,?,1 WHERE ?=0 OR EXISTS(SELECT 1 FROM erp_ui_drafts WHERE actor_id=? AND version=?)
 ON CONFLICT(actor_id) DO UPDATE SET base_revision=excluded.base_revision,config_json=excluded.config_json,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE version=?`)
 .bind(staff.staffId,base,json,version,staff.staffId,version,version);
 const result=(await db.batch([draftUpdate, draftMenuWrite(db,tenant,staff.staffId,version+1,state,json)]))[0];
 if(!result.meta.changes)throw new Response("Draft changed; reload",{status:409});
 return {version:version+1,revision:base};}
 const id=String(body.requestId||"");if(!/^[a-f0-9-]{36}$/i.test(id))throw Error("Invalid publication ID");
 const replay=await db.prepare("SELECT id,parent_id,operation,actor_id,config_json FROM erp_ui_revisions WHERE request_id=?").bind(id).first<any>();
 if(replay){if(replay.actor_id!==staff.staffId||replay.parent_id!==base||replay.operation!==op||replay.config_json!==json)throw new Response("Request ID conflict",{status:409});return {revision:replay.id,version:0};}
 const priorConfig={...live.config,navigation:currentMenu.navigation};
 const checks=removedBindings(priorConfig,config);
 const removedColumns=priorConfig.tables.flatMap(table=>table.columns.filter(c=>c.key.startsWith("custom_")&&
  !config.tables.some(t=>t.key===table.key&&t.columns.some(n=>n.key===c.key))).map(c=>c.key));
 if(removedColumns.length)checks.push(customerValues(await entryValueTable(db),removedColumns));
 await checkPublication(db,checks);
 const statements:D1PreparedStatement[]=transactionChecks(db,checks);
 for(const form of config.forms)for(const section of form.sections)for(const f of section.fields)if(f.source==="custom"){
 statements.push(db.prepare("INSERT INTO erp_ui_field_keys(entity,field_key,value_type) VALUES(?,?,?) ON CONFLICT(entity,field_key) DO UPDATE SET value_type=excluded.value_type WHERE value_type<>excluded.value_type").bind(form.entity,f.key,f.type));}
 statements.push(db.prepare("INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) VALUES(?,?,?,?,?) RETURNING id").bind(base,id,op,staff.staffId,json));
 const at=statements.length-1;
 statements.push(revisionMenuWrite(db,tenant,id,state));
 if(config.branding.loginLogoAsset)statements.push(db.prepare("INSERT OR IGNORE INTO erp_ui_asset_refs(revision_id,asset_id) SELECT id,? FROM erp_ui_revisions WHERE request_id=?").bind(config.branding.loginLogoAsset,id));
 statements.push(db.prepare("DELETE FROM erp_ui_drafts WHERE actor_id=? AND version=?").bind(staff.staffId,version));
 const result=await db.batch(statements).catch(async error=>{
  await checkPublication(db,checks);
  throw error;
 });
 await (await import("../../src/core/cacheLayer")).committedSummaryChange(env,"MENU_PUBLISHED");
 return {revision:Number((result[at].results[0] as {id:number}).id),version:0};
}

