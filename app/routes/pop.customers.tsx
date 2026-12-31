import {Link,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {CustomerConnectionControl} from "../components/customer-connection-control";
import {SuiteFilter,SuitePage,SuitePages,SuiteTable,SuiteTabs,useCopy} from "../components/BranchSuite";
import type {AuthEnv} from "../lib/auth.server";
import {customerFrom,customerScope,customerSearch,PAGE_SIZE,suiteActor,suiteFilter,suitePops} from "../lib/branch-suite.server";

type Row={id:number;name:string|null;phone:string|null;username:string|null;client_code:string|null;monthly_bill:number|null;expire_date:string|null;
 status:string|null;package_name:string|null;pop_name:string;branch_name:string|null;left_at:string|null};
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await suiteActor(context.cloudflare.env as AuthEnv,request,"customers.view"),{url,q,page,pop}=suiteFilter(request);
 const tab=url.searchParams.get("tab")==="left"?"left":"active";
 const left="(lower(trim(COALESCE(c.status,'')))='left' OR lower(trim(COALESCE(c.billing_status,'')))='left')";
 const where=`c.archived_at IS NULL AND directory_router.pop_id IS NOT NULL AND ${customerScope} AND (?=0 OR directory_router.pop_id=?) AND ${customerSearch}`;
 const binds=[...s.binds,pop,pop,q,q];
 const [rows,counts,pops]=await Promise.all([
  s.db.prepare(`SELECT c.id,c.name,c.phone,c.username,c.client_code,c.monthly_bill,c.expire_date,c.status,p.name AS package_name,pop.name AS pop_name,branch.name AS branch_name,
   (SELECT MAX(h.left_at) FROM customer_left_history h WHERE h.customer_id=c.id) AS left_at
   FROM ${customerFrom} WHERE ${where} AND ${tab==="left"?left:"NOT "+left} ORDER BY c.id DESC LIMIT ? OFFSET ?`)
   .bind(...binds,PAGE_SIZE+1,(page-1)*PAGE_SIZE).all<Row>(),
  s.db.prepare(`SELECT COUNT(CASE WHEN ${left} THEN 1 END) AS gone,COUNT(*) AS total FROM ${customerFrom} WHERE ${where}`).bind(...binds).first<{gone:number;total:number}>(),
  suitePops(s)
 ]);
 const gone=Number(counts?.gone||0);
 return {tab,page,pops,rows:rows.results.slice(0,PAGE_SIZE),more:rows.results.length>PAGE_SIZE,active:Number(counts?.total||0)-gone,gone,
  canCreate:s.can("customers.create"),canEdit:s.can("customers.update"),canControl:s.can("network.mikrotik.manage")};
}
export default function PopCustomers(){
 const d=useLoaderData<typeof loader>(),{copy,money,number}=useCopy(),left=d.tab==="left";
 return <SuitePage title={["POP / Reseller Customers","POP / রিসেলার গ্রাহক"]} note={["Clients connected through a POP or Sub-POP router.","POP বা Sub-POP-এর রাউটারে যুক্ত গ্রাহকদের তালিকা।"]}
  action={d.canCreate&&<Link className="bs-3d" to="/customers/new">+ {copy("Add Customer","গ্রাহক যোগ করুন")}</Link>}>
  <SuiteTabs current={d.tab} tabs={[["active",`Active Customers (${number(d.active)})`,`সক্রিয় গ্রাহক (${number(d.active)})`],["left",`Left Customers (${number(d.gone)})`,`চলে যাওয়া গ্রাহক (${number(d.gone)})`]]}/>
  <section className="bs-panel"><SuiteFilter pops={d.pops}/>
   <SuiteTable id="pop-customers" columns={[["Client","গ্রাহক"],["POP","POP"],["Package","প্যাকেজ"],["Monthly bill","মাসিক বিল",true],
     left?["Left on","চলে যাওয়ার তারিখ"]:["Expiry","মেয়াদ"],...(d.canControl&&!left?[["Internet","ইন্টারনেট"] as const]:[]),["Action","কাজ"]]}
    rows={d.rows.map(r=>({key:r.id,cells:[
     <><strong>{r.name||"—"}</strong><small>{[r.client_code,r.username,r.phone].filter(Boolean).join(" · ")}</small></>,
     <>{r.pop_name}<small>{r.branch_name}</small></>,r.package_name||"—",money(Math.round(Number(r.monthly_bill||0)*100)),
     (left?r.left_at:r.expire_date)?.slice(0,10)||"—",
     ...(d.canControl&&!left?[<CustomerConnectionControl key="net" customerId={r.id} customerName={r.name??undefined} customerCode={r.client_code??undefined} lazy presentation="list"/>]:[]),
     <span className="bs-actions" key="go"><Link className="bs-plain" to={"/customers/"+r.id}>{copy("Open","দেখুন")}</Link>{d.canEdit&&<Link className="bs-plain" to={"/customers/"+r.id+"/edit"}>{copy("Edit","এডিট")}</Link>}</span>]}))}/>
   <SuitePages page={d.page} more={d.more}/></section>
 </SuitePage>;
}
