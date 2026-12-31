import {useState} from "react";
import {Form,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {Save,SetupPending,SuiteFilter,SuitePage,SuitePages,SuiteTable,useCopy} from "../components/BranchSuite";
import {isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {answer,audit,customerFrom,customerScope,customerSearch,inScope,optional,PAGE_SIZE,reference,suiteActor,suiteFilter,suitePops,wholeNumber} from "../lib/branch-suite.server";
import {priceLockError} from "../lib/price-lock.server";

type History={id:number;reference:string;customer_id:number;customer_name:string|null;from_name:string|null;to_name:string|null;monthly_bill:number;reason:string;actor_name:string|null;created_at:string};
type Router={id:number;name:string;pop_id:number};
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await suiteActor(context.cloudflare.env as AuthEnv,request,"customers.view"),{q,page,pop}=suiteFilter(request);
 const canTransfer=s.headOffice&&s.can("customers.update");
 const [pops,history,routers]=await Promise.all([suitePops(s),
  optional(s.db.prepare(`SELECT h.id,h.reference,h.customer_id,c.name AS customer_name,COALESCE(a.name,ab.name) AS from_name,b.name AS to_name,h.monthly_bill,h.reason,staff.name AS actor_name,h.created_at
   FROM customer_pop_transfers h JOIN customers c ON c.id=h.customer_id LEFT JOIN pops a ON a.id=h.from_pop_id LEFT JOIN branches ab ON ab.id=h.from_branch_id LEFT JOIN pops b ON b.id=h.to_pop_id LEFT JOIN staff ON staff.id=h.actor_id
   WHERE (${inScope("h.from_branch_id","h.from_pop_id")} OR ${inScope("h.to_branch_id","h.to_pop_id")}) AND (?=0 OR h.from_pop_id=? OR h.to_pop_id=?) AND ${customerSearch}
   ORDER BY h.id DESC LIMIT ? OFFSET ?`).bind(...s.binds,...s.binds,pop,pop,pop,q,q,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<History>()),
  canTransfer?s.db.prepare("SELECT r.id,r.name,r.pop_id FROM erp_mikrotik_routers r JOIN pops p ON p.id=r.pop_id AND p.status='active' WHERE r.is_active=1 ORDER BY r.name").all<Router>():null]);
 return {pops,page,canTransfer,superAdmin:s.superAdmin,routers:routers?.results??[],ready:history!==null,more:(history?.results.length??0)>PAGE_SIZE,
  history:(history?.results??[]).slice(0,PAGE_SIZE),nextRef:"TR-"+crypto.randomUUID().slice(0,8).toUpperCase()};
}
export async function action({context,request}:ActionFunctionArgs){
 const s=await suiteActor(context.cloudflare.env as AuthEnv,request,"customers.update");
 if(request.method!=="POST"||!isSameOrigin(request)||!s.headOffice)throw new Response("Permission required",{status:403});
 const f=await request.formData();
 return answer(async()=>{
  const ref=reference(f.get("reference")),router=wholeNumber(f.get("router_id")),reason=String(f.get("reason")||"").trim().slice(0,500),find=String(f.get("client")||"").trim().slice(0,120);
  const done=await s.db.prepare("SELECT 1 FROM customer_pop_transfers WHERE reference=? AND actor_id=?").bind(ref,s.actor.staffId).first();
  if(done)return "Client transferred.";
  if(!reason)throw new Response("Enter a reason.",{status:400});
  const matches=(await s.db.prepare(`SELECT c.id,c.package_id,c.monthly_bill,c.updated_at,c.mikrotik_router_id,directory_router.id AS router_id,directory_router.branch_id,directory_router.pop_id
   FROM ${customerFrom} WHERE c.archived_at IS NULL AND ${customerScope} AND lower(trim(COALESCE(c.status,'')))<>'left'
   AND lower(?) IN (lower(trim(COALESCE(c.client_code,''))),lower(trim(COALESCE(c.username,''))),trim(COALESCE(c.phone,'')))LIMIT 2`).bind(...s.binds,find)
   .all<{id:number;package_id:number|null;monthly_bill:number|null;updated_at:string|null;mikrotik_router_id:number|null;router_id:number;branch_id:number|null;pop_id:number|null}>()).results;
  if(!find||!matches.length)throw new Response("Client not found.",{status:404});
  if(matches.length>1)throw new Response("More than one client matches. Use the client code.",{status:409});
  const client=matches[0],target=await s.db.prepare("SELECT r.id,r.pop_id,p.branch_id FROM erp_mikrotik_routers r JOIN pops p ON p.id=r.pop_id AND p.branch_id IS r.branch_id AND p.status='active' WHERE r.id=? AND r.is_active=1")
   .bind(router).first<{id:number;pop_id:number;branch_id:number|null}>();
  if(!target)throw new Response("Select an active router of the new POP.",{status:400});
  if(target.pop_id===client.pop_id)throw new Response("The client is already in this POP.",{status:409});
  if(await s.db.prepare("SELECT 1 FROM customer_network_devices WHERE customer_id=? AND router_id IS NOT NULL AND router_id<>? AND status!='retired' LIMIT 1").bind(client.id,target.id).first())
   throw new Response("A device of this client is still linked to the old router. Change the device first.",{status:409});
  const locked=await priceLockError(s.db,s.actor,{packageId:client.package_id,routerId:target.id,amount:Number(client.monthly_bill||0)},f.get("price_override")==="1");
  if(locked)throw new Response(locked,{status:409});
  // Imported clients may also carry the owner on their own row.
  const owned=(await s.db.prepare("SELECT name FROM pragma_table_info('customers') WHERE name IN ('branch_id','pop_id')").all<{name:string}>()).results.length===2;
  const [moved]=await s.db.batch([
   s.db.prepare(`UPDATE customers SET mikrotik_router_id=?,${owned?"branch_id=CASE WHEN pop_id IS NULL AND branch_id IS NULL THEN NULL ELSE ? END,pop_id=CASE WHEN pop_id IS NULL AND branch_id IS NULL THEN NULL ELSE ? END,":""}updated_at=strftime('%Y-%m-%d %H:%M:%f','now')
    WHERE id=? AND archived_at IS NULL AND updated_at IS ? AND mikrotik_router_id IS ? AND monthly_bill IS ?`).bind(target.id,...(owned?[target.branch_id,target.pop_id]:[]),client.id,client.updated_at,client.mikrotik_router_id,client.monthly_bill),
   s.db.prepare(`INSERT INTO customer_pop_transfers(reference,customer_id,from_router_id,to_router_id,from_branch_id,from_pop_id,to_branch_id,to_pop_id,monthly_bill,reason,actor_id)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE changes()=1`).bind(ref,client.id,client.router_id,target.id,client.branch_id,client.pop_id,target.branch_id,target.pop_id,Number(client.monthly_bill||0),reason,s.actor.staffId),
   s.db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'customer.pop.transfer','branches','customer',?,? WHERE changes()=1")
    .bind(s.actor.staffId,String(client.id),JSON.stringify({reference:ref,from_pop:client.pop_id,to_pop:target.pop_id,to_router:target.id,price_override:f.get("price_override")==="1",reason}))
  ]);
  if(moved.meta.changes!==1)throw new Response("The client changed. Reload and try again.",{status:409});
  return "Client transferred.";
 });
}
export default function PopTransfers(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{copy,money,when}=useCopy(),[pop,setPop]=useState("");
 const name=(id:number)=>d.pops.find(p=>p.id===id)?.name;
 return <SuitePage title={["Customer Transfers","গ্রাহক স্থানান্তর"]} note={["Move a client from one POP to another and keep the full history.","এক POP থেকে অন্য POP-এ গ্রাহক সরান। পুরো ইতিহাস এখানেই থাকবে।"]} result={result}>
  {!d.ready&&<SetupPending/>}
  {d.ready&&d.canTransfer&&<section className="bs-panel"><h2>{copy("Transfer Form","স্থানান্তর ফর্ম")}</h2>
   <Form method="post" className="bs-form" key={d.nextRef}><input type="hidden" name="reference" value={d.nextRef}/>
    <label>{copy("Client code, PPPoE ID or phone","গ্রাহকের কোড, PPPoE আইডি বা ফোন")}<input name="client" required maxLength={120}/></label>
    <label>{copy("New POP / Sub-POP","নতুন POP / Sub-POP")}<select value={pop} required onChange={e=>setPop(e.target.value)}><option value="">{copy("Select a POP","POP বাছাই করুন")}</option>{[...new Set(d.routers.map(r=>r.pop_id))].map(id=><option key={id} value={id}>{name(id)??id}</option>)}</select></label>
    <label>{copy("Router of the new POP","নতুন POP-এর রাউটার")}<select name="router_id" required key={pop}><option value="">{copy("Select a router","রাউটার বাছাই করুন")}</option>{d.routers.filter(r=>String(r.pop_id)===pop).map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <label>{copy("Reason","কারণ")}<input name="reason" required maxLength={500}/></label>
    {d.superAdmin&&<label className="bs-check"><input type="checkbox" name="price_override" value="1"/>{copy("Allow a bill below the new POP's buy rate","নতুন POP-এর কেনা রেটের কম বিল অনুমোদন করুন")}</label>}
    <Save>{copy("Transfer","স্থানান্তর করুন")}</Save></Form>
   <p className="bs-note" style={{marginTop:12}}>{copy("The bill, dues and payments stay the same. No command goes to the MikroTik, so create or sync the PPPoE account on the new router.","বিল, বকেয়া ও পেমেন্ট একই থাকে। MikroTik-এ কোনো কমান্ড যায় না, তাই নতুন রাউটারে PPPoE অ্যাকাউন্ট তৈরি বা sync করে নিন।")}</p></section>}
  {d.ready&&<section className="bs-panel"><h2>{copy("Transfer History","স্থানান্তরের ইতিহাস")}</h2><SuiteFilter pops={d.pops}/>
   <SuiteTable id="pop-transfers" columns={[["Date","তারিখ"],["Client","গ্রাহক"],["From","আগের POP"],["To","নতুন POP"],["Monthly bill","মাসিক বিল",true],["Reason","কারণ"],["By","করেছেন"]]}
    rows={d.history.map(h=>({key:h.id,cells:[<>{when(h.created_at)}<small>{h.reference}</small></>,h.customer_name,h.from_name||copy("Main ISP","মূল ISP"),h.to_name,money(Math.round(h.monthly_bill*100)),h.reason,h.actor_name]}))}/>
   <SuitePages page={d.page} more={d.more}/></section>}
 </SuitePage>;
}
