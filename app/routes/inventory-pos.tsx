import { StudioTable } from "../components/StudioTable";
import {data,Form,Link,redirect,useActionData,useFetcher,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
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
 const tenant=await installationTenant(env),admin=["admin","super_admin"].includes(actor.role)&&!await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
 const branches=(await env.DB.prepare("SELECT id,name FROM jos_inventory_branches b WHERE active=1 AND (?=1 OR EXISTS(SELECT 1 FROM jos_inventory_staff_branches s WHERE s.staff_id=? AND s.branch_id=b.id)) ORDER BY name").bind(admin?1:0,actor.staffId).all<{id:number;name:string}>()).results;
 return {actor,tenant,branches};
}
type Document={id:number;kind:string;ref:string;counterparty:string;issued_at:string;branch_id:number};
type Line={item_name:string;serial:string|null;mac:string|null;quantity_milli:number;unit_price_minor:number;line_minor:number};
export async function loader({request,context}:LoaderFunctionArgs){
  const env=context.cloudflare.env as AuthEnv,{tenant,actor,branches}=await contextFor(env,request),ids=JSON.stringify(branches.map(b=>b.id));
 const docs=(await env.DB.prepare("SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents WHERE tenant_id=? AND branch_id IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 50").bind(tenant,ids).all<Document>()).results;
 const doc=Number(new URL(request.url).searchParams.get("invoice"));
 const selected=doc?await env.DB.prepare("SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents WHERE tenant_id=? AND id=? AND branch_id IN (SELECT value FROM json_each(?))").bind(tenant,doc,ids).first<Document>():null;
 if(doc&&!selected)throw new Response("Invoice unavailable",{status:404});
 const lines=selected?(await env.DB.prepare("SELECT * FROM inventory_pos_lines WHERE document_id=? ORDER BY line_no").bind(selected.id).all<Line>()).results:[];
 const managed=new Set((await managedPosItemIds(env.DB)).map(p=>p.legacy_item_id));
 const codes=managed.size?[manualInventoryIndustryCode,...await posIndustryCodes(env,tenant).catch(()=>[])]:[];
 const metadata=new Map((await visiblePosProductMetadata(env.DB,tenant,codes)).map(p=>[p.legacy_item_id,p]));
 const items=(await env.DB.prepare("SELECT id,name,sku,unit FROM inventory_items ORDER BY name").all<{id:number;name:string;sku:string|null;unit:string}>()).results
   .filter(item=>!managed.has(item.id)||metadata.has(item.id))
   .map(item=>({...item,sku:metadata.get(item.id)?.sku??item.sku}));
 const visualItems=items.flatMap(item=>{const p=metadata.get(item.id);return p?[{id:item.id,name:item.name,image_path:p.image_path,image_url:p.image_url,selling_minor:p.selling_minor}]:[];});
  const setup=await inventorySetupAccess(env).then(()=>readInventorySetup(env.DB,tenant)).catch(()=>null);
  const businessName=setup?.enable_pos_profile===1?setup.business_name:null;
  const publicLink=selected?.kind==="sale"&&await tenantSettingsAdmin(env,actor)&&await publicInvoiceTenant(env)===tenant
    ?await publicTokenActive(env.DB,tenant,selected.id).then(active=>({active})).catch(()=>null):null;
  const crm=await tenantSettingsAdmin(env,actor)&&await crmAvailable(env,tenant);
  const warranties=crm?(await env.DB.prepare("SELECT id,name FROM inv_warranty_policies WHERE tenant_id=? AND status=1 ORDER BY name LIMIT 250").bind(tenant).all<{id:string;name:string}>()).results:[];
  const branding=setup?await readReceiptBranding(env.DB,tenant):null;
  const paid=selected?.kind==="sale"&&crm
    ?await env.DB.prepare("SELECT paid_minor FROM inv_customer_sales WHERE tenant_id=? AND document_id=?").bind(tenant,selected.id).first<number>("paid_minor")
    :null;
  return {docs,selected,lines,branches,items,visualItems,businessName,publicLink,crm,branding,warranties,paid,submitRef:crypto.randomUUID()};
}
function fixed(input:unknown,places:number){
 const raw=String(input??"");if(!new RegExp("^\\d{1,9}(?:\\.\\d{1,"+places+"})?$").test(raw))throw new Response("Invalid quantity or price",{status:400});
 const [n,f=""]=raw.split(".");return Number(n)*10**places+Number(f.padEnd(places,"0"));
}
const vendorLinkUnavailable="Vendor linking unavailable. No stock was posted. Refresh and enter a supplier manually if needed.";
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor,branches}=await contextFor(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),intent=f.get("intent");
 if(intent==="crm-lookup"){
   if(!await tenantSettingsAdmin(env,actor)||!await crmAvailable(env,tenant))throw new Response(null,{status:404,headers:crmHeaders});
   const query=String(f.get("query")??"");
   return data({crmQuery:query,crmMatches:await lookupCrm(env.DB,tenant,query),error:null},{headers:crmHeaders});
 }
 if(intent==="public-issue"||intent==="public-revoke"){
   if(!await tenantSettingsAdmin(env,actor)||await publicInvoiceTenant(env)!==tenant)throw new Response(null,{status:404,headers:verificationHeaders});
   const id=Number(f.get("document"));
   if(!Number.isSafeInteger(id)||id<1)throw new Response("Invalid invoice",{status:400,headers:verificationHeaders});
   const token=await managePublicToken(env.DB,tenant,id,branches.map(b=>b.id),actor.staffId,intent==="public-issue"?"issue":"revoke");
   return data({verificationPath:token?`/verify/${token}`:null,verificationDocument:id,error:null},{headers:verificationHeaders});
 }
 const branch=Number(f.get("branch")),ref=String(f.get("ref")),kind=String(f.get("kind"));
 const customerId=kind==="sale"?String(f.get("crm_customer")??""):"";
 if(customerId&&(!/^[a-f0-9-]{36}$/.test(customerId)||!await tenantSettingsAdmin(env,actor)||!await crmAvailable(env,tenant)))throw new Response("CRM customer unavailable",{status:404});
 const customer=customerId?await crmCustomer(env.DB,tenant,customerId):null;
 if(customerId&&!customer)throw new Response("CRM customer unavailable",{status:404});
 const vendorId=String(f.get("vendor_id")||"");
 if(vendorId&&(kind!=="purchase"||!await tenantSettingsAdmin(env,actor)))
   throw new Response("Vendor purchase permission required",{status:403});
 if(vendorId&&!await inventoryVendorLinksReady(env.DB))
   return data({error:vendorLinkUnavailable},{status:409,headers:{"Cache-Control":"private, no-store"}});
 const vendor=vendorId?await inventoryVendor(env.DB,tenant,vendorId,true):null;
 if(vendorId&&!vendor)throw new Response("Active vendor unavailable",{status:404});
 const name=vendor?.name??customer?.name??String(f.get("name")||"").trim();
 if(!branches.some(b=>b.id===branch)||!["sale","purchase"].includes(kind)||!name||name.length>140||!/^[-a-f0-9]{36}$/i.test(ref))throw new Response("Invalid document",{status:400});
 const ids=f.getAll("item");if(ids.length<1||ids.length>30||["qty","price","serial","mac"].some(k=>f.getAll(k).length!==ids.length))throw new Response("Invalid line count",{status:400});
 const lines=ids.map((id,i)=>{
  const item=Number(id),qty=fixed(f.getAll("qty")[i],3),price=fixed(f.getAll("price")[i],2),serial=String(f.getAll("serial")[i]||"").trim()||null,mac=String(f.getAll("mac")[i]||"").trim().replaceAll("-",":").toUpperCase()||null;
  if(!Number.isSafeInteger(item)||item<1||qty<=0||qty>1e9||price>1e9||serial&&(serial.length>100||qty!==1000)||mac&&(!serial||!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)))throw new Response("Invalid stock line",{status:400});
  return {item,qty,price,serial,mac,total:Number((BigInt(qty)*BigInt(price)+500n)/1000n)};
 });
 const total=lines.reduce((n,l)=>n+l.total,0);
 const codes=[manualInventoryIndustryCode,...await posIndustryCodes(env,tenant).catch(()=>[])];
 await assertPosProductScope(env.DB,tenant,lines.map(l=>l.item),codes);
 if(!Number.isSafeInteger(total))throw new Response("Invoice exceeds limit",{status:400});
 const rawPaid=f.get("crm_paid"),paid=customerId&&rawPaid!==null&&rawPaid!==""?fixed(rawPaid,2):null;
 if(paid!==null&&paid>total)throw new Response("Amount collected cannot exceed the sale total",{status:400});
 const gifts=f.getAll("crm_gift").map(Number),policies=f.getAll("crm_warranty").map(String);
 if((gifts.length||policies.some(Boolean))&&!customerId||gifts.some(index=>!Number.isInteger(index)||index<0||index>=lines.length||lines[index].price!==0)||policies.length&&policies.length!==lines.length||policies.some(id=>id&&!/^[a-f0-9-]{36}$/.test(id)))throw new Response("Gift lines require a selected customer and zero price. Review warranty selections.",{status:400});
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([branch,kind,name,actor.staffId,lines,...(customerId?[customerId,gifts,policies,paid]:[]),...(vendor?[vendor.id]:[])])))),b=>b.toString(16).padStart(2,"0")).join("");
 const header=env.DB.prepare("INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(?,?,?,?,?,?,?)").bind(tenant,branch,ref,kind,name,actor.staffId,digest);
 const entries=lines.map((l,i)=>env.DB.prepare("INSERT INTO inventory_pos_lines(document_id,line_no,item_id,item_name,serial,mac,quantity_milli,unit_price_minor,line_minor) VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?,(SELECT name FROM inventory_items WHERE id=?),?,?,?,?,?)").bind(tenant,ref,i+1,l.item,l.item,l.serial,l.mac,l.qty,l.price,l.total));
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
 const vendorLink=vendor?[vendorPurchaseLinkStatement(env.DB,{tenant,vendorId:vendor.id,purchaseRef:ref,branch})]:[];
 try{await env.DB.batch([header,...entries,...association,...details,...vendorLink])}catch(e){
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
export default function Pos(){
 return <InventoryPosView d={useLoaderData<typeof loader>()} result={useActionData<typeof action>()}/>;
}
export function InventoryPosView({d,result,mode,workspace,vendors}:{d:Awaited<ReturnType<typeof loader>>;result:ReturnType<typeof useActionData<typeof action>>;mode?:"sale"|"purchase";workspace?:string;vendors?:InventoryVendor[]}){
 const [keys,setKeys]=useState([1]),[next,setNext]=useState(2);
 const Root=workspace?"section":"main";
 const [vendorId,setVendorId]=useState("");
 const selectedVendor=vendors?.find(v=>v.id===vendorId);
 const formAction=workspace?workspace+(d.selected?"&invoice="+d.selected.id:""):undefined;
 const total=d.lines.reduce((s,l)=>s+l.line_minor,0);
 const finder=useFetcher<typeof action>(),[query,setQuery]=useState(""),[customer,setCustomer]=useState<{id:string;name:string}|null>(null),[kind,setKind]=useState(mode??"sale");
 return <Root className="support-workspace">{workspace?<h2>{mode==="purchase"?"Stock purchase":"Fast POS"}</h2>:<h1>Inventory &amp; point of sale</h1>}{d.businessName&&<p data-section-key="enterprise-pos-profile">{d.businessName}</p>}{result?.error&&<p role="alert">{result.error}</p>}
 {!d.selected&&d.visualItems.length>0&&<details className="expired-editor" data-section-key="pos-visual-catalog"><summary>Product catalog</summary><ul className="expired-grid">{d.visualItems.map(p=><li key={p.id}>{p.image_url?<img src={p.image_url} alt="" width="72"/>:p.image_path&&<svg width="72" height="56" viewBox="0 0 72 56" fill="none" stroke="currentColor" aria-hidden="true"><path d={p.image_path} strokeWidth="2"/></svg>}<div>{p.name} · {money(p.selling_minor)}</div></li>)}</ul></details>}
 {d.selected?<section className="expired-editor" style={d.branding?.primary_color?{borderTop:`4px solid ${d.branding.primary_color}`}:undefined}>
 {d.branding?.logo_asset&&<img alt="Receipt logo" src={`/ui-assets/${d.branding.logo_asset}`} width={120}/>} {d.branding?.header_text&&<p style={{whiteSpace:"pre-wrap"}}>{d.branding.header_text}</p>}
 <h2>{d.selected.kind==="sale"?"Sales invoice":"Purchase receipt"} #{d.selected.id}</h2><p>{d.selected.counterparty} · {d.selected.issued_at} · {d.branches.find(b=>b.id===d.selected!.branch_id)?.name}</p><StudioTable tableId="t1"><thead><tr>{["Item","Serial / MAC","Quantity","Unit price","Amount (BDT)"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{d.lines.map((l,i)=><tr key={i}><td>{l.item_name}</td><td>{[l.serial,l.mac].filter(Boolean).join(" / ")}</td><td>{l.quantity_milli/1000}</td><td>{money(l.unit_price_minor)}</td><td>{money(l.line_minor)}</td></tr>)}</tbody></StudioTable><p>Total · BDT {money(total)}</p>{d.selected.kind==="sale"&&(d.paid==null?<p>Paid / due not recorded for this invoice.</p>:<p>Paid · BDT {money(d.paid)} · Due · BDT {money(total-d.paid)}</p>)}{d.branding?.footer_text&&<p style={{whiteSpace:"pre-wrap"}}>{d.branding.footer_text}</p>}<button onClick={()=>window.print()}>Print</button> <Link to={workspace??"/inventory/pos"}>New transaction</Link></section>:
 <Form method="post" action={formAction} className="expired-editor"><input type="hidden" name="ref" value={d.submitRef}/><div className="expired-grid">{mode?<input type="hidden" name="kind" value={mode}/>:<label>Document<select name="kind" value={kind} onChange={e=>{setKind(e.target.value==="purchase"?"purchase":"sale");setCustomer(null);setQuery("");}}><option value="sale">Sales invoice</option><option value="purchase">Stock purchase</option></select></label>}<label>Branch<select name="branch" required>{d.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>{kind==="purchase"&&vendors!==undefined&&<label>Vendor / Supplier<select name="vendor_id" value={selectedVendor?.id??""} onChange={e=>setVendorId(e.target.value)}>
      <option value="">Enter supplier manually (not linked to vendor ledger)</option>
      {!vendors.length&&<option value="" disabled>No active vendors</option>}
      {vendors.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
    </select></label>}{customer?<p>{customer.name} <button type="button" onClick={()=>setCustomer(null)}>Clear customer</button></p>:selectedVendor?<p>Supplier: {selectedVendor.name}</p>:<label>Buyer or supplier name<input name="name" maxLength={140} required/></label>}</div>
 {d.crm&&kind==="sale"&&<section data-section-key="inventory-crm-lookup"><Link to="/inventory/customers">Customer CRM</Link>{customer?<input type="hidden" name="crm_customer" value={customer.id}/>:<><label>Find saved customer<input value={query} maxLength={140} onChange={e=>{const value=e.target.value;setQuery(value);if(value.trim().length>=2)void finder.submit({intent:"crm-lookup",query:value},{method:"post",action:formAction});}}/></label>{finder.data&&"crmMatches" in finder.data&&finder.data.crmQuery===query&&<ul>{finder.data.crmMatches.map(row=><li key={row.id}><button type="button" onClick={()=>{setCustomer(row);setQuery("");}}>{row.name} · {row.phone}</button></li>)}</ul>}</>}</section>}
 {keys.map((k,index)=><fieldset key={k} className="expired-grid"><label>Item<select required name="item">{d.items.map(i=><option key={i.id} value={i.id}>{i.name} · {i.sku||i.unit}</option>)}</select></label><label>Quantity<input name="qty" type="number" min=".001" step=".001" defaultValue="1" required/></label><label>Unit price (BDT)<input name="price" type="number" min="0" step=".01" required/></label><label>Serial<input name="serial" maxLength={100}/></label><label>MAC<input name="mac" maxLength={17}/></label>{customer&&<><label><input type="checkbox" name="crm_gift" value={index}/> Gift (set price to zero)</label><label>Warranty<select name="crm_warranty"><option value="">None</option>{d.warranties.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label></>}{keys.length>1&&<button type="button" onClick={()=>setKeys(keys.filter(v=>v!==k))}>Remove line</button>}</fieldset>)}
 {customer&&<label>Amount collected at sale (BDT; optional CRM record, not a gateway payment)<input name="crm_paid" type="number" min="0" step=".01"/></label>}
 {keys.length<30&&<button type="button" onClick={()=>{setKeys([...keys,next]);setNext(next+1)}}>Add item</button>}<button disabled={!d.branches.length||!d.items.length}>Post document</button></Form>}
 {d.publicLink&&d.selected&&<section className="expired-editor" data-section-key="inventory-public-verification"><h2>Public invoice verification</h2>
   <p>The link is shown once. Reissuing invalidates the previous link.</p>
   <Form method="post" action={formAction}><input type="hidden" name="document" value={d.selected.id}/>
     <button name="intent" value="public-issue">{d.publicLink.active?"Replace link":"Issue link"}</button>
     {d.publicLink.active&&<button name="intent" value="public-revoke">Revoke link</button>}
   </Form>
   {d.publicLink.active&&result&&"verificationPath" in result&&result.verificationDocument===d.selected.id&&result.verificationPath&&<p><a href={result.verificationPath} rel="noreferrer">Open verification page</a></p>}
 </section>}
 <section><h2>Recent documents</h2>{d.docs.filter(v=>!mode||v.kind===mode).map(v=><p key={v.id}><Link to={(workspace?workspace+"&invoice=":"?invoice=")+v.id}>#{v.id} · {v.counterparty} · {v.kind} · {v.issued_at}</Link></p>)}</section></Root>
}
