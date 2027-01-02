import {parseSerialList,serialListLimit} from "../lib/inventory-serial-list";
import {SaleReceipt} from "../components/SaleReceipt";
import {cashAllowed,cashStatements,saleSchema} from "../lib/pos-sales.server";
import {inventoryGlobalAccess} from "../lib/inventory-workspace-scope.server";
import {InventoryLabelScanner} from "../components/InventoryLabelScanner";
import {deviceMac} from "../lib/device-barcode";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {inventoryPolicy,inventoryUnavailable,inventoryItemAllowed,inventorySerialRequirement,blockedByInventoryPolicy,inventoryOpeningRequiresStockIn} from "../lib/inventory-usage-policy.server";
import { StudioTable } from "../components/StudioTable";
import {data,Form,Link,redirect,useActionData,useFetcher,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {inventorySetupAccess,readInventorySetup} from "../lib/enterprise-inventory.server";
import {managePublicToken,publicInvoiceTenant,publicTokenActive,verificationHeaders} from "../lib/enterprise-public-invoice.server";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {crmAvailable,crmCustomer,crmHeaders,lookupCrm} from "../lib/inventory-crm.server";
import {readReceiptBranding} from "../lib/inventory-receipt-brand.server";
import {assertPosProductScope,managedPosItemIds,visiblePosProductMetadata} from "../lib/inventory-products.server";
import {manualInventoryIndustryCode} from "../lib/inventory-manual-product.server";
import {posIndustryCodes} from "../lib/inventory-industry.server";
import {inventoryVendor,type InventoryVendor} from "../lib/inventory-vendor-directory.server";
import {inventoryVendorLinksReady,vendorPurchaseLinkStatement} from "../lib/inventory-vendor-finance.server";
async function contextFor(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!hasPermission(actor,"inventory.pos.manage"))throw new Response("POS permission required",{status:actor?403:401});
 const {tenant,settings}=await inventoryPolicy(env);
 if(!settings.flags.inventory)throw inventoryUnavailable();
 const admin=await inventoryGlobalAccess(env,actor);
 const branches=(await env.DB.prepare("SELECT id,name FROM jos_inventory_branches b WHERE active=1 AND (?=1 OR EXISTS(SELECT 1 FROM jos_inventory_staff_branches s WHERE s.staff_id=? AND s.branch_id=b.id)) ORDER BY name").bind(admin?1:0,actor.staffId).all<{id:number;name:string}>()).results;
 return {actor,tenant,branches:branches.filter(b=>!settings.hiddenBranchIds.includes(b.id)),recordBranches:branches,settings};
}
type PosSubscriber={id:number;name:string};
async function posSubscribers(env:AuthEnv,actor:Awaited<ReturnType<typeof contextFor>>["actor"],filter:{id:number}|{search:string}){
 if(!hasPermission(actor,"customers.view"))throw inventoryUnavailable();
 const global=await tenantSettingsAdmin(env,actor);
 const scope=global?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL;
 const search="search" in filter?filter.search.trim():null;
 if(search!==null&&(search.length<2||search.length>80))return [];
 const match=search===null?"c.id=?":"instr(lower(c.name),lower(?))>0";
 const value="id" in filter?filter.id:search;
 return (await env.DB.prepare("SELECT c.id,c.name FROM customers c WHERE c.archived_at IS NULL AND "+match+scope+" ORDER BY c.name,c.id LIMIT 12")
   .bind(value,...(global?[]:[actor.staffId])).all<PosSubscriber>()).results;
}
const contactReady=async(db:D1Database)=>!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inventory_pos_contacts'").first();
type Document={id:number;kind:string;ref:string;counterparty:string;issued_at:string;branch_id:number};
type Line={item_name:string;serial:string|null;mac:string|null;quantity_milli:number;unit_price_minor:number;line_minor:number};
export async function loader({request,context}:LoaderFunctionArgs, requestedKind?:unknown){
 const params=new URL(request.url).searchParams;
 const kind=params.get("new")==="sale"&&requestedKind!=="purchase"?"sale":requestedKind==="sale"||requestedKind==="purchase"?requestedKind:null;
 const env=context.cloudflare.env as AuthEnv,{tenant,actor,branches,recordBranches,settings}=await contextFor(env,request),ids=JSON.stringify(branches.map(b=>b.id));
 if(kind!=="purchase"&&!settings.flags.pos)throw inventoryUnavailable();
 const ready=kind!=="purchase"&&await saleSchema(env.DB);
 const preset=params.get("subscriber");
 const initialClient=preset&&kind==="sale"&&/^[1-9]\d*$/.test(preset)&&Number.isSafeInteger(Number(preset))
   ?(await posSubscribers(env,actor,{id:Number(preset)}))[0]:null;
 if(preset!==null&&!initialClient)throw inventoryUnavailable();
 const sales=params.get("sales"), saleMonth=params.get("month");
 const purchases=params.get("documents")==="purchase";
 if(sales&&(!ready||purchases||!["product","service"].includes(sales)||
    !saleMonth||!/^\d{4}-(0[1-9]|1[0-2])$/.test(saleMonth))) throw inventoryUnavailable();
 const docKind=kind??(purchases?"purchase":sales?"sale":null);
 const linesTable=sales==="service"?"pos_service_lines":"inventory_pos_lines";
 const salesFilter=sales?` AND strftime('%Y-%m',d.issued_at,'+6 hours')=?
   AND EXISTS (SELECT 1 FROM ${linesTable} l WHERE l.document_id=d.id)`:"";
 const docs=(await env.DB.prepare(`SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents d
   WHERE tenant_id=? AND branch_id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR kind=?) ${salesFilter}
   ORDER BY id DESC LIMIT 50`).bind(tenant,ids,docKind,docKind,...(sales?[saleMonth]:[])).all<Document>()).results;
 const doc=Number(new URL(request.url).searchParams.get("invoice"));
 const selected=doc?await env.DB.prepare("SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents WHERE tenant_id=? AND id=? AND branch_id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR kind=?)").bind(tenant,doc,ids,kind,kind).first<Document>():null;
 if(doc&&!selected)throw new Response("Invoice unavailable",{status:404});
 const lines=selected?(await env.DB.prepare("SELECT * FROM inventory_pos_lines WHERE document_id=? ORDER BY line_no").bind(selected.id).all<Line>()).results:[];
 const account=ready&&selected?.kind==="sale"?await env.DB.prepare(
   "SELECT customer_id,total_minor FROM pos_client_sales WHERE tenant_id=? AND document_id=?").bind(tenant,selected.id)
   .first<{customer_id:number|null;total_minor:number}>():null;
 const linkedClient=account?.customer_id&&hasPermission(actor,"customers.view")
   ?(await posSubscribers(env,actor,{id:account.customer_id}))[0]:null;
 const canCollect=ready&&await cashAllowed(env,actor);
 const receipts=selected&&account&&hasPermission(actor,"payments.view")
   ?(await env.DB.prepare("SELECT posted_on,amount,reference FROM pos_recorded_cash WHERE tenant_id=? AND document_id=? ORDER BY id")
      .bind(tenant,selected.id).all<{posted_on:string;amount:number;reference:string}>()).results:null;
 const canContact=kind!=="purchase"&&await contactReady(env.DB);
 const mobile=canContact&&selected?.kind==="sale"?await env.DB.prepare("SELECT mobile FROM inventory_pos_contacts WHERE document_id=?").bind(selected.id).first<string>("mobile"):null;
 const services=selected&&account?(await env.DB.prepare(
   "SELECT item_name,quantity_milli,unit_price_minor,line_minor,NULL serial,NULL mac FROM pos_service_lines WHERE document_id=? ORDER BY line_no")
   .bind(selected.id).all<Line>()).results:[];
 lines.push(...services);
 const managed=new Set((await managedPosItemIds(env.DB)).map(p=>p.legacy_item_id));
 const codes=managed.size?[manualInventoryIndustryCode,...await posIndustryCodes(env,tenant).catch(()=>[])]:[];
 const metadata=new Map((await visiblePosProductMetadata(env.DB,tenant,codes)).map(p=>[p.legacy_item_id,p]));
 const items=(await env.DB.prepare("SELECT id,name,sku,unit,category FROM inventory_items ORDER BY name").all<{id:number;name:string;sku:string|null;unit:string;category:string|null}>()).results
   .filter(item=>(!managed.has(item.id)||metadata.has(item.id))&&inventoryItemAllowed(settings,{...item,industry_code:metadata.get(item.id)?.industry_code}))
   .map(item=>({...item,sku:metadata.get(item.id)?.sku??item.sku}));
 const visualItems=items.flatMap(item=>{const p=metadata.get(item.id);return p?[{id:item.id,name:item.name,image_path:p.image_path,image_url:p.image_url,selling_minor:p.selling_minor}]:[];});
  const setup=await inventorySetupAccess(env).then(()=>readInventorySetup(env.DB,tenant)).catch(()=>null);
  const businessName=setup?.enable_pos_profile===1?setup.business_name:null;
  const publicLink=!services.length&&selected?.kind==="sale"&&await tenantSettingsAdmin(env,actor)&&await publicInvoiceTenant(env)===tenant
    ?await publicTokenActive(env.DB,tenant,selected.id).then(active=>({active})).catch(()=>null):null;
  const crm=await tenantSettingsAdmin(env,actor)&&await crmAvailable(env,tenant);
  const warranties=crm?(await env.DB.prepare("SELECT id,name FROM inv_warranty_policies WHERE tenant_id=? AND status=1 ORDER BY name LIMIT 250").bind(tenant).all<{id:string;name:string}>()).results:[];
  const branding=setup?await readReceiptBranding(env.DB,tenant):null;
  const paid=receipts?receipts.reduce((sum,row)=>sum+row.amount,0):selected?.kind==="sale"&&crm
    ?await env.DB.prepare("SELECT paid_minor FROM inv_customer_sales WHERE tenant_id=? AND document_id=?").bind(tenant,selected.id).first<number>("paid_minor")
    :null;
  return {canContact,mobile,sales,saleMonth,purchases,initialClient,linkedClient,ready,canCollect,receipts,saleOnly:params.get("new")==="sale",docs,selected,lines,branches,recordBranches,items,visualItems,businessName,publicLink,crm,branding,warranties,paid,subscriberLookup:hasPermission(actor,"customers.view"),workspacePolicy:{flags:settings.flags,rules:settings.rules,categories:settings.categories},submitRef:crypto.randomUUID()};
}
function fixed(input:unknown,places:number){
 const raw=String(input??"");if(!new RegExp("^\\d{1,9}(?:\\.\\d{1,"+places+"})?$").test(raw))throw new Response("Invalid quantity or price",{status:400});
 const [n,f=""]=raw.split(".");return Number(n)*10**places+Number(f.padEnd(places,"0"));
}
const vendorLinkUnavailable="Vendor linking unavailable. No stock was posted. Refresh and enter a supplier manually if needed.";
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor,branches,settings}=await contextFor(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),intent=f.get("intent");
 if(!settings.flags.pos&&(intent==="crm-lookup"||intent==="subscriber-lookup"||intent==="public-issue"||intent==="public-revoke"||f.get("kind")==="sale"))throw inventoryUnavailable();
 if(intent==="sale-cash"){
   if(!settings.flags.pos||!await saleSchema(env.DB)||!await cashAllowed(env,actor))throw inventoryUnavailable();
   const id=Number(f.get("document")),amount=fixed(f.get("cash"),2),ref=String(f.get("ref")??"");
   if(!Number.isSafeInteger(id)||id<=0||!amount||!/^[-a-f0-9]{36}$/i.test(ref))throw new Response("Invalid receipt",{status:400});
   const sale=await env.DB.prepare(`SELECT d.ref,d.branch_id FROM inventory_pos_documents d
     JOIN pos_client_sales s ON s.document_id=d.id AND s.tenant_id=d.tenant_id
     WHERE d.kind='sale' AND d.tenant_id=? AND d.id=?`).bind(tenant,id).first<{ref:string;branch_id:number}>();
   if(!sale||!branches.some(b=>b.id===sale.branch_id))throw inventoryUnavailable();
   try{await env.DB.batch(cashStatements(env.DB,tenant,sale.branch_id,actor.staffId,sale.ref,ref,amount));}
   catch(e){
     const replay=await env.DB.prepare(`SELECT 1 FROM pos_recorded_cash WHERE tenant_id=? AND document_id=? AND reference=? AND actor_id=? AND amount=?`)
       .bind(tenant,id,"POS-"+ref,actor.staffId,amount).first();
     if(!replay)return data({error:"Could not record this receipt. Refresh and check the remaining due."},{status:409});
   }
   return redirect("/inventory/pos?invoice="+id);
 }
 if(intent==="subscriber-lookup"){
   const query=String(f.get("query")??"").trim();
   return data({subscriberQuery:query,subscribers:await posSubscribers(env,actor,{search:query}),error:null},{headers:crmHeaders});
 }
 if(intent==="crm-lookup"){
   if(!await tenantSettingsAdmin(env,actor)||!await crmAvailable(env,tenant))throw new Response(null,{status:404,headers:crmHeaders});
   const query=String(f.get("query")??"");
   return data({crmQuery:query,crmMatches:await lookupCrm(env.DB,tenant,query),error:null},{headers:crmHeaders});
 }
 if(intent==="public-issue"||intent==="public-revoke"){
   if(!await tenantSettingsAdmin(env,actor)||await publicInvoiceTenant(env)!==tenant)throw new Response(null,{status:404,headers:verificationHeaders});
   const id=Number(f.get("document"));
   if(!Number.isSafeInteger(id)||id<1)throw new Response("Invalid invoice",{status:400,headers:verificationHeaders});
   if(intent==="public-issue"&&await saleSchema(env.DB)&&await env.DB.prepare(
     "SELECT 1 FROM pos_service_lines l JOIN inventory_pos_documents d ON d.id=l.document_id WHERE d.tenant_id=? AND d.id=?").bind(tenant,id).first())
     throw inventoryUnavailable();
   const token=await managePublicToken(env.DB,tenant,id,branches.map(b=>b.id),actor.staffId,intent==="public-issue"?"issue":"revoke");
   return data({verificationPath:token?`/verify/${token}`:null,verificationDocument:id,error:null},{headers:verificationHeaders});
 }
 const branch=Number(f.get("branch")),ref=String(f.get("ref")),kind=String(f.get("kind"));
 const rawSubscriber=f.get("subscriber_id");
 if(rawSubscriber!=null&&(kind!=="sale"||typeof rawSubscriber!=="string"||!/^[1-9]\d*$/.test(rawSubscriber)||!Number.isSafeInteger(Number(rawSubscriber))))throw new Response("Invalid subscriber",{status:400});
 const subscriber=rawSubscriber?(await posSubscribers(env,actor,{id:Number(rawSubscriber)}))[0]:null;
 if(rawSubscriber&&!subscriber||kind==="sale"&&!settings.flags.walkIn&&!subscriber)throw inventoryUnavailable();
 const customerId=kind==="sale"?String(f.get("crm_customer")??""):"";
 if(customerId&&subscriber)throw new Response("Select only one customer identity",{status:400});
 if(customerId&&(!/^[a-f0-9-]{36}$/.test(customerId)||!await tenantSettingsAdmin(env,actor)||!await crmAvailable(env,tenant)))throw new Response("CRM customer unavailable",{status:404});
 const customer=customerId?await crmCustomer(env.DB,tenant,customerId):null;
 if(customerId&&!customer)throw new Response("CRM customer unavailable",{status:404});
 const vendorId=String(f.get("vendor_id")||"");
 if(vendorId&&!settings.flags.vendorLinks)throw inventoryUnavailable();
 if(vendorId&&(kind!=="purchase"||!await tenantSettingsAdmin(env,actor)))
   throw new Response("Vendor purchase permission required",{status:403});
 if(vendorId&&!await inventoryVendorLinksReady(env.DB))
   return data({error:vendorLinkUnavailable},{status:409,headers:{"Cache-Control":"private, no-store"}});
 const vendor=vendorId?await inventoryVendor(env.DB,tenant,vendorId,true):null;
 if(vendorId&&!vendor)throw new Response("Active vendor unavailable",{status:404});
 const name=vendor?.name??subscriber?.name??customer?.name??String(f.get("name")||"").trim();
 if(!branches.some(b=>b.id===branch)||!["sale","purchase"].includes(kind)||!name||name.length>140||!/^[-a-f0-9]{36}$/i.test(ref))throw new Response("Invalid document",{status:400});
 const ids=f.getAll("item");if(ids.length<1||ids.length>30||["qty","price","serial","mac"].some(k=>f.getAll(k).length!==ids.length))throw new Response("Invalid line count",{status:400});
 const rawMobile=String(f.get("mobile")??"").trim(),mobile=rawMobile.replace(/[\s-]/g,"").replace(/^\+?88(?=01)/,"");
 if(mobile&&(kind!=="sale"||subscriber||customerId||!/^01[3-9]\d{8}$/.test(mobile)||!await contactReady(env.DB)))throw new Response("Enter a valid 11-digit mobile number",{status:400});
 const track=kind==="sale"&&!customerId&&await saleSchema(env.DB);
 const serviceNames=f.getAll("service");
 const collection=f.get("cash");
 const cash=collection?fixed(collection,2):0;
 if((cash||f.has("record_sale"))&&!track)throw inventoryUnavailable();
 if(cash&&!await cashAllowed(env,actor))throw new Response("Cash collection not allowed",{status:403});
 const bulk=f.getAll("bulk_serials");
 if(bulk.length&&(kind!=="purchase"||bulk.length!==ids.length))throw new Response("Invalid serial list",{status:400});
 const cart=ids.flatMap((id,i)=>{
  const item=Number(id),qty=fixed(f.getAll("qty")[i],3),price=fixed(f.getAll("price")[i],2),serial=String(f.getAll("serial")[i]||"").trim()||null,mac=String(f.getAll("mac")[i]||"").trim().replaceAll("-",":").toUpperCase()||null;
  const service=id==="service"?String(serviceNames[i]??"").trim():"";
  if(id==="service"&&(!track||!service||service.length>140||serviceNames.length!==ids.length||serial||mac))
    throw new Response("Invalid service line",{status:400});
  if((!service&&(!Number.isSafeInteger(item)||item<1))||qty<=0||qty>1e9||price>1e9||serial&&(serial.length>100||qty!==1000)||mac&&(!serial||!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)))throw new Response("Invalid stock line",{status:400});
  const list=parseSerialList(String(bulk[i]??""));
  if(list.error||list.units.length&&(serial||mac))throw new Response(list.error??"Use either one serial or the serial list",{status:400});
  if(list.units.length)return list.units.map(unit=>({item,qty:1000,price,...unit,service:undefined,total:price}));
  return [{item:service?0:item,qty,price,serial,mac,...(service?{service}:{}),total:Number((BigInt(qty)*BigInt(price)+500n)/1000n)}];
 });
 if(cart.length>serialListLimit+30)throw new Response("Add up to 200 devices at a time.",{status:400});
 const lines=cart.filter(line=>!line.service),services=cart.filter(line=>line.service);
 if(!settings.flags.serialTracking&&lines.some(l=>l.serial||l.mac))throw blockedByInventoryPolicy();
 const total=cart.reduce((n,l)=>n+l.total,0);
 if(cash>total)return data({error:"Cash received exceeds the sale total."},{status:400});
 const codes=[manualInventoryIndustryCode,...await posIndustryCodes(env,tenant).catch(()=>[])];
 await assertPosProductScope(env.DB,tenant,lines.map(l=>l.item),codes);
 const productIds=JSON.stringify([...new Set(lines.map(l=>l.item))]);
 const itemRows=(await env.DB.prepare("SELECT id,category,unit FROM inventory_items WHERE id IN (SELECT value FROM json_each(?))").bind(productIds).all<{id:number;category:string|null;unit:string|null}>()).results;
 const allowedMetadata=new Map((await visiblePosProductMetadata(env.DB,tenant,codes)).map(x=>[x.legacy_item_id,x]));
 for(const line of lines){
   const item=itemRows.find(row=>row.id===line.item);
   if(!item||!inventoryItemAllowed(settings,{...item,industry_code:allowedMetadata.get(item.id)?.industry_code}))throw blockedByInventoryPolicy();
   if(kind==="purchase"&&inventoryOpeningRequiresStockIn(settings,item.category)&&!line.serial||inventorySerialRequirement(settings,item.category)&&(settings.flags.requireSerial&&!line.serial||settings.flags.requireMac&&!line.mac))
     throw new Response("Serial or MAC is required for this equipment.",{status:400});
 }
 if(!Number.isSafeInteger(total))throw new Response("Invoice exceeds limit",{status:400});
 const rawPaid=f.get("crm_paid"),paid=customerId&&rawPaid!==null&&rawPaid!==""?fixed(rawPaid,2):null;
 if(paid!==null&&paid>total)throw new Response("Amount collected cannot exceed the sale total",{status:400});
 const gifts=f.getAll("crm_gift").map(Number),policies=f.getAll("crm_warranty").map(String);
 if((gifts.length||policies.some(Boolean))&&!customerId||gifts.some(index=>!Number.isInteger(index)||index<0||index>=lines.length||lines[index].price!==0)||policies.length&&policies.length!==lines.length||policies.some(id=>id&&!/^[a-f0-9-]{36}$/.test(id)))throw new Response("Gift lines require a selected customer and zero price. Review warranty selections.",{status:400});
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([branch,kind,name,actor.staffId,cart,...(cash?["cash",cash]:[]),...(customerId?[customerId,gifts,policies,paid]:[]),...(vendor?[vendor.id]:[]),...(subscriber?["isp-subscriber",subscriber.id]:[]),...(mobile?["mobile",mobile]:[])])))),b=>b.toString(16).padStart(2,"0")).join("");
 if(kind==="sale"&&(env as typeof env&{JOSLINK_COMMERCIAL_PROVISIONING?:string}).JOSLINK_COMMERCIAL_PROVISIONING==="true"){
  const previous=await env.DB.prepare("SELECT id,digest FROM inventory_pos_documents WHERE tenant_id=? AND ref=? AND branch_id=? AND actor_id=?").bind(tenant,ref,branch,actor.staffId).first<{id:number;digest:string}>();
  if(previous?.digest===digest)return redirect("/inventory/pos?invoice="+previous.id);
  if(previous)return data({error:"Invoice reference already used."},{status:409});
  const blocked=await import("../lib/joslink-commercial-provisioning.server").then(m=>m.requireJoslinkProvisioning(env,request));if(blocked)throw blocked;
 }
 const header=env.DB.prepare("INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(?,?,?,?,?,?,?)").bind(tenant,branch,ref,kind,name,actor.staffId,digest);
 const entries=lines.map((l,i)=>env.DB.prepare("INSERT INTO inventory_pos_lines(document_id,line_no,item_id,item_name,serial,mac,quantity_milli,unit_price_minor,line_minor) VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?,(SELECT name FROM inventory_items WHERE id=?),?,?,?,?,?)").bind(tenant,ref,i+1,l.item,l.item,l.serial,l.mac,l.qty,l.price,l.total));
 const saleEntries=track?[
   ...services.map((l,i)=>env.DB.prepare(`INSERT INTO pos_service_lines(document_id,line_no,item_name,quantity_milli,unit_price_minor,line_minor)
     VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?,?,?,?)`).bind(tenant,ref,i+1,l.service!,l.qty,l.price,l.total)),
   env.DB.prepare(`INSERT INTO pos_client_sales(document_id,tenant_id,customer_id,total_minor)
     VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?,?)`).bind(tenant,ref,tenant,subscriber?.id??null,total),
   ...(cash?cashStatements(env.DB,tenant,branch,actor.staffId,ref,ref,cash):[])
 ]:[];
 const contact=mobile?[env.DB.prepare("INSERT INTO inventory_pos_contacts(document_id,mobile) VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?)").bind(tenant,ref,mobile)]:[];
 const association=customerId?[env.DB.prepare(`INSERT INTO inv_customer_sales(tenant_id,customer_id,document_id,amount_minor,paid_minor)
   VALUES(?,?,(SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?)`).bind(tenant,customerId,tenant,ref,total,paid)]:[];
 const details=customerId?lines.flatMap((_,i)=>{
   const gift=gifts.includes(i),policy=policies[i]||null;
   if(!gift&&!policy)return [];
   // An unavailable selected warranty aborts the entire sale, including stock changes.
   return [env.DB.prepare(`INSERT INTO inv_customer_sale_line_details(tenant_id,document_id,line_no,is_gift,warranty_name,warranty_expires_on)
     SELECT d.tenant_id,d.id,CASE WHEN ? IS NULL OR p.id IS NOT NULL THEN ? ELSE NULL END,?,p.name,date(d.issued_at,'+'||p.duration_days||' days')
     FROM inventory_pos_documents d LEFT JOIN inv_warranty_policies p ON p.tenant_id=d.tenant_id AND p.id=? AND p.status=1
     WHERE d.tenant_id=? AND d.ref=?`).bind(policy,i+1,Number(gift),policy,tenant,ref)];
 }):[];
 const defaultWarranty=kind==="purchase"&&settings.flags.serialTracking&&settings.rules.warrantyMonths>0
  ?lines.flatMap(line=>line.serial?[env.DB.prepare(`UPDATE jos_inventory_serial_units SET warranty_expires_at=date('now','+'||?||' months')
      WHERE branch_id=? AND inventory_item_id=? AND serial_number=? AND warranty_expires_at IS NULL`).bind(settings.rules.warrantyMonths,branch,line.item,line.serial)]:[]):[];
 const subscriberAudit=subscriber?[env.DB.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
   SELECT ?,?,?,'post','pos_isp_subscriber',CAST(d.id AS TEXT)||':'||? FROM inventory_pos_documents d WHERE d.tenant_id=? AND d.ref=?`)
   .bind(crypto.randomUUID(),tenant,actor.staffId,String(subscriber.id),tenant,ref)]:[];
 // A serialized POS sale to an explicitly selected subscriber is also a
 // stock assignment. Never create or modify the customer's live network device.
 const subscriberDevices=subscriber&&settings.flags.serialTracking&&settings.flags.subscriberDeviceLink
  ?lines.flatMap(l=>l.serial?[
    env.DB.prepare(`UPDATE jos_inventory_serial_units SET client_id=?,updated_at=CURRENT_TIMESTAMP
      WHERE inventory_item_id=? AND branch_id=? AND serial_number=? AND status='sold' AND client_id IS NULL
      AND EXISTS(SELECT 1 FROM customers WHERE id=? AND archived_at IS NULL)`).bind(subscriber.id,l.item,branch,l.serial,subscriber.id),
    env.DB.prepare(`INSERT INTO jos_inventory_audit(actor_staff_id,branch_id,action,entity_type,entity_id,details_json)
      VALUES(?,?,'pos_client_assignment','inventory_serial',CASE WHEN changes()=1 THEN (SELECT CAST(id AS TEXT) FROM jos_inventory_serial_units WHERE inventory_item_id=? AND branch_id=? AND serial_number=? AND client_id=?) ELSE NULL END,?)`)
      .bind(actor.staffId,branch,l.item,branch,l.serial,subscriber.id,JSON.stringify({customerId:subscriber.id,reference:ref}))
  ]:[]):[];
 const vendorLink=vendor?[vendorPurchaseLinkStatement(env.DB,{tenant,vendorId:vendor.id,purchaseRef:ref,branch})]:[];
 try{await env.DB.batch([header,...entries,...saleEntries,...contact,...defaultWarranty,...association,...details,...subscriberAudit,...subscriberDevices,...vendorLink])}catch(e){
  const previous=await env.DB.prepare("SELECT id,digest FROM inventory_pos_documents WHERE tenant_id=? AND ref=? AND branch_id=? AND actor_id=?").bind(tenant,ref,branch,actor.staffId).first<{id:number;digest:string}>();
  if(previous?.digest===digest)return redirect("/inventory/pos?invoice="+previous.id);
  if(vendor&&/no such table:\s*(?:main\.)?inv_vendor_purchase_links\b/i.test(String(e)))
    return data({error:vendorLinkUnavailable},{status:409,headers:{"Cache-Control":"private, no-store"}});
  if(/insufficient|serial unavailable|serialized item|UNIQUE constraint|NOT NULL constraint|FOREIGN KEY constraint|vendor purchase link|active vendor/i.test(String(e)))return {error:"Check available stock, serial number and invoice reference. No items were posted."};throw e;
 }
 const record=await env.DB.prepare("SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?").bind(tenant,ref).first<{id:number}>();
 return redirect("/inventory/pos?invoice="+record!.id);
}
import "../components/expired-portal.css";
const money=(n:number)=>(n/100).toFixed(2);
const dhakaTime=(value:string)=>new Date(value.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"short"});
export default function Pos(){
 const d=useLoaderData<typeof loader>();
 return <InventoryPosView key={d.selected?.id??d.initialClient?.id??"new"} d={d} result={useActionData<typeof action>()} workspacePolicy={d.workspacePolicy}/>;
}
export function InventoryPosView({d,result,mode,workspace,vendors,workspacePolicy}:{d:Awaited<ReturnType<typeof loader>>;result:ReturnType<typeof useActionData<typeof action>>;mode?:"sale"|"purchase";workspace?:string;vendors?:InventoryVendor[];workspacePolicy?:{flags:{pos:boolean;walkIn:boolean;serialTracking:boolean;vendorLinks:boolean;requireSerial:boolean;requireMac:boolean;cameraScan?:boolean;photoAutofill?:boolean};categories?:{name:string;active:boolean;serialized:boolean}[];rules:{receiptFooter:string;warrantyMonths:number}}}){
 const [keys,setKeys]=useState([1]),[next,setNext]=useState(2);
 const [picked,setPicked]=useState<Record<number,{id:string;price:string}>>({}),[productQuery,setProductQuery]=useState(""),[category,setCategory]=useState("");
 const [deviceLabels,setDeviceLabels]=useState<Record<number,{serial?:string;mac?:string;model?:string}>>({});
 const [serialLists,setSerialLists]=useState<Record<number,string>>({});
 const [subscriber,setSubscriber]=useState<PosSubscriber|null>(d.initialClient??null);
 const [customerMode,setCustomerMode]=useState<"walk-in"|"registered"|"subscriber">(d.initialClient||d.saleOnly&&d.subscriberLookup||workspacePolicy?.flags.walkIn===false?"subscriber":"walk-in");
 function chooseItem(row:number,id:string,offer=true){
   const saved=offer?d.visualItems.find(p=>String(p.id)===id):undefined;
   setPicked(prev=>({...prev,[row]:{id,price:saved?money(saved.selling_minor):""}}));
 }
 function addProduct(id:number){
   const empty=keys.find(k=>!picked[k]?.id);
   if(empty!==undefined){chooseItem(empty,String(id));return;}
   if(keys.length>=30)return;
   chooseItem(next,String(id));setKeys([...keys,next]);setNext(next+1);
 }
 const catalog=d.items.filter(item=>(!category||item.category===category)&&(!productQuery.trim()||[item.name,item.sku,item.category].some(value=>value?.toLocaleLowerCase().includes(productQuery.trim().toLocaleLowerCase()))));
 const categories=[...new Set(d.items.map(item=>item.category).filter((value):value is string=>Boolean(value)))].sort();
 const requiresTracking=(id:string|undefined)=>{const category=d.items.find(i=>String(i.id)===id)?.category?.trim().toLowerCase();return workspacePolicy?.categories?.some(c=>c.active&&c.serialized&&c.name.trim().toLowerCase()===category)??false;};
 const listed=(row:number)=>kind==="purchase"&&serialLists[row]?.trim()?parseSerialList(serialLists[row]):null;
 const Root=workspace?"section":"main";
 const [vendorId,setVendorId]=useState("");
 const selectedVendor=vendors?.find(v=>v.id===vendorId);
 const formAction=workspace?workspace+(d.selected?"&invoice="+d.selected.id:""):undefined;
 const total=d.lines.reduce((s,l)=>s+l.line_minor,0);
 const finder=useFetcher<typeof action>(),[query,setQuery]=useState(""),[customer,setCustomer]=useState<{id:string;name:string}|null>(null),[kind,setKind]=useState(mode??"sale");
 const canService=d.ready&&kind==="sale"&&customerMode!=="registered";
 const [quantities,setQuantities]=useState<Record<number,string>>({});
 const [cash,setCash]=useState("");
 const subtotal=keys.reduce((sum,k)=>{
   const q=Math.round(Number(quantities[k]??1)*1000),p=Math.round(Number(picked[k]?.price||0)*100);
   return Number.isSafeInteger(q)&&Number.isSafeInteger(p)?sum+Number((BigInt(q)*BigInt(p)+500n)/1000n):sum;
 },0);
 return <Root className="support-workspace">{workspace?<h2>{mode==="purchase"?"Stock purchase":"Fast POS"}</h2>:<h1>{d.saleOnly?"New Sale":"Inventory & point of sale"}</h1>}{d.businessName&&<p data-section-key="enterprise-pos-profile">{d.businessName}</p>}{result?.error&&<p role="alert">{result.error}</p>}
 <div className={!d.selected&&kind==="sale"?"inventory-fast-pos":"inventory-pos-body"}>
 {!d.selected&&kind==="sale"&&workspacePolicy?.flags.pos!==false&&<section className="expired-editor" data-section-key="pos-visual-catalog">
  <h3>Product catalog</h3><div className="expired-grid"><label>Find product<input type="search" value={productQuery} onChange={e=>setProductQuery(e.target.value)} placeholder="Product name or SKU"/></label><InventoryLabelScanner camera={!!workspacePolicy?.flags.cameraScan} photo={false} onApply={label=>setProductQuery(label.code??label.model??"")}/>
  </div><div className="inventory-pos-filters" aria-label="Product categories"><button type="button" aria-pressed={!category} onClick={()=>setCategory("")}>All</button>{categories.map(c=><button type="button" aria-pressed={category===c} key={c} onClick={()=>setCategory(c)}>{c}</button>)}</div>
  {catalog.length?<ul className="inventory-pos-products">{catalog.map(item=>{const p=d.visualItems.find(v=>v.id===item.id);return <li key={item.id}>
  {p?.image_url?<img src={p.image_url} alt="" width="72"/>:p?.image_path&&<svg width="72" height="56" viewBox="0 0 72 56" fill="none" stroke="currentColor" aria-hidden="true"><path d={p.image_path} strokeWidth="2"/></svg>}
  <strong>{item.name}</strong><div>{item.sku||item.unit}{p?" · BDT "+money(p.selling_minor):""}</div>
  <button type="button" disabled={!d.branches.length||(keys.length>=30&&keys.every(k=>picked[k]?.id))} onClick={()=>addProduct(item.id)}>Add to cart</button></li>;})}</ul>:<p>{d.items.length?"No products match these filters.":"No products available; create or import a product first."}</p>}
 </section>}
 {d.selected?<section className="expired-editor" style={d.branding?.primary_color?{borderTop:`4px solid ${d.branding.primary_color}`}:undefined}>
 {d.branding?.logo_asset&&<img alt="Receipt logo" src={`/ui-assets/${d.branding.logo_asset}`} width={120}/>} {d.branding?.header_text&&<p style={{whiteSpace:"pre-wrap"}}>{d.branding.header_text}</p>}
 <h2>{d.selected.kind==="sale"?"Sales invoice":"Purchase receipt"} #{d.selected.id}</h2><p>{d.selected.counterparty}{d.mobile?" · "+d.mobile:""} · {d.selected.issued_at} · {(d.recordBranches??d.branches).find(b=>b.id===d.selected!.branch_id)?.name}</p><StudioTable tableId="t1"><thead><tr>{["Item","Serial / MAC","Quantity","Unit price","Amount (BDT)"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{d.lines.map((l,i)=><tr key={i}><td>{l.item_name}</td><td>{[l.serial,l.mac].filter(Boolean).join(" / ")}</td><td>{l.quantity_milli/1000}</td><td>{money(l.unit_price_minor)}</td><td>{money(l.line_minor)}</td></tr>)}</tbody></StudioTable><p>Total · BDT {money(total)}</p>{d.selected.kind==="sale"&&(d.paid==null?<p>Paid / due not recorded for this invoice.</p>:<p>Paid · BDT {money(d.paid)} · Due · BDT {money(total-d.paid)}</p>)}{(workspacePolicy?.rules.receiptFooter||d.branding?.footer_text)&&<p style={{whiteSpace:"pre-wrap"}}>{workspacePolicy?.rules.receiptFooter||d.branding?.footer_text}</p>}{d.linkedClient&&<p><Link to={"/customers/"+d.linkedClient.id+"?tab=sales"}>Client sales · {d.linkedClient.name}</Link></p>}
 {d.receipts?.map(r=><p key={r.reference}>{r.posted_on} · Cash · BDT {money(r.amount)}</p>)}
 {d.canCollect&&d.receipts&&d.paid!=null&&total>d.paid&&<Form method="post" action={formAction} data-section-key="pos-receive-cash">
   <input type="hidden" name="intent" value="sale-cash"/><input type="hidden" name="document" value={d.selected.id}/>
   <input type="hidden" name="ref" value={d.submitRef}/>
   <label>Cash received (BDT)<input name="cash" type="number" required min=".01" step=".01" max={money(total-d.paid)}/></label>
   <button>Record cash receipt</button>
 </Form>}
 <SaleReceipt receipt={{title:d.selected.kind==="sale"?"Sales invoice":"Purchase receipt",number:String(d.selected.id),business:d.businessName,logo:d.branding?.logo_asset?`/ui-assets/${d.branding.logo_asset}`:null,header:d.branding?.header_text,
   footer:workspacePolicy?.rules.receiptFooter||d.branding?.footer_text,branch:(d.recordBranches??d.branches).find(b=>b.id===d.selected!.branch_id)?.name,issuedAt:dhakaTime(d.selected.issued_at),party:d.selected.counterparty,mobile:d.mobile,
   lines:d.lines,totalMinor:total,paidMinor:d.selected.kind==="sale"?d.paid??null:null}}/> <Link to={workspace??"/inventory/pos"}>New transaction</Link></section>:
 <Form method="post" action={formAction} className="expired-editor"><input type="hidden" name="ref" value={d.submitRef}/><div className="expired-grid">{mode||d.saleOnly?<input type="hidden" name="kind" value={mode??"sale"}/>:<label>Document<select name="kind" value={kind} onChange={e=>{setKind(e.target.value==="purchase"?"purchase":"sale");setCustomer(null);setCustomerMode(workspacePolicy?.flags.walkIn===false?"subscriber":"walk-in");setSubscriber(null);setPicked({});setDeviceLabels({});setCash("");setQuery("");}}><option value="sale">Sales invoice</option><option value="purchase">Stock purchase</option></select></label>}<label>Branch<select name="branch" required disabled={!d.branches.length} defaultValue=""><option value="" disabled>{d.branches.length?"Select an authorized branch":"No active branches available"}</option>{d.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>{kind==="purchase"&&vendors!==undefined&&workspacePolicy?.flags.vendorLinks!==false&&<label>Vendor / Supplier<select name="vendor_id" value={selectedVendor?.id??""} onChange={e=>setVendorId(e.target.value)}>
      <option value="">Enter supplier manually (not linked to vendor ledger)</option>
      {!vendors.length&&<option value="" disabled>No active vendors</option>}
      {vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
    </select></label>}{(d.crm||d.subscriberLookup)&&kind==="sale"&&<label>Customer type<select value={customerMode} onChange={e=>{setCustomerMode(e.target.value==="registered"?"registered":e.target.value==="subscriber"?"subscriber":"walk-in");setCustomer(null);setSubscriber(null);setQuery("");setCash("");setPicked({});setDeviceLabels({});}}>{workspacePolicy?.flags.walkIn!==false&&<option value="walk-in">Walk-in customer</option>}{d.subscriberLookup&&<option value="subscriber">Existing ISP client</option>}{d.crm&&workspacePolicy?.flags.walkIn!==false&&<option value="registered">Saved inventory customer</option>}</select></label>}{customer?<p>{customer.name} <button type="button" onClick={()=>setCustomer(null)}>Clear customer</button></p>:selectedVendor?<p>Supplier: {selectedVendor.name}</p>:kind==="sale"&&customerMode!=="walk-in"?null:<label>{kind==="purchase"?"Supplier name":"Walk-in customer name"}<input name="name" maxLength={140} required/></label>}{kind==="sale"&&customerMode==="walk-in"&&d.canContact&&<label>Mobile number (optional)<input name="mobile" type="tel" inputMode="tel" maxLength={17} placeholder="01XXXXXXXXX"/></label>}</div>
 {d.crm&&kind==="sale"&&workspacePolicy?.flags.walkIn!==false&&customerMode==="registered"&&<section data-section-key="inventory-crm-lookup"><Link to="/inventory/customers">Customer CRM</Link>{customer?<input type="hidden" name="crm_customer" value={customer.id}/>:<><label>Find saved customer<input value={query} maxLength={140} onChange={e=>{const value=e.target.value;setQuery(value);if(value.trim().length>=2)void finder.submit({intent:"crm-lookup",query:value},{method:"post",action:formAction});}}/></label>{finder.data&&"crmMatches" in finder.data&&finder.data.crmQuery===query&&<ul>{finder.data.crmMatches.map(row=><li key={row.id}><button type="button" onClick={()=>{setCustomer(row);setQuery("");}}>{row.name} · {row.phone}</button></li>)}</ul>}</>}</section>}
 {kind==="sale"&&customerMode==="subscriber"&&d.subscriberLookup&&<section data-section-key="inventory-isp-subscriber">
  {subscriber?<><input type="hidden" name="subscriber_id" value={subscriber.id}/><p>{subscriber.name} <button type="button" onClick={()=>{setSubscriber(null);setQuery("");}}>Clear client</button></p></>:
    <><label>Find existing ISP client<input value={query} maxLength={80} onChange={e=>{const value=e.target.value;setQuery(value);if(value.trim().length>=2)void finder.submit({intent:"subscriber-lookup",query:value},{method:"post",action:formAction});}}/></label>
     {finder.data&&"subscribers" in finder.data&&finder.data.subscriberQuery===query.trim()&&<ul>{finder.data.subscribers.map(row=><li key={row.id}><button type="button" onClick={()=>{setSubscriber(row);setQuery("");}}>{row.name} · #{row.id}</button></li>)}</ul>}</>}
 </section>}
 <h3>{kind==="sale"?"Cart":"Purchase lines"}</h3>{kind==="sale"&&workspacePolicy?.flags.pos===false&&<p>Fast POS is disabled in Inventory Settings.</p>}{kind==="sale"&&workspacePolicy?.flags.walkIn===false&&!d.subscriberLookup&&<p>Walk-in sales are disabled and ISP client lookup is not available for this role.</p>}
 {keys.map((k,index)=><fieldset key={k} className="expired-grid"><label>Item<select required name="item" disabled={!d.items.length&&!canService} value={picked[k]?.id??""} onChange={e=>chooseItem(k,e.target.value,kind==="sale")}><option value="" disabled>{d.items.length?"Select an inventory item":"No products available; create or import a product first"}</option>{canService&&<option value="service">Service · no stock</option>}{d.items.map(i=><option key={i.id} value={i.id}>{i.name} · {i.sku||i.unit}</option>)}</select></label>
 {canService&&picked[k]?.id==="service"?<label>Service description<input name="service" maxLength={140} required/></label>:<input type="hidden" name="service" value=""/>}
 {listed(k)?<input type="hidden" name="qty" value="1"/>:<label>Quantity<input name="qty" onChange={e=>{const value=e.currentTarget.value;setQuantities(prev=>({...prev,[k]:value}));}} type="number" min=".001" max="1000000" step=".001" defaultValue="1" required/></label>}<label>Unit price (BDT)<input name="price" type="number" min="0" max="10000000" step=".01" value={picked[k]?.price??""} onChange={e=>{const value=e.target.value;setPicked(prev=>({...prev,[k]:{id:prev[k]?.id??"",price:value}}));}} required/></label>{canService&&picked[k]?.id==="service"||workspacePolicy?.flags.serialTracking===false||listed(k)?<><input type="hidden" name="serial" value=""/><input type="hidden" name="mac" value=""/></>:<><label>Serial<input name="serial" required={!!workspacePolicy?.flags.requireSerial&&requiresTracking(picked[k]?.id)} maxLength={100} value={deviceLabels[k]?.serial??""} onChange={e=>setDeviceLabels(prev=>({...prev,[k]:{...prev[k],serial:e.target.value}}))}/></label><label>MAC<input name="mac" required={!!workspacePolicy?.flags.requireMac&&requiresTracking(picked[k]?.id)} maxLength={17} value={deviceLabels[k]?.mac??""} onChange={e=>setDeviceLabels(prev=>({...prev,[k]:{...prev[k],mac:e.target.value}}))}/></label>
 <InventoryLabelScanner camera={!!workspacePolicy?.flags.cameraScan} photo={!!workspacePolicy?.flags.photoAutofill} onApply={label=>{
   const code=label.code?.trim()??"",mac=label.mac??(/^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/i.test(code)?deviceMac(code):"");
   const serial=label.serial??(!mac&&/^[a-z0-9][a-z0-9._-]{5,63}$/i.test(code)&&/[a-z]/i.test(code)?code:"");
   setDeviceLabels(prev=>({...prev,[k]:{...prev[k],...(serial?{serial}:{}),...(mac?{mac}:{}),...(label.model?{model:label.model}:{})}}));
 }}/>{deviceLabels[k]?.model&&<p>Scanned model: {deviceLabels[k].model}</p>}</>}{kind==="purchase"&&workspacePolicy?.flags.serialTracking!==false&&<label className="inventory-serial-list">Bulk serial / MAC list (one device per line)<textarea name="bulk_serials" rows={3} value={serialLists[k]??""} placeholder={"SN-0001, AA:BB:CC:DD:EE:01\nSN-0002, AA:BB:CC:DD:EE:02"} onChange={e=>{const value=e.target.value;setSerialLists(prev=>({...prev,[k]:value}));}}/>
   {listed(k)&&<small role="status">{listed(k)!.error??listed(k)!.units.length+" devices ready"}</small>}</label>}{customer&&<><label><input type="checkbox" name="crm_gift" value={index}/> Gift (set price to zero)</label><label>Warranty<select name="crm_warranty"><option value="">None</option>{d.warranties.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label></>}{keys.length>1&&<button type="button" onClick={()=>setKeys(keys.filter(v=>v!==k))}>Remove line</button>}</fieldset>)}
 {canService&&<div data-section-key="pos-sale-totals"><input type="hidden" name="record_sale" value="1"/>
   <strong>Total · BDT {money(subtotal)}</strong>
   {d.canCollect&&<label>Cash received (BDT)<input name="cash" type="number" min="0" max={money(subtotal)} step=".01" placeholder="0.00" value={cash} onChange={e=>setCash(e.currentTarget.value)}/></label>}
   <p>Due · BDT {money(subtotal-Math.round(Number(cash)*100))}</p>
 </div>}
 {customer&&<label>Amount collected at sale (BDT; optional CRM record, not a gateway payment)<input name="crm_paid" type="number" min="0" step=".01"/></label>}
 {d.branches.length>0&&(d.items.length>0||canService)&&keys.length<30&&<button type="button" onClick={()=>{setKeys([...keys,next]);setNext(next+1)}}>Add item</button>}<button disabled={!d.branches.length||(!d.items.length&&!canService)||(kind==="sale"&&(workspacePolicy?.flags.pos===false||workspacePolicy?.flags.walkIn===false&&!subscriber||customerMode==="subscriber"&&!subscriber||customerMode==="registered"&&!customer))}>{kind==="purchase"?"Record stock purchase":"Post sales invoice"}</button></Form>}
 </div>
 {d.publicLink&&d.selected&&<section className="expired-editor" data-section-key="inventory-public-verification"><h2>Public invoice verification</h2>
   <p>The link is shown once. Reissuing invalidates the previous link.</p>
   <Form method="post" action={formAction}><input type="hidden" name="document" value={d.selected.id}/>
     <button name="intent" value="public-issue">{d.publicLink.active?"Replace link":"Issue link"}</button>
     {d.publicLink.active&&<button name="intent" value="public-revoke">Revoke link</button>}
   </Form>
   {d.publicLink.active&&result&&"verificationPath" in result&&result.verificationDocument===d.selected.id&&result.verificationPath&&<p><a href={result.verificationPath} rel="noreferrer">Open verification page</a></p>}
 </section>}
 <section id="documents"><h2>{d.sales?(d.sales==="service"?"Service Sales Invoice":"Product Sales Invoice")+" · "+d.saleMonth:mode==="purchase"||d.purchases?"Recent Purchase Documents":mode==="sale"?"Recent Sales Documents":"Recent documents"}</h2>{!d.docs.some(v=>!mode||v.kind===mode)&&<p>No documents recorded in your authorized branches.</p>}{d.docs.filter(v=>!mode||v.kind===mode).map(v=><p key={v.id}><Link to={(workspace?workspace+"&invoice=":"?invoice=")+v.id}>#{v.id} · {v.counterparty} · {v.kind} · {v.issued_at}</Link></p>)}</section></Root>
}
