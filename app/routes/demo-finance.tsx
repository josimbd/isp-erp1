import {displayBdt} from "../lib/display-format";
import type { LoaderFunctionArgs } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { useLoaderData } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Row={id:number;demo_key:string;category:string;branch_name:string;pop_name:string|null;reference:string;description:string;quantity:number;unit:string|null;amount:number;status:string;created_at:string};
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv;
 const session=await getStaffSession(env,request);
 if(!session)return new Response("Unauthorized",{status:401});
 if(!hasPermission(session,"payments.branch_ledger.view")&&session.role!=="admin"&&session.role!=="super_admin")return new Response("Finance permission required",{status:403});
 const exists=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='demo_branch_pop_operations'").first();
 if(!exists)return {installed:false,branches:[],pops:[],accounts:[],ledger:[],operations:[]};
 const [branches,pops,accounts,ledger,operations]=await Promise.all([
  env.DB.prepare("SELECT id,code AS branch_code,name,status FROM demo_branches ORDER BY name").all(),
  env.DB.prepare("SELECT p.id,p.code AS pop_code,p.name,p.status,b.name AS branch_name FROM demo_pops p JOIN demo_branches b ON b.id=p.branch_id ORDER BY p.name").all(),
  env.DB.prepare("SELECT a.id,a.name AS account_name,a.account_type,a.branch_id,a.pop_id,b.name AS branch_name,p.name AS pop_name,COALESCE((SELECT SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END) FROM demo_finance_ledger_entries l WHERE l.account_id=a.id),0) AS balance FROM demo_finance_accounts a JOIN demo_branches b ON b.id=a.branch_id LEFT JOIN demo_pops p ON p.id=a.pop_id ORDER BY a.name").all(),
  env.DB.prepare("SELECT l.id,l.direction,l.amount,l.reference AS reference_id,l.description,l.created_at,a.name AS account_name FROM demo_finance_ledger_entries l JOIN demo_finance_accounts a ON a.id=l.account_id ORDER BY l.id DESC LIMIT 100").all(),
  env.DB.prepare("SELECT o.*,b.name AS branch_name,p.name AS pop_name FROM demo_branch_pop_operations o JOIN demo_branches b ON b.id=o.branch_id LEFT JOIN demo_pops p ON p.id=o.pop_id ORDER BY o.id DESC").all<Row>()
 ]);
 return {installed:true,branches:branches.results,pops:pops.results,accounts:accounts.results,ledger:ledger.results,operations:operations.results};
}
const panel:React.CSSProperties={background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:16,minWidth:0};
const th:React.CSSProperties={padding:10,textAlign:"left",background:"#f1f5f9",fontSize:12,whiteSpace:"nowrap"};
const td:React.CSSProperties={padding:10,borderBottom:"1px solid #edf1f5",fontSize:12,verticalAlign:"top"};
const money=(n:number)=>displayBdt(n||0, {minimumFractionDigits:2,maximumFractionDigits:2});
export default function DemoFinancePage(){
 const {t}=useUiLanguage();
 const d=useLoaderData<typeof loader>();
 if(!d.installed)return <main style={{maxWidth:1000}}><h1>{t("DEMO Branch / POP Finance")}</h1><div style={{...panel,borderColor:"#f59e0b"}}><strong>{t("Local DEMO dataset is not installed.")}</strong><p>{t("This page shows DEMO data only. On a disposable local D1 database, run scripts/seed-demo-branch-finance.sql after migrations. Do not run this seed on the production database.")}</p></div></main>;
 const accounts=d.accounts as any[],ops=d.operations as Row[],ledger=d.ledger as any[];
 const total=accounts.reduce((s,a)=>s+Number(a.balance||0),0);
 const statusColor=(s:string)=>s==="approved"||s==="posted"?"#047857":s==="rejected"?"#b91c1c":"#b45309";
 return <main style={{maxWidth:1250,color:"#1e293b"}}>
 <header style={{marginBottom:18}}><div style={{fontSize:12,color:"#64748b"}}>{t("JupiterBD ERP / Sandbox")}</div><h1 style={{fontSize:25,margin:"6px 0"}}>{t("DEMO Branch / POP Finance")}</h1><p style={{color:"#64748b",margin:0}}>{t("DEMO-prefixed sample accounts only. They are entirely separate from real customers, payments, and payroll. This dashboard is read-only and does not post or move real money.")}</p><div style={{display:"inline-block",marginTop:10,padding:"5px 9px",borderRadius:6,background:"#fef3c7",color:"#92400e",fontWeight:800,fontSize:11}}>{t("DEMO MODE · READ ONLY")}</div></header>
 <section style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:10,marginBottom:16}}>{[["DEMO Branches",d.branches.length],["DEMO POPs",d.pops.length],["DEMO Accounts",accounts.length],["Sample Ledger Rows",ledger.length],["Operations",ops.length],["Account Balance Total",money(total)]].map(([k,v])=><div key={String(k)} style={panel}><div style={{fontSize:12,color:"#64748b"}}>{k}</div><strong style={{fontSize:22}}>{v}</strong></div>)}</section>
 <section style={{...panel,marginBottom:16}}><h2 style={{fontSize:17,marginTop:0}}>{t("Branch → POP Structure")}</h2><div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:10}}>{(d.branches as any[]).map(b=><div key={b.id} style={{border:"1px solid #e2e8f0",borderRadius:9,padding:12}}><strong>{b.name}</strong><div style={{fontSize:11,color:"#64748b"}}>{b.branch_code} · {b.status}</div>{(d.pops as any[]).filter(p=>p.branch_name===b.name).map(p=><div key={p.id} style={{marginTop:9,padding:"8px 10px",background:"#f8fafc",borderRadius:7}}>↳ {p.name}<div style={{fontSize:11,color:"#64748b"}}>{p.pop_code} · {p.status}</div></div>)}</div>)}</div></section>
 <section style={{...panel,marginBottom:16}}><h2 style={{fontSize:17,marginTop:0}}>{t("DEMO Account Balances")}</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:650}}><thead><tr>{["Account","Branch","POP","Type","Balance"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{accounts.map(a=><tr key={a.id}><td style={td}>{a.account_name}</td><td style={td}>{a.branch_name}</td><td style={td}>{a.pop_name||"Branch-wide"}</td><td style={td}>{a.account_type}</td><td style={{...td,fontWeight:700}}>{money(a.balance)}</td></tr>)}</tbody></table></div></section>
 <section style={{...panel,marginBottom:16}}><h2 style={{fontSize:17,marginTop:0}}>{t("DEMO Operations Register")}</h2><p style={{fontSize:12,color:"#64748b"}}>{t("SMS credit, expense, refund, salary, salary advance, purchase and inventory sample records. Approval status is illustrative; no external service or actual payment was executed.")}</p><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:850}}><thead><tr>{["Category","Branch / POP","Reference","Description","Qty","Amount","Status"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{ops.map(o=><tr key={o.id}><td style={td}>{o.category.replaceAll("_"," ")}</td><td style={td}>{o.branch_name}{o.pop_name?" / "+o.pop_name:""}</td><td style={td}>{o.reference}</td><td style={td}>{o.description}</td><td style={td}>{o.quantity} {o.unit||""}</td><td style={td}>{money(o.amount)}</td><td style={{...td,color:statusColor(o.status),fontWeight:700}}>{o.status.toUpperCase()}</td></tr>)}</tbody></table></div></section>
 <section style={panel}><h2 style={{fontSize:17,marginTop:0}}>{t("DEMO Ledger")}</h2><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:750}}><thead><tr>{["Date","Account","Direction","Amount","Reference","Description"].map(x=><th key={x} style={th}>{x}</th>)}</tr></thead><tbody>{ledger.map(l=><tr key={l.id}><td style={td}>{String(l.created_at).slice(0,16)}</td><td style={td}>{l.account_name}</td><td style={td}>{l.direction}</td><td style={td}>{money(l.amount)}</td><td style={td}>{l.reference_id}</td><td style={td}>{l.description}</td></tr>)}</tbody></table></div></section>
 </main>;
}
