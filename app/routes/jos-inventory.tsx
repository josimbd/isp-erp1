import {InventorySerialDemo} from "../components/InventorySerialDemo";
import {InventoryMenuIcon} from "../components/InventoryMenuIcon";
import {syncInventoryLocations,transferInventoryStock,assignInventoryDevice} from "../lib/inventory-stock-operations.server";
import {stockIssueReady,issueStaff,issueStock,returnStock,openIssues,findIssueClients} from "../lib/inventory-stock-issue.server";
import {InventoryStockIssue} from "../components/InventoryStockIssue";
import {InventoryLedger} from "../components/InventoryLedger";
import {downloadCsv} from "../lib/csv-download";
import {InventoryLabelScanner} from "../components/InventoryLabelScanner";
import {InventoryWorkspaceSettingsPanel} from "../components/InventoryWorkspaceSettingsPanel";
import {inventoryPanelHref,inventoryPanels,inventoryWorkspace,type InventoryPanel} from "../lib/inventory-navigation";
import {inventoryPolicy,inventoryUnavailable,inventoryItemAllowed,inventoryExclusionOptions,blockedByInventoryPolicy} from "../lib/inventory-usage-policy.server";
import {inventoryWorkspaceSettingsAccess,saveInventoryWorkspaceSettings} from "../lib/inventory-workspace-settings.server";
import { StudioTable } from "../components/StudioTable";
import { InventoryVendorsPanel } from "../components/InventoryVendorsPanel";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useEffect, useState } from "react";
import type { ActionFunctionArgs,LoaderFunctionArgs } from "react-router";
import { data,Form,Link,useActionData,useLoaderData } from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import { getStaffSession, hasPermission,isSameOrigin, type AuthEnv } from "../lib/auth.server";

import {action as postPos,loader as readPos,InventoryPosView} from "./inventory-pos";
import {action as postCatalog,loader as readCatalog,IndustryCatalogView} from "./inventory-industry";
import {inventoryGlobalAccess} from "../lib/inventory-workspace-scope.server";
import {installationTenant} from "../lib/installation-identity.server";
import {inventorySetupAccess,readInventorySetup} from "../lib/enterprise-inventory.server";
import {createManualInventoryProduct} from "../lib/inventory-manual-product.server";
import {inventoryVendor,inventoryVendors,saveInventoryVendor,type InventoryVendor} from "../lib/inventory-vendor-directory.server";
import {inventoryVendorLinksReady,readVendorPurchaseFinance,postVendorPurchasePayable,postVendorPurchasePayment} from "../lib/inventory-vendor-finance.server";
import {fixedProductField} from "../lib/inventory-products.server";

type Branch = { id: number; name: string; code: string };
type StockItem = { id: number; name: string; sku: string | null; category: string; unit: string; min_quantity: number; quantity: number; reserved_quantity: number };
type SerialUnit = { id: number; branch_id:number; product_name: string; serial_number: string; mac_address: string | null; status: string; warranty_expires_at: string | null };
type CategorySummary = { name: string; products: number; on_hand: number; reserved: number };
type StockStats={items:number;value:number;low:number};
type StockResponse = { success: boolean; stats?:StockStats; branches?: Branch[]; items?: StockItem[]; error?: string };

const workspace=inventoryWorkspace;
const privateHeaders={"Cache-Control":"private, no-store"};
export function headers(){return privateHeaders;}
type Panel=InventoryPanel;
function requestedPanel(request:Request):Panel{
 const value=new URL(request.url).searchParams.get("tab");
 return inventoryPanels.find(panel=>panel.id===value)?.id??"overview";
}
const panelUrl=inventoryPanelHref;

async function access({context,request}:LoaderFunctionArgs|ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request,false,{throwOnError:true});
 if(!session)throw new Response("Authentication required",{status:401,headers:privateHeaders});
 const admin=await inventoryGlobalAccess(env,session);
 if(!admin&&!hasPermission(session,"inventory.view"))throw new Response("Inventory view permission required",{status:403,headers:privateHeaders});
 // Writes here combine inventory, installation setup and document views. Do not
 // convert an ERP branch or POP administrator into an installation-level writer.
 const canSell=admin&&hasPermission(session,"inventory.pos.manage");
 const canVendors=admin&&hasPermission(session,"inventory.manage");
 const canVendorFinance=canVendors&&hasPermission(session,"finance.journal.manage");
 const {tenant,settings}=await inventoryPolicy(env);
 const canSettings=await inventoryWorkspaceSettingsAccess(env,session);
 return {env,session,admin,canSell,canVendors,canVendorFinance:canVendorFinance&&settings.flags.vendorLinks,settings,tenant,canSettings};
}

