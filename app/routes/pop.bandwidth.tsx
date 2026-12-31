import {Form,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {SuitePage,SuiteTable,useCopy} from "../components/BranchSuite";
import type {AuthEnv} from "../lib/auth.server";
import {customerFrom,customerScope,optional,suiteActor,suiteFilter,suitePops} from "../lib/branch-suite.server";

type Usage={pop_id:number;clients:number;download:number;upload:number};
type Client={id:number;name:string|null;username:string|null;pop_name:string;download:number;upload:number};
export async function loader({context,request}:LoaderFunctionArgs){
 const s=await suiteActor(context.cloudflare.env as AuthEnv,request,"customers.view"),{url,pop}=suiteFilter(request);
 const asked=Number(url.searchParams.get("days")),days=[1,7,30].includes(asked)?asked:7;
 // The router agent's saved usage samples. Nothing is estimated.
 const usage=`SELECT customer_id,SUM(download_bytes_delta) AS down,SUM(upload_bytes_delta) AS up FROM network_pppoe_usage_samples
  WHERE customer_id IS NOT NULL AND datetime(sampled_at)>=datetime('now',?) GROUP BY customer_id`;
 const from=`FROM (${usage}) u JOIN ${customerFrom.replace("customers c","customers c ON c.id=u.customer_id")} WHERE c.archived_at IS NULL AND directory_router.pop_id IS NOT NULL AND ${customerScope} AND (?=0 OR directory_router.pop_id=?)`;
 const binds=[`-${days} days`,...s.binds,pop,pop];
 const [pops,totals,top]=await Promise.all([suitePops(s),
  optional(s.db.prepare(`SELECT directory_router.pop_id AS pop_id,COUNT(*) AS clients,SUM(u.down) AS download,SUM(u.up) AS upload ${from} GROUP BY directory_router.pop_id`).bind(...binds).all<Usage>()),
  optional(s.db.prepare(`SELECT c.id,c.name,c.username,pop.name AS pop_name,u.down AS download,u.up AS upload ${from} ORDER BY u.down+u.up DESC LIMIT 20`).bind(...binds).all<Client>())]);
 return {days,pop,pops,totals:totals?.results??null,top:top?.results??[]};
}
function size(bytes:number,number:(n:number)=>string){
 const units=["B","KB","MB","GB","TB"];let n=bytes,i=0;while(n>=1024&&i<units.length-1){n/=1024;i++;}
 return number(Math.round(n*100)/100)+" "+units[i];
}
export default function PopBandwidth(){
 const d=useLoaderData<typeof loader>(),{copy,number}=useCopy(),by=new Map(d.totals?.map(x=>[x.pop_id,x]));
 const shown=d.pops.filter(p=>!d.pop||p.id===d.pop),sum=(key:"download"|"upload"|"clients")=>(d.totals??[]).reduce((n,x)=>n+Number(x[key]),0);
 const measured=!!d.totals?.length;
 return <SuitePage title={["Bandwidth Usage","ব্যান্ডউইথ ব্যবহার"]} note={["Data used by each POP's clients, as measured by its MikroTik.","প্রতিটি POP-এর গ্রাহকেরা কত ডাটা ব্যবহার করেছেন, MikroTik-এর মাপ অনুযায়ী।"]}>
  <section className="bs-panel"><Form method="get" className="bs-filter" key={d.days+"/"+d.pop}>
   <label>{copy("Period","সময়")}<select name="days" defaultValue={d.days}><option value="1">{copy("Last 24 hours","গত ২৪ ঘণ্টা")}</option><option value="7">{copy("Last 7 days","গত ৭ দিন")}</option><option value="30">{copy("Last 30 days","গত ৩০ দিন")}</option></select></label>
   <label>POP<select name="pop" defaultValue={d.pop||""}><option value="">{copy("All POPs","সব POP")}</option>{d.pops.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <button className="bs-plain">{copy("Show","দেখুন")}</button></Form>
   {!measured&&<p className="bs-note" role="status">{copy("No usage has been measured for this period. Turn on usage collection for the POP's MikroTik to see data here.","এই সময়ে কোনো ব্যবহার মাপা হয়নি। ডাটা দেখতে POP-এর MikroTik-এ usage collection চালু করুন।")}</p>}
  </section>
  {measured&&<dl className="bs-cards"><div><dt>{copy("Download","ডাউনলোড")}</dt><dd>{size(sum("download"),number)}</dd></div><div><dt>{copy("Upload","আপলোড")}</dt><dd>{size(sum("upload"),number)}</dd></div><div><dt>{copy("Measured clients","মাপা গ্রাহক")}</dt><dd>{number(sum("clients"))}</dd></div></dl>}
  <section className="bs-panel"><h2>{copy("Usage by POP","POP অনুযায়ী ব্যবহার")}</h2><SuiteTable id="pop-usage" columns={[["POP","POP"],["Measured clients","মাপা গ্রাহক",true],["Download","ডাউনলোড",true],["Upload","আপলোড",true],["Total","মোট",true]]}
   rows={shown.map(p=>{const u=by.get(p.id);return {key:p.id,cells:[<><strong>{p.name}</strong><small>{p.parent_name?copy("Sub-POP of ","Sub-POP, প্যারেন্ট ")+p.parent_name:p.branch_name}</small></>,
    ...(u?[number(u.clients),size(u.download,number),size(u.upload,number),size(u.download+u.upload,number)]:["—","—","—","—"])]};})}/></section>
  {d.top.length>0&&<section className="bs-panel"><h2>{copy("Top 20 clients","সবচেয়ে বেশি ব্যবহার করা ২০ গ্রাহক")}</h2><SuiteTable id="pop-usage-clients" columns={[["Client","গ্রাহক"],["POP","POP"],["Download","ডাউনলোড",true],["Upload","আপলোড",true]]}
   rows={d.top.map(c=>({key:c.id,cells:[<>{c.name}<small>{c.username}</small></>,c.pop_name,size(c.download,number),size(c.upload,number)]}))}/></section>}
 </SuitePage>;
}
