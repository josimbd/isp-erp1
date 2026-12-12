import { StudioTable } from "../components/StudioTable";
import {Form,Link,redirect,useActionData,useLoaderData} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {useState} from "react";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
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
 const env=context.cloudflare.env as AuthEnv,{tenant,branches}=await contextFor(env,request),ids=JSON.stringify(branches.map(b=>b.id));
 const docs=(await env.DB.prepare("SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents WHERE tenant_id=? AND branch_id IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 50").bind(tenant,ids).all<Document>()).results;
 const doc=Number(new URL(request.url).searchParams.get("invoice"));
 const selected=doc?await env.DB.prepare("SELECT id,kind,ref,counterparty,issued_at,branch_id FROM inventory_pos_documents WHERE tenant_id=? AND id=? AND branch_id IN (SELECT value FROM json_each(?))").bind(tenant,doc,ids).first<Document>():null;
 if(doc&&!selected)throw new Response("Invoice unavailable",{status:404});
 const lines=selected?(await env.DB.prepare("SELECT * FROM inventory_pos_lines WHERE document_id=? ORDER BY line_no").bind(selected.id).all<Line>()).results:[];
 const items=(await env.DB.prepare("SELECT id,name,sku,unit FROM inventory_items ORDER BY name").all<{id:number;name:string;sku:string;unit:string}>()).results;
 return {docs,selected,lines,branches,items,submitRef:crypto.randomUUID()};
}
function fixed(input:unknown,places:number){
 const raw=String(input??"");if(!new RegExp("^\\d{1,9}(?:\\.\\d{1,"+places+"})?$").test(raw))throw new Response("Invalid quantity or price",{status:400});
 const [n,f=""]=raw.split(".");return Number(n)*10**places+Number(f.padEnd(places,"0"));
}
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor,branches}=await contextFor(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),branch=Number(f.get("branch")),ref=String(f.get("ref")),kind=String(f.get("kind")),name=String(f.get("name")||"").trim();
 if(!branches.some(b=>b.id===branch)||!["sale","purchase"].includes(kind)||!name||name.length>140||!/^[-a-f0-9]{36}$/i.test(ref))throw new Response("Invalid document",{status:400});
 const ids=f.getAll("item");if(ids.length<1||ids.length>30||["qty","price","serial","mac"].some(k=>f.getAll(k).length!==ids.length))throw new Response("Invalid line count",{status:400});
 const lines=ids.map((id,i)=>{
  const item=Number(id),qty=fixed(f.getAll("qty")[i],3),price=fixed(f.getAll("price")[i],2),serial=String(f.getAll("serial")[i]||"").trim()||null,mac=String(f.getAll("mac")[i]||"").trim().replaceAll("-",":").toUpperCase()||null;
  if(!Number.isSafeInteger(item)||item<1||qty<=0||qty>1e9||price>1e9||serial&&(serial.length>100||qty!==1000)||mac&&(!serial||!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)))throw new Response("Invalid stock line",{status:400});
  return {item,qty,price,serial,mac,total:Number((BigInt(qty)*BigInt(price)+500n)/1000n)};
 });
 if(!Number.isSafeInteger(lines.reduce((n,l)=>n+l.total,0)))throw new Response("Invoice exceeds limit",{status:400});
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([branch,kind,name,actor.staffId,lines])))),b=>b.toString(16).padStart(2,"0")).join("");
 const header=env.DB.prepare("INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(?,?,?,?,?,?,?)").bind(tenant,branch,ref,kind,name,actor.staffId,digest);
 const entries=lines.map((l,i)=>env.DB.prepare("INSERT INTO inventory_pos_lines(document_id,line_no,item_id,item_name,serial,mac,quantity_milli,unit_price_minor,line_minor) VALUES((SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?),?,?,(SELECT name FROM inventory_items WHERE id=?),?,?,?,?,?)").bind(tenant,ref,i+1,l.item,l.item,l.serial,l.mac,l.qty,l.price,l.total));
 try{await env.DB.batch([header,...entries])}catch(e){
  const previous=await env.DB.prepare("SELECT id,digest FROM inventory_pos_documents WHERE tenant_id=? AND ref=? AND branch_id=? AND actor_id=?").bind(tenant,ref,branch,actor.staffId).first<{id:number;digest:string}>();
  if(previous?.digest===digest)return redirect("/inventory/pos?invoice="+previous.id);
  if(/insufficient|serial unavailable|serialized item|UNIQUE constraint|NOT NULL constraint|FOREIGN KEY constraint/i.test(String(e)))return {error:"Check available stock, serial number and invoice reference. No items were posted."};throw e;
 }
 const record=await env.DB.prepare("SELECT id FROM inventory_pos_documents WHERE tenant_id=? AND ref=?").bind(tenant,ref).first<{id:number}>();
 return redirect("/inventory/pos?invoice="+record!.id);
}
import "../components/expired-portal.css";
const money=(n:number)=>(n/100).toFixed(2);
export default function Pos(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),[keys,setKeys]=useState([1]),[next,setNext]=useState(2);
 return <main className="support-workspace"><h1>Inventory &amp; point of sale</h1>{result?.error&&<p role="alert">{result.error}</p>}
 {d.selected?<section className="expired-editor"><h2>{d.selected.kind==="sale"?"Sales invoice":"Purchase receipt"} #{d.selected.id}</h2><p>{d.selected.counterparty} · {d.selected.issued_at} · {d.branches.find(b=>b.id===d.selected!.branch_id)?.name}</p><StudioTable tableId="t1"><thead><tr>{["Item","Serial / MAC","Quantity","Unit price","Amount (BDT)"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{d.lines.map((l,i)=><tr key={i}><td>{l.item_name}</td><td>{[l.serial,l.mac].filter(Boolean).join(" / ")}</td><td>{l.quantity_milli/1000}</td><td>{money(l.unit_price_minor)}</td><td>{money(l.line_minor)}</td></tr>)}</tbody></StudioTable><p>Total · BDT {money(d.lines.reduce((s,l)=>s+l.line_minor,0))}</p><button onClick={()=>window.print()}>Print</button> <Link to="/inventory/pos">New transaction</Link></section>:
 <Form method="post" className="expired-editor"><input type="hidden" name="ref" value={d.submitRef}/><div className="expired-grid"><label>Document<select name="kind"><option value="sale">Sales invoice</option><option value="purchase">Stock purchase</option></select></label><label>Branch<select name="branch" required>{d.branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><label>Buyer or supplier name<input name="name" maxLength={140} required/></label></div>
 {keys.map(k=><fieldset key={k} className="expired-grid"><label>Item<select required name="item">{d.items.map(i=><option key={i.id} value={i.id}>{i.name} · {i.sku||i.unit}</option>)}</select></label><label>Quantity<input name="qty" type="number" min=".001" step=".001" defaultValue="1" required/></label><label>Unit price (BDT)<input name="price" type="number" min="0" step=".01" required/></label><label>Serial<input name="serial" maxLength={100}/></label><label>MAC<input name="mac" maxLength={17}/></label>{keys.length>1&&<button type="button" onClick={()=>setKeys(keys.filter(v=>v!==k))}>Remove line</button>}</fieldset>)}
 {keys.length<30&&<button type="button" onClick={()=>{setKeys([...keys,next]);setNext(next+1)}}>Add item</button>}<button disabled={!d.branches.length||!d.items.length}>Post document</button></Form>}
 <section><h2>Recent documents</h2>{d.docs.map(v=><p key={v.id}><Link to={"?invoice="+v.id}>#{v.id} · {v.counterparty} · {v.kind} · {v.issued_at}</Link></p>)}</section></main>
}