export async function loader(args:LoaderFunctionArgs){
 const {env,session,admin,canSell,canVendors,canVendorFinance,settings,canSettings,tenant}=await access(args), panel=requestedPanel(args.request);
 if(panel==="settings"?!canSettings:!settings.flags.inventory||panel==="pos"&&(!canSell||!settings.flags.pos)||panel==="catalog"&&(!admin||!settings.flags.industryCatalog)||panel==="vendors"&&!canVendors)
   throw inventoryUnavailable();
 const exclusionOptions=panel==="settings"?await inventoryExclusionOptions(env).catch(()=>undefined):undefined;
 const params=new URL(args.request.url).searchParams;
 const vendorSearch=(params.get("q")??"").trim().slice(0,140);
 const rawVendorStatus=params.get("status");
 const vendorStatus:"all"|"active"|"inactive"=rawVendorStatus==="active"||rawVendorStatus==="inactive"?rawVendorStatus:"all";
 const stockVendorSearch=(params.get("vendor_q")??"").trim().slice(0,140);
 let vendorDirectory:InventoryVendor[]=[];
 let selectedVendor:InventoryVendor|null=null;
 let stockVendors:InventoryVendor[]|undefined;
 let stockVendorLinksUnavailable=false;
 let vendorLedger:Awaited<ReturnType<typeof readVendorPurchaseFinance>>|null=null;
 let vendorLedgerReady=false;
 const canSetup=admin&&settings.flags.industryCatalog;
 let pos:Awaited<ReturnType<typeof readPos>>|null=null;
 let catalog:Awaited<ReturnType<typeof readCatalog>>["data"]|null=null;
 let manualRef:string|null=null;
 let featureUnavailable=false;
 if((panel==="pos"||panel==="stock")&&canSell){
   try{
     pos=await readPos(args,panel==="pos"?"sale":"purchase");
     if(pos.selected&&pos.selected.kind!==(panel==="pos"?"sale":"purchase"))
       throw new Response("Document unavailable in this section",{status:404,headers:privateHeaders});
     if(panel==="stock"&&!pos.selected&&settings.flags.vendorLinks){
       stockVendorLinksUnavailable=!await inventoryVendorLinksReady(env.DB);
       if(!stockVendorLinksUnavailable)stockVendors=await inventoryVendors(env.DB,await installationTenant(env),stockVendorSearch,true);
     }
     if(panel==="stock"&&hasPermission(session,"inventory.manage")){
       const tenant=await installationTenant(env);
       const ready=await inventorySetupAccess(env).then(()=>readInventorySetup(env.DB,tenant)).catch(()=>null);
       const productSchema=await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inv_products'").first();
       if(ready&&productSchema)manualRef=crypto.randomUUID();
     }
   }catch(error){
     if(error instanceof Response)throw error;
     if(!/no such table:/i.test(String(error)))throw error;
     featureUnavailable=true;
   }
 }
 if(panel==="catalog"&&admin){
   try{catalog=(await readCatalog(args)).data;}
   catch(error){if(!(error instanceof Response)||![403,404].includes(error.status))throw error;featureUnavailable=true;}
 }
 if(panel==="vendors"&&canVendors){
   await inventorySetupAccess(env);
   if(!await readInventorySetup(env.DB,tenant))featureUnavailable=true;
   else{
     [vendorDirectory,vendorLedgerReady]=await Promise.all([inventoryVendors(env.DB,tenant,vendorSearch,false,vendorStatus),settings.flags.vendorLinks?inventoryVendorLinksReady(env.DB):Promise.resolve(false)]);
     const id=params.get("vendor");
     if(id){
       selectedVendor=await inventoryVendor(env.DB,tenant,id);
       if(!selectedVendor||vendorStatus==="active"&&selectedVendor.status!==1||vendorStatus==="inactive"&&selectedVendor.status!==0)
         throw new Response("Vendor unavailable",{status:404,headers:privateHeaders});
       if(canVendorFinance&&vendorLedgerReady) vendorLedger=await readVendorPurchaseFinance(env.DB,tenant,selectedVendor.id);
     }
   }
 }
 const issue=panel==="stock"&&canVendors&&hasPermission(session,"inventory.manage")&&pos&&!pos.selected&&await stockIssueReady(env.DB)
  ?{ref:crypto.randomUUID(),staff:await issueStaff(env.DB),open:await openIssues(env,{tenant,policy:settings})}:null;
 return data({issue,panel,canSell,canSetup,pos,catalog,manualRef,featureUnavailable,canVendors,canVendorFinance,canSettings,exclusionOptions,
   policy:panel==="settings"?settings:{flags:settings.flags,rules:settings.rules,categories:settings.categories,units:settings.units},
   vendorDirectory,selectedVendor,stockVendors,stockVendorLinksUnavailable,vendorSearch,vendorStatus,stockVendorSearch,vendorLedger,vendorLedgerReady,stockOperationRefs:panel==="stock"&&canVendors?{transfer:crypto.randomUUID(),assign:crypto.randomUUID()}:null},{headers:privateHeaders});
}

