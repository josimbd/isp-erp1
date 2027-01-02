import {inventoryPolicy,inventoryUnavailable,inventoryItemAllowed,inventoryOpeningRequiresStockIn} from "../lib/inventory-usage-policy.server";
import {inventoryProjectionFilter} from "../lib/inventory-workspace-scope.server";
import {studioWritesFor, studioFieldsFor, pageColumnsFor} from "../lib/ui-fields.server";
import {DynamicCustomFields} from "../components/DynamicCustomFields";
import { useMemo, useState } from "react";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

function authorized(s:any){return s.role==="admin"||s.role==="super_admin"||hasPermission(s,"inventory.manage");}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const staff=await getStaffSession(env,request);
 if(!staff)throw new Response("Authentication required",{status:401});
 if(!authorized(staff)&&!hasPermission(staff,"inventory.view"))throw new Response("Inventory permission required",{status:403});
 if(!(await inventoryPolicy(env)).settings.flags.inventory)throw inventoryUnavailable();
 const projection=await inventoryProjectionFilter(env,"i");
 const query=env.DB.prepare(`SELECT i.id,i.name,i.category,i.sku,i.unit,i.quantity,i.min_quantity,i.unit_price,i.warehouse_location,i.supplier
   FROM inventory_items i WHERE 1=1${projection.sql} ORDER BY i.id DESC LIMIT 200`);
 const items=await (projection.bindings.length?query.bind(...projection.bindings):query).all();
 
 return {hiddenCols:await pageColumnsFor(env,"/inventory/items"),studio:await studioFieldsFor(env,"inventory"),items:items.results||[],canManage:authorized(staff)};
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const staff=await getStaffSession(env,request);
 if(!staff)return Response.json({error:"Authentication required"},{status:401});
 if(!authorized(staff))return Response.json({error:"Inventory manage permission required"},{status:403});
 if(!isSameOrigin(request))return Response.json({error:"Cross-origin request blocked"},{status:403});
 const {settings}=await inventoryPolicy(env);
 if(!settings.flags.inventory)throw inventoryUnavailable();
 const f=await request.formData();
 const field=(key:string,max=120)=>String(f.get(key)||"").trim().slice(0,max);
 const name=field("name"),category=field("category"),sku=field("sku",80)||null,unit=field("unit",30)||"pcs",location=field("location"),supplier=field("supplier");
 const quantity=Number(f.get("quantity")),price=Number(f.get("price"));
 if(!inventoryItemAllowed(settings,{category,unit})||quantity>0&&inventoryOpeningRequiresStockIn(settings,category))return {error:"This item or opening quantity is not allowed by Inventory Settings. Use Stock-In for serialized items."};
 if(!name||!category||!Number.isSafeInteger(quantity)||quantity<0||quantity>100000000||!Number.isFinite(price)||price<0||price>100000000)return {error:"Valid name, category, quantity and price are required."};
 try{
  const studio=await studioWritesFor(env,"inventory",staff.staffId,f,{sql:"SELECT last_insert_rowid() WHERE changes()=1",args:[]});
  const insert=env.DB.prepare("INSERT INTO inventory_items(name,category,sku,unit,quantity,unit_price,total_value,warehouse_location,supplier) VALUES(?,?,?,?,?,?,?,?,?)").bind(name,category,sku,unit,quantity,price,quantity*price,location||null,supplier||null);
  const transaction=env.DB.prepare("INSERT INTO inventory_transactions(item_id,type,quantity,unit_price,reference,staff_id,notes) SELECT last_insert_rowid(),'in',?,?,?,?,'Initial inventory entry' WHERE changes()=1").bind(quantity,price,"initial-stock",staff.staffId);
  await env.DB.batch([insert,...studio,...(quantity>0?[transaction]:[])]);
  return {success:"Inventory item created."};
 }catch(e){console.error("Inventory item creation failed",e);return {error:"Could not create item. Check SKU uniqueness and inventory tables."};}
}

