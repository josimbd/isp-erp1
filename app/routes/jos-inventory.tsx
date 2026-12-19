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
import {storageProviderKinds} from "../lib/storage-routing-draft.server";
import {dynamicKinds} from "../lib/storage-dynamic.server";
import {inventoryVendor,inventoryVendors,saveInventoryVendor,type InventoryVendor} from "../lib/inventory-vendor-directory.server";
import {inventoryVendorLinksReady,readVendorPurchaseFinance,postVendorPurchasePayable,postVendorPurchasePayment} from "../lib/inventory-vendor-finance.server";
import {fixedProductField} from "../lib/inventory-products.server";

type Branch = { id: number; name: string; code: string };
type StockItem = { id: number; name: string; sku: string | null; category: string; unit: string; min_quantity: number; quantity: number; reserved_quantity: number };
type SerialUnit = { id: number; product_name: string; serial_number: string; mac_address: string | null; status: string; warranty_expires_at: string | null };
type CategorySummary = { name: string; products: number; on_hand: number; reserved: number };
type StockResponse = { success: boolean; branches?: Branch[]; items?: StockItem[]; error?: string };

const workspace="/modules/inventory";
const privateHeaders={"Cache-Control":"private, no-store"};
export function headers(){return privateHeaders;}
const panels=["overview","pos","stock","catalog","vendors"] as const;
type Panel=typeof panels[number];
function requestedPanel(request:Request):Panel{
 const value=new URL(request.url).searchParams.get("tab");
 return panels.find(panel=>panel===value)??"overview";
}
const panelUrl=(panel:Panel)=>workspace+"?tab="+panel;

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
 return {env,session,admin,canSell,canVendors,canVendorFinance};
}