function workspaceResult(result:Awaited<ReturnType<typeof postPos>|ReturnType<typeof postCatalog>>,panel:Panel,request:Request){
 if(!(result instanceof Response)||result.status<300||result.status>=400)return result;
 const location=result.headers.get("Location");
 if(!location)return result;
 const source=new URL(request.url),to=new URL(location,source);
 if(to.origin!==source.origin||!["/inventory/pos","/inventory/industry"].includes(to.pathname))return result;
 to.searchParams.set("tab",panel);
 const headers=new Headers(result.headers);
 headers.set("Location",workspace+to.search);
 return new Response(null,{status:result.status,headers});
}

export async function action(args:ActionFunctionArgs){
 const {request}=args;
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403,headers:privateHeaders});
 const {env,session,admin,canSell,canVendors,canVendorFinance,settings,tenant,canSettings}=await access(args),panel=requestedPanel(request);
 if(panel==="settings"){
   if(!canSettings)throw inventoryUnavailable();
   const form=await request.formData();
   if(form.get("intent")==="sync-inventory-locations"){
     if(!settings.flags.inventory)throw inventoryUnavailable();
     await inventorySetupAccess(env);
     return data({locationSync:await syncInventoryLocations(env.DB,tenant,session.staffId)},{headers:privateHeaders});
   }
   const options=form.get("intent")==="inventory-exclusions-save"?await inventoryExclusionOptions(env):null;
   await saveInventoryWorkspaceSettings(env.DB,tenant,session.staffId,form,options?{branchIds:options.branches.map(b=>b.id),itemIds:options.items.map(i=>i.id)}:undefined);
   return data({settingsSaved:true},{headers:privateHeaders});
 }
 if(!settings.flags.inventory||panel==="pos"&&!settings.flags.pos||panel==="catalog"&&!settings.flags.industryCatalog)throw inventoryUnavailable();
 if((panel==="pos"||panel==="stock")&&!canSell||panel==="catalog"&&!admin||panel==="overview")
   throw new Response("Inventory operation denied",{status:403,headers:privateHeaders});
 if(panel==="vendors"){
   if(!canVendors)throw new Response("Inventory vendor permission required",{status:403,headers:privateHeaders});
   const tenant=await inventorySetupAccess(env);
   if(!await readInventorySetup(env.DB,tenant))throw new Response("Inventory setup unavailable",{status:409,headers:privateHeaders});
   const form=await request.formData(),intent=form.get("intent");
   if(intent==="vendor-create"||intent==="vendor-edit")
     return data({vendorMessage:await saveInventoryVendor(env.DB,tenant,session.staffId,form)},{headers:privateHeaders});
   if(intent!=="vendor-post-payable"&&intent!=="vendor-pay")throw new Response("Invalid vendor operation",{status:400,headers:privateHeaders});
   if(!settings.flags.vendorLinks)throw inventoryUnavailable();
   if(!canVendorFinance)throw new Response("Finance journal permission required",{status:403,headers:privateHeaders});
   if(!await inventoryVendorLinksReady(env.DB))throw new Response("Vendor ledger schema unavailable",{status:409,headers:privateHeaders});
   const vendorId=new URL(request.url).searchParams.get("vendor")??"",purchaseId=Number(form.get("purchase_id"));
   if(!Number.isSafeInteger(purchaseId)||purchaseId<1||
      !await env.DB.prepare("SELECT 1 FROM inv_vendor_purchase_links WHERE tenant_id=? AND vendor_id=? AND purchase_id=?")
       .bind(tenant,vendorId,purchaseId).first())
     throw new Response("Linked vendor purchase unavailable",{status:404,headers:privateHeaders});
   const input={tenant,actor:session.staffId,purchaseId,postedOn:String(form.get("date")??"")};
   const result=intent==="vendor-post-payable"?await postVendorPurchasePayable(env.DB,input):
     await postVendorPurchasePayment(env.DB,{...input,amountMinor:fixedProductField(form.get("amount"),2),requestRef:String(form.get("payment_ref")??"").trim()});
   return data({vendorMessage:result.created?(intent==="vendor-post-payable"?"Payable posted in accounting journal.":"Payment recorded in accounting journal. No funds were sent."):"Already recorded. No duplicate posting was made."},{headers:privateHeaders});
 }
 if(panel==="catalog")return workspaceResult(await postCatalog(args),panel,request);
 if(Number(request.headers.get("content-length")||0)>262144)throw new Response("Inventory request exceeds the upload limit",{status:413,headers:privateHeaders});
 const form=await request.clone().formData(),intent=form.get("intent");
 if(panel==="stock"&&(intent==="transfer-stock"||intent==="assign-device")){
   if(!canVendors||!hasPermission(session,"inventory.manage"))throw inventoryUnavailable();
   await inventorySetupAccess(env);
   const scope={env,tenant,actor:session.staffId,policy:settings};
   try{
     const created=intent==="transfer-stock"?await transferInventoryStock(env.DB,scope,form):await assignInventoryDevice(env.DB,scope,form);
     return data({stockOperationMessage:created?(intent==="transfer-stock"?"Stock transferred.":"Device assigned to client."):"Already recorded; no duplicate stock movement."},{headers:privateHeaders});
   }catch(error){if(error instanceof Response&&[400,404,409].includes(error.status))return data({stockOperationMessage:await error.text()||"Operation unavailable"},{status:error.status,headers:privateHeaders});throw error;}
 }
 if(panel==="stock"&&(intent==="issue-stock"||intent==="return-stock"||intent==="issue-client-lookup")){
   if(!canVendors||!hasPermission(session,"inventory.manage")||!await stockIssueReady(env.DB))throw inventoryUnavailable();
   if(intent==="issue-client-lookup"){
     if(!hasPermission(session,"customers.view"))throw inventoryUnavailable();
     const query=String(form.get("query")??"").trim();
     return data({clientQuery:query,clients:await findIssueClients(env.DB,query)},{headers:privateHeaders});
   }
   if(form.get("target_kind")==="client"&&!hasPermission(session,"customers.view"))throw inventoryUnavailable();
   const scope={env,tenant,actor:session.staffId,policy:settings};
   try{
     const saved=intent==="issue-stock"?await issueStock(env.DB,scope,form):await returnStock(env.DB,scope,form);
     return data({stockIssueMessage:!saved?"Already recorded; no duplicate stock movement.":intent==="issue-stock"?"Stock issued.":"Stock returned."},{headers:privateHeaders});
   }catch(error){if(error instanceof Response&&[400,404,409].includes(error.status))return data({stockIssueMessage:await error.text()||"Operation unavailable"},{status:error.status,headers:privateHeaders});throw error;}
 }
 if(panel==="stock"&&intent==="create-manual-product"){
   if(!hasPermission(session,"inventory.manage"))throw new Response("Inventory management permission required",{status:403,headers:privateHeaders});
   const tenant=await installationTenant(env);
   if(!await inventorySetupAccess(env).then(()=>readInventorySetup(env.DB,tenant)).catch(()=>null))
     throw new Response("Inventory setup unavailable",{status:409,headers:privateHeaders});
   const branch=Number(form.get("branch"));
   if(settings.hiddenBranchIds.includes(branch)||!inventoryItemAllowed(settings,{category:String(form.get("category")??""),unit:String(form.get("unit")??"")}))throw blockedByInventoryPolicy();
   if(!Number.isSafeInteger(branch)||branch<1||!await env.DB.prepare("SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1").bind(branch).first())
     throw new Response("Select an active inventory branch",{status:400,headers:privateHeaders});
   const result=await createManualInventoryProduct(env.DB,{tenant,actor:session.staffId,branch},form);
   return data({productCreated:result.created},{headers:privateHeaders});
 }
 const expected=panel==="pos"?"sale":"purchase";
 const nonDocument=panel==="pos"&&["crm-lookup","subscriber-lookup","public-issue","public-revoke","sale-cash"].includes(String(intent));
 if(!nonDocument&&(intent!==null||form.get("kind")!==expected))throw new Response("Invalid inventory operation",{status:400,headers:privateHeaders});
 return workspaceResult(await postPos(args),panel,request);
}