export default function InventoryItems(){
 const {t}=useUiLanguage();
 const {studio,items,canManage,hiddenCols}=useLoaderData<typeof loader>();
 const result=useActionData<typeof action>();
 const show=(id:string)=>!hiddenCols?.includes(id);
 const [query,setQuery]=useState("");
 const [categoryFilter,setCategoryFilter]=useState("all");
 const [stockFilter,setStockFilter]=useState("all");
 const [showCreate,setShowCreate]=useState(false);
 const [pageSize,setPageSize]=useState(25);
 const [page,setPage]=useState(1);

 const categories=useMemo(()=>Array.from(new Set(items.map((x:any)=>String(x.category||"").trim()).filter(Boolean))).sort(),[items]);
 const stats=useMemo(()=>{
  let totalStock=0,lowStock=0,outOfStock=0;
  for(const x of items as any[]){
   const q=Number(x.quantity||0),min=Number(x.min_quantity||0);
   totalStock+=q;
   if(q<=0)outOfStock++;
   else if(min>0&&q<=min)lowStock++;
  }
  return {total:items.length,totalStock,lowStock,outOfStock,categories:categories.length};
 },[items,categories]);

 const filtered=useMemo(()=>{
  const q=query.trim().toLowerCase();
  return (items as any[]).filter((x)=>{
   if(categoryFilter!=="all"&&String(x.category||"")!==categoryFilter)return false;
   const qty=Number(x.quantity||0),min=Number(x.min_quantity||0);
   if(stockFilter==="out"&&qty>0)return false;
   if(stockFilter==="low"&&(qty<=0||min<=0||qty>min))return false;
   if(stockFilter==="ok"&&(qty<=0||(min>0&&qty<=min)))return false;
   if(!q)return true;
   return [x.name,x.category,x.sku,x.warehouse_location,x.supplier].some((v)=>String(v||"").toLowerCase().includes(q));
  });
 },[items,query,categoryFilter,stockFilter]);

 const totalPages=Math.max(1,Math.ceil(filtered.length/pageSize));
 const safePage=Math.min(page,totalPages);
 const paged=filtered.slice((safePage-1)*pageSize,safePage*pageSize);

 return (
  <main className="bl-page" data-erp-style="item:inventory-items">
   <style>{`
.bl-page{width:100%;min-width:0;max-width:100%;color:var(--jos-ink,#24334a);font-size:13px;line-height:1.4}
.bl-page *{box-sizing:border-box}.bl-page :is(h1,h2,p){margin:0}
.bl-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.bl-head h1{font-size:22px;line-height:1.2;font-weight:800;border-left:4px solid #2586f5;padding-left:10px}
.bl-breadcrumb{display:flex;gap:8px;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:7px}
.bl-muted{font-size:11px;color:var(--jos-muted,#64748b)}
.bl-head-actions{display:flex;gap:8px;align-items:center;margin-left:auto;flex-wrap:wrap}
.bl-card{background:var(--jos-paper,#fff);border:1px solid var(--jos-line,#d7ddeb);border-radius:12px;padding:12px;margin-bottom:12px;min-width:0}
.bl-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);padding:8px 12px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;min-height:36px;text-decoration:none}
.bl-blue{background:var(--jos-brand-gradient,linear-gradient(110deg,#5b1b6b,#0074ae));color:#fff;border-color:transparent}
.bl-btn:disabled{opacity:.55;cursor:not-allowed}
.bl-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:12px}
.bl-stat{display:flex;gap:10px;align-items:center;color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:12px;padding:12px 14px;min-width:0;min-height:74px;background:var(--jos-paper,#fff)}
.bl-stat-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:50%;background:var(--jos-wash,#edf4ff);color:#0088CC;font-size:16px;font-weight:800}
.bl-stat[data-status=ok] .bl-stat-icon{color:#169b61;background:#e3f8ed}
.bl-stat[data-status=low] .bl-stat-icon{color:#c68a13;background:#fff5d9}
.bl-stat[data-status=out] .bl-stat-icon{color:#df3d62;background:#ffedf2}
.bl-stat small{font-size:11px;color:var(--jos-muted,#64748b)}
.bl-stat strong{display:block;font-size:20px;line-height:1.2;margin:2px 0;font-variant-numeric:tabular-nums}
.bl-fields{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px}
.bl-field{min-width:0}
.bl-field label{display:block;font-size:11px;color:var(--jos-muted,#64748b);margin-bottom:4px}
.bl-field input,.bl-field select{width:100%;min-width:0;min-height:36px;border:1px solid var(--jos-line,#d7ddeb);border-radius:7px;padding:7px 9px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:12px}
.bl-filterbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.bl-main-filters{display:flex;gap:8px;flex-wrap:wrap;flex:1 1 320px;min-width:0}
.bl-main-filters input[type=search]{flex:1 1 200px;min-width:0;height:36px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;padding:7px 10px;font:inherit;font-size:12px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a)}
.bl-main-filters select{height:36px;border:1px solid var(--jos-line,#d7ddeb);border-radius:8px;padding:6px 8px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);font:inherit;font-size:12px}
.bl-roster-card{padding:0}
.bl-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid var(--jos-line,#d7ddeb)}
.bl-page-size{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--jos-muted,#64748b)}
.bl-page-size select{height:32px;min-width:58px;background:var(--jos-paper,#fff);color:var(--jos-ink,#24334a);border:1px solid var(--jos-line,#d7ddeb);border-radius:6px;padding:4px 6px}
.bl-wrap{max-width:100%;overflow-x:auto}
.bl-table{border-collapse:collapse;width:100%;font-size:12px}
.bl-table :is(td,th){padding:10px 12px;text-align:left;border-bottom:1px solid var(--jos-line,#d7ddeb)}
.bl-table th{font-size:11px;color:var(--jos-muted,#64748b);font-weight:700;background:var(--jos-wash,#f8fafc)}
.bl-pill{display:inline-flex;align-items:center;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:700;background:var(--jos-wash,#eef3f8);color:var(--jos-ink,#24334a)}
.bl-paid{color:#166534;background:#e6f7ed}
.bl-due{color:#b42335;background:#ffedf0}
.bl-warn{color:#b5790b;background:#fff5d9}
.bl-mobile-cards{display:none}
.bl-pages{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px;flex-wrap:wrap;font-size:11px;color:var(--jos-muted,#64748b)}
.bl-pages-nav{display:flex;gap:5px;align-items:center}
@media(max-width:900px){.bl-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.bl-fields{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){
 .bl-head-actions{margin:0}.bl-fields{grid-template-columns:1fr}
 .bl-wrap{display:none}
 .bl-mobile-cards{display:grid;gap:8px;padding:10px}
 .bl-mcard{border:1px solid var(--jos-line,#d7ddeb);border-radius:10px;padding:10px;background:var(--jos-paper,#fff);display:grid;gap:6px}
 .bl-mcard-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
 .bl-mcard-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;font-size:11px}
 .bl-main-filters input[type=search]{font-size:16px}
}
   `}</style>

   <header className="bl-topbar" data-staff-head>
    <div className="bl-head">
     <div>
      <div className="bl-breadcrumb"><span>{t("Inventory")}</span><span>›</span><strong>{t("Inventory Items")}</strong></div>
      <h1>{t("Inventory Items")}</h1>
      <p className="bl-muted">{t("Stock catalog. Device assignment, MAC Lock/Unlock and branch transfers require separate verified workflows.")}</p>
     </div>
     <div className="bl-head-actions">
      {canManage && (
       <button type="button" className="bl-btn bl-blue" onClick={()=>setShowCreate((v)=>!v)}>
        {showCreate ? t("Close Form") : `＋ ${t("Add Inventory Item")}`}
       </button>
      )}
      <Link className="bl-btn" to="/customers/new">{t("Add New Client")}</Link>
     </div>
    </div>
   </header>

   <section className="bl-stats">
    <div className="bl-stat"><span className="bl-stat-icon">▣</span><div><small>{t("Total Items")}</small><strong>{stats.total}</strong></div></div>
    <div className="bl-stat" data-status="ok"><span className="bl-stat-icon">✓</span><div><small>{t("Total Stock")}</small><strong>{stats.totalStock}</strong></div></div>
    <div className="bl-stat" data-status="low"><span className="bl-stat-icon">!</span><div><small>{t("Low Stock")}</small><strong>{stats.lowStock}</strong></div></div>
    <div className="bl-stat" data-status="out"><span className="bl-stat-icon">×</span><div><small>{t("Out of Stock")}</small><strong>{stats.outOfStock}</strong></div></div>
   </section>

   {result && (
    <div className="bl-card" role="status">
     <strong style={{color:result.error?"#b42335":"#166534"}}>{t(result.error||result.success||"")}</strong>
    </div>
   )}

   {canManage && showCreate && (
    <section className="bl-card">
     <Form method="post">
      <div className="bl-fields">
       <div className="bl-field"><label>{t("Item name")} *</label><input name="name" placeholder={t("Item name")} required maxLength={120}/></div>
       <div className="bl-field"><label>{t("Category")} *</label><input name="category" placeholder={t("Category (ONU, Router, Cable)")} required maxLength={120}/></div>
       <div className="bl-field"><label>{t("Unique SKU")}</label><input name="sku" placeholder={t("Unique SKU")}/></div>
       <div className="bl-field"><label>{t("Unit")}</label><input name="unit" defaultValue="pcs" placeholder={t("Unit")}/></div>
       <div className="bl-field"><label>{t("Quantity")} *</label><input name="quantity" type="number" min="0" step="1" defaultValue="0" required/></div>
       <div className="bl-field"><label>{t("Price")} *</label><input name="price" type="number" min="0" step="0.01" defaultValue="0" required/></div>
       <div className="bl-field"><label>{t("Warehouse location")}</label><input name="location" placeholder={t("Warehouse location")}/></div>
       <div className="bl-field"><label>{t("Supplier")}</label><input name="supplier" placeholder={t("Supplier")}/></div>
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:10}}>
       <button type="button" className="bl-btn" onClick={()=>setShowCreate(false)}>{t("Cancel")}</button>
       {studio&&<DynamicCustomFields view={studio}/>}<button type="submit" className="bl-btn bl-blue">{t("Add Inventory Item")}</button>
      </div>
     </Form>
    </section>
   )}

   <section className="bl-filterbar">
    <div className="bl-main-filters">
     <input
      type="search"
      value={query}
      onChange={(e)=>{setQuery(e.target.value);setPage(1);}}
      placeholder={t("Search item, category, SKU, warehouse, supplier...")}
      aria-label={t("Search inventory")}
     />
     <select value={categoryFilter} onChange={(e)=>{setCategoryFilter(e.target.value);setPage(1);}} aria-label={t("Category")}>
      <option value="all">{t("All Categories")}</option>
      {categories.map((c)=><option key={c} value={c}>{c}</option>)}
     </select>
     <select value={stockFilter} onChange={(e)=>{setStockFilter(e.target.value);setPage(1);}} aria-label={t("Stock Status")}>
      <option value="all">{t("All Stock")}</option>
      <option value="ok">{t("In Stock")}</option>
      <option value="low">{t("Low Stock")}</option>
      <option value="out">{t("Out of Stock")}</option>
     </select>
    </div>
   </section>

   <section className="bl-card bl-roster-card">
    <div className="bl-toolbar">
     <span className="bl-muted">{t("Showing")} <b>{paged.length}</b> / <b>{filtered.length}</b></span>
     <label className="bl-page-size">
      {t("Rows")}
      <select value={pageSize} onChange={(e)=>{setPageSize(Number(e.target.value));setPage(1);}}>
       {[10,25,50,100].map((n)=><option key={n} value={n}>{n}</option>)}
      </select>
     </label>
    </div>

    <div className="bl-wrap">
     <table className="bl-table">
      <thead>
       <tr>
        {[["name","Item"],["category","Category"],["sku","SKU"],["unit","Unit"],["quantity","Stock"],["unit_price","Price"],["warehouse_location","Warehouse"],["supplier","Supplier"]].filter(([id])=>show(id)).map(([id,label])=><th key={id}>{t(label)}</th>)}
       </tr>
      </thead>
      <tbody>
       {paged.map((x:any)=>{
        const qty=Number(x.quantity||0),min=Number(x.min_quantity||0);
        const pillClass=qty<=0?"bl-pill bl-due":(min>0&&qty<=min)?"bl-pill bl-warn":"bl-pill bl-paid";
        return (
         <tr key={x.id}>
          {show("name")&&<td><strong>{x.name??"—"}</strong></td>}
          {show("category")&&<td>{x.category??"—"}</td>}
          {show("sku")&&<td>{x.sku??"—"}</td>}
          {show("unit")&&<td>{x.unit??"—"}</td>}
          {show("quantity")&&<td><span className={pillClass}>{qty}</span></td>}
          {show("unit_price")&&<td>{x.unit_price??"—"}</td>}
          {show("warehouse_location")&&<td>{x.warehouse_location??"—"}</td>}
          {show("supplier")&&<td>{x.supplier??"—"}</td>}
         </tr>
        );
       })}
       {!paged.length && <tr><td colSpan={8} className="bl-muted" style={{textAlign:"center",padding:20}}>{t("No inventory items found.")}</td></tr>}
      </tbody>
     </table>
    </div>

    <div className="bl-mobile-cards">
     {paged.map((x:any)=>{
      const qty=Number(x.quantity||0),min=Number(x.min_quantity||0);
      const pillClass=qty<=0?"bl-pill bl-due":(min>0&&qty<=min)?"bl-pill bl-warn":"bl-pill bl-paid";
      return (
       <article key={x.id} className="bl-mcard">
        <div className="bl-mcard-top">
         <div><strong>{show("name")&&x.name}</strong><div className="bl-muted">{[show("category")&&x.category,show("sku")&&x.sku].filter(Boolean).join(" · ")}</div></div>
         {(show("quantity")||show("unit"))&&<span className={pillClass}>{show("quantity")&&qty} {show("unit")&&x.unit}</span>}
        </div>
        <div className="bl-mcard-grid">
         {show("unit_price")&&<div><span className="bl-muted">{t("Price")}:</span> <b>{x.unit_price??"—"}</b></div>}
         {show("warehouse_location")&&<div><span className="bl-muted">{t("Warehouse")}:</span> <b>{x.warehouse_location??"—"}</b></div>}
         {show("supplier")&&<div><span className="bl-muted">{t("Supplier")}:</span> <b>{x.supplier??"—"}</b></div>}
        </div>
       </article>
      );
     })}
     {!paged.length && <p className="bl-muted" style={{textAlign:"center",padding:16}}>{t("No inventory items found.")}</p>}
    </div>

    <div className="bl-pages">
     <span>{t("Page")} {safePage} / {totalPages}</span>
     <div className="bl-pages-nav">
      <button type="button" className="bl-btn" disabled={safePage<=1} onClick={()=>setPage((p)=>Math.max(1,p-1))}>‹ {t("Prev")}</button>
      <button type="button" className="bl-btn" disabled={safePage>=totalPages} onClick={()=>setPage((p)=>Math.min(totalPages,p+1))}>{t("Next")} ›</button>
     </div>
    </div>
   </section>
  </main>
 );
}