export async function loader(args:LoaderFunctionArgs){
 const {env,session,admin,canSell,canVendors,canVendorFinance}=await access(args), panel=requestedPanel(args.request);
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
 const canStorage=admin||hasPermission(session,"backup.view");
 const canSetup=admin;
 const nonCloudKinds=new Set<string>(["oracle_storage","external_storage","prometheus_grafana"]);
 const storageCount=new Set<string>([...storageProviderKinds,...dynamicKinds].filter(kind=>!nonCloudKinds.has(kind))).size;
 let pos:Awaited<ReturnType<typeof readPos>>|null=null;
 let catalog:Awaited<ReturnType<typeof readCatalog>>["data"]|null=null;
 let manualRef:string|null=null;
 let featureUnavailable=false;
 if((panel==="pos"||panel==="stock")&&canSell){
   try{
     pos=await readPos(args);
     if(pos.selected&&pos.selected.kind!==(panel==="pos"?"sale":"purchase"))
       throw new Response("Document unavailable in this section",{status:404,headers:privateHeaders});
     if(panel==="stock"&&!pos.selected){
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
   const tenant=await inventorySetupAccess(env);
   if(!await readInventorySetup(env.DB,tenant))featureUnavailable=true;
   else{
     [vendorDirectory,vendorLedgerReady]=await Promise.all([inventoryVendors(env.DB,tenant,vendorSearch,false,vendorStatus),inventoryVendorLinksReady(env.DB)]);
     const id=params.get("vendor");
     if(id){
       selectedVendor=await inventoryVendor(env.DB,tenant,id);
       if(!selectedVendor||vendorStatus==="active"&&selectedVendor.status!==1||vendorStatus==="inactive"&&selectedVendor.status!==0)
         throw new Response("Vendor unavailable",{status:404,headers:privateHeaders});
       if(canVendorFinance&&vendorLedgerReady) vendorLedger=await readVendorPurchaseFinance(env.DB,tenant,selectedVendor.id);
     }
   }
 }
 return data({panel,canSell,canSetup,canStorage,storageCount,pos,catalog,manualRef,featureUnavailable,canVendors,canVendorFinance,
   vendorDirectory,selectedVendor,stockVendors,stockVendorLinksUnavailable,vendorSearch,vendorStatus,stockVendorSearch,vendorLedger,vendorLedgerReady},{headers:privateHeaders});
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
 const {env,session,admin,canSell,canVendors,canVendorFinance}=await access(args),panel=requestedPanel(request);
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
 const form=await request.clone().formData(),intent=form.get("intent");
 if(panel==="stock"&&intent==="create-manual-product"){
   if(!hasPermission(session,"inventory.manage"))throw new Response("Inventory management permission required",{status:403,headers:privateHeaders});
   const tenant=await installationTenant(env);
   if(!await inventorySetupAccess(env).then(()=>readInventorySetup(env.DB,tenant)).catch(()=>null))
     throw new Response("Inventory setup unavailable",{status:409,headers:privateHeaders});
   const branch=Number(form.get("branch"));
   if(!Number.isSafeInteger(branch)||branch<1||!await env.DB.prepare("SELECT 1 FROM jos_inventory_branches WHERE id=? AND active=1").bind(branch).first())
     throw new Response("Select an active inventory branch",{status:400,headers:privateHeaders});
   const result=await createManualInventoryProduct(env.DB,{tenant,actor:session.staffId,branch},form);
   return data({productCreated:result.created},{headers:privateHeaders});
 }
 const expected=panel==="pos"?"sale":"purchase";
 const nonDocument=panel==="pos"&&["crm-lookup","public-issue","public-revoke"].includes(String(intent));
 if(!nonDocument&&(intent!==null||form.get("kind")!==expected))throw new Response("Invalid inventory operation",{status:400,headers:privateHeaders});
 return workspaceResult(await postPos(args),panel,request);
}

function csvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export default function JosInventory() {
  const {t}=useUiLanguage();
  const {panel,canSell,canSetup,canStorage,storageCount,pos,catalog,manualRef,featureUnavailable,canVendors,canVendorFinance,
    vendorDirectory,selectedVendor,stockVendors,stockVendorLinksUnavailable,vendorSearch,vendorStatus,stockVendorSearch,vendorLedger,vendorLedgerReady}=useLoaderData<typeof loader>();
  const feedback=useActionData<typeof action>();
  const posFeedback=feedback&&"error" in feedback?feedback:undefined;
  const catalogFeedback=feedback&&("products" in feedback||"categories" in feedback)?feedback:undefined;
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [categoryError, setCategoryError] = useState("");
  const [serials, setSerials] = useState<SerialUnit[]>([]);
  const [serialError, setSerialError] = useState("");
  const [serialLoading, setSerialLoading] = useState(false);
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
    setItems([]);setCategories([]);setSerials([]);
    setError("");setCategoryError("");setSerialError("");setSerialLoading(panel==="stock");
    fetch("/api/jos-inventory" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as StockResponse;
        if (!response.ok || !data.success) throw new Error(data.error || "Inventory unavailable");
        setBranches(data.branches || []);
        setItems(data.items || []);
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
      .catch(err => { if (!controller.signal.aborted) { setCategories([]); setCategoryError(err instanceof Error ? err.message : "Category summary unavailable"); } });
    if(panel==="stock")fetch("/api/jos-inventory/serials" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => { const data = await response.json() as { success: boolean; units?: SerialUnit[]; error?: string }; if (!response.ok || !data.success) throw new Error(data.error || "Serial registry unavailable"); setSerials(data.units || []); setSerialError(""); })
      .catch(err => { if (!controller.signal.aborted) { setSerials([]); setSerialError(err instanceof Error ? err.message : "Serial registry unavailable"); } })
      .finally(()=>{if(!controller.signal.aborted)setSerialLoading(false);});
    return () => controller.abort();
  }, [branch,panel,receiptId]);
  const visibleItems = items.filter(i => (!lowOnly || i.quantity - i.reserved_quantity <= i.min_quantity) && (!search.trim() || [i.name, i.sku || "", i.category].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))));
  function exportCsv() {
    const rows = [
      ["Product", "SKU", "Category", "On hand", "Reserved", "Available", "Unit"],
      ...visibleItems.map(i => [i.name, i.sku || "", i.category, i.quantity, i.reserved_quantity, i.quantity - i.reserved_quantity, i.unit])
    ];
    const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "jos-inventory-stock.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
    <header><h1 className="text-2xl font-bold">{t("Inventory & POS")}</h1></header>
    {(canStorage||canSetup)&&<aside className="rounded-xl border p-4 print:hidden" aria-label={t("Storage and quick setup")}>
      <h2 className="font-semibold">{t("Cloud Storage & Quick Setup")}</h2>
      <p>{storageCount} {t("cloud connector options. Free tiers and quotas depend on the connected account.")}</p>
      <div className="flex flex-wrap gap-4">{canStorage&&<Link className="underline" to="/storage-governance">{t("Storage Settings")}</Link>}{canSetup&&<Link className="underline" to="/settings/master">{t("Master Settings")}</Link>}</div>
    </aside>}
    <nav aria-label={t("Inventory sections")} className="flex flex-wrap gap-2 print:hidden">
      {([["overview","Overview & Stock",true],["pos","Fast POS",canSell],["stock","Stock-In & Serials",true],["catalog","25-Industry Catalog",canSetup],["vendors","Vendors & Suppliers",canVendors]] as const).filter(([, ,allowed])=>allowed).map(([key,label])=>
       <Link key={key} to={panelUrl(key)} aria-current={panel===key?"page":undefined} className="rounded-lg border px-3 py-2 aria-[current=page]:font-bold">{t(label)}</Link>)}
    </nav>
    {featureUnavailable&&<p role="status">{t("This section requires the existing Inventory setup and license.")}</p>}
    {panel==="pos"&&pos&&<InventoryPosView key="sale" d={pos} result={posFeedback} mode="sale" workspace={panelUrl("pos")}/>}
    {panel==="catalog"&&catalog&&<IndustryCatalogView key="catalog" catalog={catalog} imported={catalogFeedback} workspace={panelUrl("catalog")}/>}
    {panel==="vendors"&&canVendors&&!featureUnavailable&&<InventoryVendorsPanel base={panelUrl("vendors")} vendors={vendorDirectory} selected={selectedVendor} search={vendorSearch} status={vendorStatus}
      ledger={vendorLedger} ledgerReady={vendorLedgerReady} canFinance={canVendorFinance}
      message={feedback&&"vendorMessage" in feedback?feedback.vendorMessage:undefined}/>}
    {panel==="stock"&&<>
      {manualRef&&pos&&pos.branches.length>0&&<section className="rounded-xl border p-4 expired-editor">
        <h2 className="font-bold">{t("Create a product")}</h2>
        {feedback&&"productCreated" in feedback&&<p role="status">{t(feedback.productCreated?"Product created. Use Stock purchase to add units and serials.":"This submission is already recorded.")}</p>}
        <Form method="post" action={panelUrl("stock")} className="expired-grid">
          <input type="hidden" name="ref" value={manualRef}/>
          <label>{t("Product")}<input name="name" maxLength={120} required/></label>
          <label>{t("Category")}<input name="category" maxLength={120} required/></label>
          <label>{t("Unit")}<input name="unit" maxLength={30} required/></label>
          <label>{t("SKU")}<input name="sku" maxLength={80}/></label>
          <label>{t("Branch")}<select name="branch" required><option value="">{t("Choose a branch")}</option>{pos.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label>{t("Purchase price")}<input name="purchase" type="number" min="0" step=".01" required/></label>
          <label>{t("Selling price")}<input name="selling" type="number" min="0" step=".01" required/></label>
          <button name="intent" value="create-manual-product">{t("Create product")}</button>
        </Form>
      </section>}
      {stockVendorLinksUnavailable&&<p role="status">{t("Saved vendor linking is unavailable. You can still enter a supplier manually; that purchase will not appear in the vendor ledger.")}</p>}
      {pos&&!pos.selected&&stockVendors&&<Form method="get" action={workspace} className="expired-grid print:hidden">
        <input type="hidden" name="tab" value="stock"/>
        <label>{t("Filter active vendors before starting the purchase")}<input name="vendor_q" type="search" maxLength={140} defaultValue={stockVendorSearch}/></label>
        <button>{t("Find vendors")}</button>
        {stockVendorSearch&&<Link to={panelUrl("stock")}>{t("Clear vendor filter")}</Link>}
      </Form>}
      {pos&&<InventoryPosView key="purchase" d={pos} result={posFeedback} mode="purchase" vendors={stockVendors}
        workspace={panelUrl("stock")+(stockVendorSearch?"&vendor_q="+encodeURIComponent(stockVendorSearch):"")}/>}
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
      {panel==="overview"&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />{t("Low stock only")}</label>}
      {panel==="overview"&&<button type="button" disabled={loading || !!error} onClick={exportCsv} className="rounded-lg bg-blue-800 px-4 py-2 font-semibold text-white disabled:opacity-50">{t("Export filtered CSV")}</button>}
    </section>
    </>}
    {panel==="overview"&&<>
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
      {categoryError ? <p role="alert" className="p-4 text-red-700">{t(categoryError)}</p> :
      <StudioTable tableId="t2" className="w-full min-w-[520px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Category")}</th><th className="p-3">{t("Products")}</th><th className="p-3">{t("On hand")}</th><th className="p-3">{t("Reserved")}</th><th className="p-3">{t("Available")}</th></tr></thead>
        <tbody>{categories.filter(v => !search.trim() || v.name.toLowerCase().includes(search.trim().toLowerCase())).map(v => <tr key={v.name} className="border-t"><td className="p-3 font-medium">{v.name}</td><td className="p-3">{v.products}</td><td className="p-3">{v.on_hand}</td><td className="p-3">{v.reserved}</td><td className="p-3">{v.on_hand - v.reserved}</td></tr>)}</tbody>
      </StudioTable>}
      {!categoryError && !categories.length && <p className="p-4 text-slate-600">{t("No categories recorded for the selected branches.")}</p>}
    </section>
    </>}
    {panel==="stock"&&<section className="overflow-x-auto rounded-xl border bg-white">
      <h2 className="p-4 text-lg font-bold">{t("Serial / MAC Device Registry")}</h2>
      {serialLoading ? <p role="status" className="p-4">{t("Loading inventory…")}</p> : serialError ? <p role="alert" className="p-4 text-red-700">{t(serialError)}</p> :
      <StudioTable tableId="t3" className="w-full min-w-[640px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Device")}</th><th className="p-3">{t("Serial")}</th><th className="p-3">{t("MAC")}</th><th className="p-3">{t("Status")}</th><th className="p-3">{t("Warranty expires")}</th></tr></thead>
        <tbody>{serials.filter(u => !search.trim() || [u.product_name,u.serial_number,u.mac_address || ""].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))).map(u => <tr key={u.id} className="border-t"><td className="p-3">{u.product_name}</td><td className="p-3">{u.serial_number}</td><td className="p-3">{u.mac_address || "—"}</td><td className="p-3">{t(u.status)}</td><td className="p-3">{u.warranty_expires_at || "—"}</td></tr>)}</tbody>
      </StudioTable>}
      {!serialLoading && !serialError && !serials.length && <p className="p-4 text-slate-600">{t("No serial devices recorded.")}</p>}
    </section>}
  </main>;
}