export default function JosInventory() {
  const {t}=useUiLanguage();
  const {issue,panel,canSell,canSetup,pos,catalog,manualRef,featureUnavailable,canVendors,canVendorFinance,policy,canSettings,exclusionOptions,
    vendorDirectory,selectedVendor,stockVendors,stockVendorLinksUnavailable,vendorSearch,vendorStatus,stockVendorSearch,vendorLedger,vendorLedgerReady,stockOperationRefs}=useLoaderData<typeof loader>();
  const feedback=useActionData<typeof action>();
  const posFeedback=feedback&&"error" in feedback?feedback:undefined;
  const catalogFeedback=feedback&&("products" in feedback||"categories" in feedback)?feedback:undefined;
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [categoryLoading, setCategoryLoading] = useState(true);
  const [categoryError, setCategoryError] = useState("");
  const [serials, setSerials] = useState<SerialUnit[]>([]);
  const [serialError, setSerialError] = useState("");
  const [serialLoading, setSerialLoading] = useState(true);
  const [categoryFilter,setCategoryFilter]=useState(""),[serialStatus,setSerialStatus]=useState(""),[serialTotal,setSerialTotal]=useState<number|null>(null),[stockStats,setStockStats]=useState<StockStats|null>(null);
  const [lowOnly, setLowOnly] = useState(false);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const receiptId=pos?.selected?.id;
  useEffect(() => {
    if(panel!=="overview"&&panel!=="stock")return;
    const controller = new AbortController();
    setLoading(true);
    setItems([]);setCategories([]);setSerials([]);setStockStats(null);setSerialTotal(null);
    setError("");setCategoryError("");setSerialError("");setSerialLoading(policy.flags.serialTracking&&(panel==="stock"||panel==="overview"));setCategoryLoading(panel==="overview");
    fetch("/api/jos-inventory" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as StockResponse;
        if (!response.ok || !data.success) throw new Error(data.error || "Inventory unavailable");
        setBranches(data.branches || []);
        setItems(data.items || []);
        setStockStats(data.stats??null);
        setError("");
      })
      .catch(err => { if (!controller.signal.aborted) { setError(err instanceof Error ? err.message : "Inventory unavailable"); setItems([]); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    if(panel==="overview")fetch("/api/jos-inventory/categories" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as { success: boolean; categories?: CategorySummary[]; error?: string };
        if (!response.ok || !data.success) throw new Error(data.error || "Category summary unavailable");
        setCategories(data.categories || []);
        setCategoryError("");
      })
      .catch(err => { if (!controller.signal.aborted) { setCategories([]); setCategoryError(err instanceof Error ? err.message : "Category summary unavailable"); } })
      .finally(()=>{if(!controller.signal.aborted)setCategoryLoading(false);});
    if(policy.flags.serialTracking&&(panel==="stock"||panel==="overview"))fetch("/api/jos-inventory/serials" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => { const data = await response.json() as { success: boolean; units?: SerialUnit[]; total?:number; error?: string }; if (!response.ok || !data.success) throw new Error(data.error || "Serial registry unavailable"); setSerials(data.units || []);setSerialTotal(data.total??null); setSerialError(""); })
      .catch(err => { if (!controller.signal.aborted) { setSerials([]); setSerialError(err instanceof Error ? err.message : "Serial registry unavailable"); } })
      .finally(()=>{if(!controller.signal.aborted)setSerialLoading(false);});
    return () => controller.abort();
  }, [branch,panel,receiptId,policy.flags.serialTracking,stockOperationRefs?.transfer]);
  const isLow=(i:StockItem)=>i.quantity - i.reserved_quantity <= (policy.rules.lowStockThreshold||i.min_quantity),lowItems=items.filter(isLow);
  const visibleItems = items.filter(i => (!categoryFilter||i.category===categoryFilter)&&(!lowOnly || isLow(i)) && (!search.trim() || [i.name, i.sku || "", i.category].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))));
  function exportCsv() {
    const rows = [
      ["Product", "SKU", "Category", "On hand", "Reserved", "Available", "Unit"],
      ...visibleItems.map(i => [i.name, i.sku || "", i.category, i.quantity, i.reserved_quantity, i.quantity - i.reserved_quantity, i.unit])
    ];
    downloadCsv("jos-inventory-stock.csv",rows);
  }
  return <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
    <header><p className="mb-2 text-sm opacity-75">{t("Inventory & POS")} / {t(inventoryPanels.find(entry=>entry.id===panel)?.label??"Inventory & POS")}</p>
      <h1 className="text-2xl font-bold">{t(panel==="stock"?"Inventory & POS":inventoryPanels.find(entry=>entry.id===panel)?.label??"Inventory & POS")}</h1>
    </header>
    <nav aria-label={t("Inventory sections")} className="flex gap-2 overflow-x-auto border-b print:hidden sm:gap-3">
      {inventoryPanels.filter(({id})=>id==="settings"?canSettings:policy.flags.inventory&&
        (id==="pos"?canSell&&policy.flags.pos:id==="catalog"?canSetup:id==="vendors"?canVendors:true)).map(({id,label})=>
       <Link key={id} to={panelUrl(id)} aria-current={panel===id?"page":undefined} className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-2 py-3 text-sm aria-[current=page]:border-[var(--erp-primary,#2563eb)] aria-[current=page]:font-semibold aria-[current=page]:text-[color:var(--erp-primary,#2563eb)]"><InventoryMenuIcon panel={id}/>{t(label)}</Link>)}
    </nav>
    {panel==="settings"&&canSettings&&"revision" in policy&&<>
      {policy.flags.inventory&&<section className="support-workspace" data-section-key="inventory-location-sync">
       <h2>{t("Branch / POP / Reseller locations")}</h2><p>{t("Sync existing active ERP locations and new branches or POPs into Inventory without changing their stock or access grants.")}</p>
       <Form method="post" action={panelUrl("settings")}><button name="intent" value="sync-inventory-locations">{t("Sync inventory locations")}</button></Form>
       {feedback&&"locationSync" in feedback&&<p role="status">{t("Locations synced.")} {feedback.locationSync}</p>}
      </section>}
      <InventoryWorkspaceSettingsPanel settings={policy} action={panelUrl("settings")} exclusionOptions={exclusionOptions}/>
    </>}
    {feedback&&"settingsSaved" in feedback&&<p role="status">{t("Inventory settings saved.")}</p>}
    {featureUnavailable&&<p role="status">{t("This section requires the existing Inventory setup and license.")}</p>}
    {panel==="pos"&&pos&&<InventoryPosView key="sale" d={pos} result={posFeedback} workspacePolicy={policy} mode="sale" workspace={panelUrl("pos")}/>}
    {panel==="catalog"&&catalog&&<IndustryCatalogView key="catalog" catalog={catalog} imported={catalogFeedback} workspace={panelUrl("catalog")}/>}
    {panel==="vendors"&&canVendors&&!featureUnavailable&&<InventoryVendorsPanel base={panelUrl("vendors")} vendors={vendorDirectory} selected={selectedVendor} search={vendorSearch} status={vendorStatus}
      ledger={vendorLedger} ledgerReady={vendorLedgerReady} canFinance={canVendorFinance} showLedger={policy.flags.vendorLinks}
      message={feedback&&"vendorMessage" in feedback?feedback.vendorMessage:undefined}/>}
    {panel==="stock"&&<>
      {issue&&pos&&<InventoryStockIssue key={issue.ref} action={panelUrl("stock")} requestRef={issue.ref} branches={pos.branches} items={pos.items} staff={issue.staff} open={issue.open} policy={policy}
        message={feedback&&"stockIssueMessage" in feedback?feedback.stockIssueMessage:undefined}/>}
      {!issue&&stockOperationRefs&&pos&&!pos.selected&&!!pos.branches?.length&&!!pos.items?.length&&(policy.flags.stockTransfer||policy.flags.serialTracking&&policy.flags.subscriberDeviceLink)&&
       <section className="support-workspace" data-section-key="inventory-stock-operations">
        <h2>{t("Stock transfer & client device assignment")}</h2>
        {feedback&&"stockOperationMessage" in feedback&&<p role="status">{t(feedback.stockOperationMessage)}</p>}
        {([{kind:"transfer-stock",ref:stockOperationRefs.transfer,title:"Transfer stock",enabled:policy.flags.stockTransfer},{kind:"assign-device",ref:stockOperationRefs.assign,title:"Assign serialized device",enabled:policy.flags.serialTracking&&policy.flags.subscriberDeviceLink}] as const).filter(op=>op.enabled).map(op=>
          <Form key={op.ref} method="post" action={panelUrl("stock")} className="expired-grid">
           <h3>{t(op.title)}</h3><input type="hidden" name="ref" value={op.ref}/>
           <label>{t("From inventory location")}<select name="from" required defaultValue=""><option value="">{t("Choose location")}</option>{pos.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
           {op.kind==="transfer-stock"?<><label>{t("Destination POP / Reseller / Branch")}<select name="to" required defaultValue=""><option value="">{t("Choose location")}</option>{pos.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>{t("Quantity")}<input name="quantity" type="number" defaultValue="1" min=".001" max="1000000" step=".001" required/></label></>:<label>{t("Customer Code")}<input name="customer_code" maxLength={100} required/></label>}
           <label>{t("Product")}<select name="item" required defaultValue=""><option value="">{t("Select product")}</option>{pos.items.map(i=><option value={i.id} key={i.id}>{i.name}{i.sku?" · "+i.sku:""}</option>)}</select></label>
           {policy.flags.serialTracking?<label>{t("Serial Number")}<input name="serial" maxLength={100} required={op.kind==="assign-device"}/></label>:<input type="hidden" name="serial" value=""/>}
           <label><input type="checkbox" name="confirm" value="1" required/> {t(op.kind==="transfer-stock"?"Confirm immediate stock transfer":"Confirm device assignment (no payment or network change)")}</label>
           <button name="intent" value={op.kind}>{t(op.title)}</button>
          </Form>)}
       </section>}
      {manualRef&&pos&&pos.branches.length>0&&<details className="rounded-xl border p-4 expired-editor print:hidden" open={feedback&&"productCreated" in feedback?true:undefined}>
        <summary className="cursor-pointer font-bold">{t("Create a product")}</summary>
        {feedback&&"productCreated" in feedback&&<p role="status">{t(feedback.productCreated?"Product created. Use Stock purchase to add units and serials.":"This submission is already recorded.")}</p>}
        <Form method="post" action={panelUrl("stock")} className="expired-grid">
          <input type="hidden" name="ref" value={manualRef}/>
          <label>{t("Product")}<input name="name" maxLength={120} required/></label>
          <label>{t("Category")}{policy.categories.length?<select name="category" defaultValue="" required><option value="">{t("Choose a category")}</option>{policy.categories.filter(c=>c.active&&(!policy.flags.ispOnly||c.isp)).map(c=><option key={c.id} value={c.name}>{c.name}</option>)}</select>:<input name="category" maxLength={120} required/>}</label>
          <label>{t("Unit")}{policy.units.length?<select name="unit" defaultValue="" required><option value="">{t("Choose a unit")}</option>{policy.units.filter(u=>u.active).map(u=><option key={u.id} value={u.name}>{u.name}</option>)}</select>:<input name="unit" maxLength={30} required/>}</label>
          <label>{t("SKU")}<input name="sku" maxLength={80}/></label>
          <label>{t("Branch")}<select name="branch" required><option value="">{t("Choose a branch")}</option>{pos.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label>{t("Purchase price")}<input name="purchase" type="number" min="0" step=".01" required/></label>
          <label>{t("Selling price")}<input name="selling" type="number" min="0" step=".01" required/></label>
          <button name="intent" value="create-manual-product">{t("Create product")}</button>
        </Form>
      </details>}
      {stockVendorLinksUnavailable&&<p role="status">{t("Saved vendor linking is unavailable. You can still enter a supplier manually; that purchase will not appear in the vendor ledger.")}</p>}
      {pos&&!pos.selected&&stockVendors&&<details className="rounded-xl border p-3 print:hidden" open={stockVendorSearch?true:undefined}>
        <summary className="cursor-pointer font-semibold">{t("Filter active vendors before starting the purchase")}</summary>
        <Form method="get" action={workspace} className="expired-grid">
        <input type="hidden" name="tab" value="stock"/>
        <label>{t("Filter active vendors before starting the purchase")}<input name="vendor_q" type="search" maxLength={140} defaultValue={stockVendorSearch}/></label>
        <button>{t("Find vendors")}</button>
        {stockVendorSearch&&<Link to={panelUrl("stock")}>{t("Clear vendor filter")}</Link>}
      </Form></details>}
      {pos&&<InventoryPosView key="purchase" d={pos} result={posFeedback} workspacePolicy={policy} mode="purchase" vendors={stockVendors}
        workspace={panelUrl("stock")+(stockVendorSearch?"&vendor_q="+encodeURIComponent(stockVendorSearch):"")}/>}
      {canSell&&policy.flags.serialTracking&&<InventorySerialDemo/>}
    </>}
    {(panel==="overview"||panel==="stock")&&<>
    <section className="rounded-xl border bg-white p-4">
      <label htmlFor="jos-branch" className="mb-2 block font-semibold">{t("Branch / POP")}</label>
      <select id="jos-branch" className="w-full rounded-lg border p-2 sm:max-w-sm" value={branch} onChange={e => setBranch(e.target.value)}>
        <option value="">{t("All authorized branches")}</option>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
      </select>
    </section>
    <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-4">
      <label htmlFor="jos-stock-search" className="sr-only">{t("Search inventory")}</label>
      <UnifiedSearchBar id="jos-stock-search" value={search} onQuery={value => setSearch(value)} placeholder={t("Search product, SKU or category")} className="min-w-0 flex-1 rounded-lg border p-2" />
      {panel==="stock"&&<InventoryLabelScanner camera={policy.flags.cameraScan} photo={false} onApply={label=>setSearch(label.code??label.model??"")}/>}
      {panel==="overview"&&<label>{t("Category")}<select value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)}><option value="">{t("All categories")}</option>{categories.map(row=><option key={row.name}>{row.name}</option>)}</select></label>}
      {panel==="overview"&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />{t("Low stock only")}</label>}
      {panel==="overview"&&<button type="button" disabled={loading || !!error || visibleItems.length===0} onClick={exportCsv} className="btn-3d">{t("Export filtered CSV")}</button>}
    </section>
    </>}
    {panel==="overview"&&<>
     <section className="inventory-kpis" aria-label={t("Inventory summary")}>
      <article><strong>{t("Stock value estimate")}</strong><p>{stockStats?new Intl.NumberFormat(undefined,{style:"currency",currency:"BDT"}).format(stockStats.value):"—"}</p></article>
      <article><strong>{t("Total items")}</strong><p>{stockStats?.items??"—"}</p></article>
      <article><strong>{t("Low stock alerts")}</strong><p>{stockStats?.low??"—"}</p></article>
      {policy.flags.serialTracking&&<article><strong>{t("Registered serials / MACs")}</strong><p>{serialTotal??"—"}</p></article>}
     </section>
     {!loading&&!error&&lowItems.length>0&&<section className="inv-low" role="status" data-section-key="inventory-low-stock"><div><strong>{t("Low stock alert")} · {lowItems.length}</strong>
      <p>{lowItems.slice(0,6).map(i=>i.name+" ("+(i.quantity-i.reserved_quantity)+" "+i.unit+")").join(", ")}{lowItems.length>6?" …":""}</p></div>
      <div className="receipt-actions"><button type="button" className="btn-3d" data-variant="plain" aria-pressed={lowOnly} onClick={()=>setLowOnly(!lowOnly)}>{t(lowOnly?"Show all stock":"Show low stock")}</button>{canSell&&<Link className="btn-3d" data-variant="plum" to={panelUrl("stock")}>{t("Purchase stock")}</Link>}</div></section>}
    {loading ? <p role="status">{t("Loading inventory…")}</p> : error ? <p role="alert" className="rounded-lg border p-4 text-red-700">{t(error)}</p> :
      <section className="overflow-x-auto rounded-xl border bg-white">
        <StudioTable tableId="t1" className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-slate-100"><tr><th className="p-3">{t("Product")}</th><th className="p-3">{t("SKU")}</th><th className="p-3">{t("Category")}</th><th className="p-3">{t("On hand")}</th><th className="p-3">{t("Reserved")}</th><th className="p-3">{t("Available")}</th></tr></thead>
          <tbody>{visibleItems.map(i => <tr key={i.id} className="border-t"><td className="p-3 font-medium">{i.name}</td><td className="p-3">{i.sku || "—"}</td><td className="p-3">{i.category}</td><td className="p-3">{i.quantity} {i.unit}</td><td className="p-3">{i.reserved_quantity}</td><td className="p-3">{i.quantity - i.reserved_quantity}</td></tr>)}</tbody>
        </StudioTable>
        {visibleItems.length === 0 && <p className="p-4 text-slate-600">{t("No stock records for the selected branches.")}</p>}
      </section>}
    <section className="overflow-x-auto rounded-xl border bg-white">
      <h2 className="p-4 text-lg font-bold">{t("Category Summary")}</h2>
      {categoryLoading ? <p role="status" className="p-4">{t("Loading category summary…")}</p> : categoryError ? <p role="alert" className="p-4 text-red-700">{t(categoryError)}</p> :
      <StudioTable tableId="t2" className="w-full min-w-[520px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Category")}</th><th className="p-3">{t("Products")}</th><th className="p-3">{t("On hand")}</th><th className="p-3">{t("Reserved")}</th><th className="p-3">{t("Available")}</th></tr></thead>
        <tbody>{categories.filter(v => !search.trim() || v.name.toLowerCase().includes(search.trim().toLowerCase())).map(v => <tr key={v.name} className="border-t"><td className="p-3 font-medium">{v.name}</td><td className="p-3">{v.products}</td><td className="p-3">{v.on_hand}</td><td className="p-3">{v.reserved}</td><td className="p-3">{v.on_hand - v.reserved}</td></tr>)}</tbody>
      </StudioTable>}
      {!categoryLoading && !categoryError && !categories.length && <p className="p-4 text-slate-600">{t("No categories recorded for the selected branches.")}</p>}
    </section>
    </>}
    {policy.flags.serialTracking&&(panel==="stock"||panel==="overview")&&<section className="overflow-x-auto rounded-xl border bg-white">
      <h2 className="p-4 text-lg font-bold">{t("Serial / MAC Device Registry")}</h2>
      {!serialLoading&&!serialError&&!!serials.length&&<label className="p-4">{t("Device status")} <select value={serialStatus} onChange={e=>setSerialStatus(e.target.value)}><option value="">{t("All statuses")}</option>{[...new Set(serials.map(u=>u.status))].sort().map(status=><option key={status} value={status}>{t(status)}</option>)}</select></label>}
      {serialLoading ? <p role="status" className="p-4">{t("Loading inventory…")}</p> : serialError ? <p role="alert" className="p-4 text-red-700">{t(serialError)}</p> :
      <StudioTable tableId="t3" className="w-full min-w-[640px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Device")}</th><th className="p-3">{t("Serial")}</th><th className="p-3">{t("MAC")}</th><th className="p-3">{t("Status")}</th><th className="p-3">{t("Warranty expires")}</th></tr></thead>
        <tbody>{serials.filter(u => (!serialStatus||u.status===serialStatus)&&(!search.trim()||[u.product_name,u.serial_number,u.mac_address||""].some(v=>v.toLowerCase().includes(search.trim().toLowerCase())))).map(u => <tr key={u.id} className="border-t"><td className="p-3">{u.product_name}</td><td className="p-3">{u.serial_number}</td><td className="p-3">{u.mac_address || "—"}</td><td className="p-3">{t(u.status)}</td><td className="p-3">{u.warranty_expires_at || "—"}</td></tr>)}</tbody>
      </StudioTable>}
      {!serialLoading && !serialError && !serials.length && <p className="p-4 text-slate-600">{t("No serial devices recorded.")}</p>}
    </section>}
    {(panel==="overview"||panel==="stock")&&<InventoryLedger key={branch} branch={branch} refresh={issue?.ref??String(receiptId??"")}/>}
  </main>;
}
