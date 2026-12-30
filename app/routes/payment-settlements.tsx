import { useUiLanguage } from "../lib/use-ui-language";
import { SettingsWorkspaceNav } from "../components/SettingsWorkspaceNav";
import {canViewPaymentSettings} from "../lib/payment-settings-access.server";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {Form,Link,useActionData,useLoaderData} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {executeFinalSettlement,rejectManualSettlement,SettlementError} from "../lib/payment-settlement.server";
import {PAYMENT_REVIEW_SCOPE_SQL,PAYMENT_GLOBAL_REVIEW_SQL,paymentReviewScopeArgs,scopedPendingPayment,guardStaffSettlement} from "../lib/payment-review-scope.server";

const send=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
type SettlementRow={
 id:number;payment_id:number;invoice_id:number;customer_id:number;amount:number;payment_method:string;
 payment_status:string;sender_number:string|null;transaction_id:string|null;customer_name:string;
 invoice_number:string;customer_code:string|null;branch_name:string|null;pop_name:string|null;
 settlement_status:string|null;settlement_mode:string|null;created_at:string;staff_reviewable:number;
};
const tabs=["pending","auto","rejected"] as const;
type Tab=typeof tabs[number];
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)return send({success:false,error:"Staff authentication required"},401);
 if(!hasPermission(session,"payments.settlement.view"))return send({success:false,error:"Settlement viewing permission required"},403);
 const params=new URL(request.url).searchParams;
 const raw=params.get("tab");
 const requested=Number(params.get("page")||1);
 const page=Number.isSafeInteger(requested)&&requested>0?Math.min(requested,100000):1;
 const pageSize=50;
 const tab:Tab=tabs.includes(raw as Tab)?raw as Tab:"pending";
 const filter=tab==="pending"?"p.payment_status='pending' AND (s.status IS NULL OR s.status='pending')":
  tab==="auto"?"s.status='auto_settled'":"(s.status='rejected' OR (s.id IS NULL AND p.payment_status='rejected'))";
 const sql="SELECT p.id,p.id AS payment_id,p.invoice_id,p.customer_id,(p.amount+p.advance_amount) AS amount,p.advance_amount,p.payment_method,p.payment_status,"+
  "COALESCE(s.sender_number,p.payer_phone) AS sender_number,COALESCE(s.transaction_id,p.reference,p.transaction_id) AS transaction_id,"+
  "c.name AS customer_name,c.client_code AS customer_code,i.invoice_number,"+
  "COALESCE(b.name,rb.name) AS branch_name,COALESCE(po.name,rp.name) AS pop_name,"+
  "s.status AS settlement_status,s.settlement_mode,p.created_at,(r.branch_id IS NOT NULL OR ?=1) AS staff_reviewable "+
  "FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN customers c ON c.id=p.customer_id "+
  "LEFT JOIN payment_settlements s ON s.payment_id=p.id "+
  "LEFT JOIN branches b ON b.id=s.branch_id LEFT JOIN pops po ON po.id=s.pop_id "+
  "LEFT JOIN packages pkg ON pkg.id=c.package_id "+
  "LEFT JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(pkg.mikrotik_router_id,0),"+
  "(SELECT nd.router_id FROM customer_network_devices nd WHERE nd.customer_id=c.id AND nd.router_id IS NOT NULL AND nd.status!='retired' LIMIT 1)) AND r.is_active=1 "+
  "LEFT JOIN branches rb ON rb.id=r.branch_id LEFT JOIN pops rp ON rp.id=r.pop_id "+
  "WHERE "+filter+" AND lower(p.payment_method) IN ('bkash','nagad','rocket','sslcommerz','manual_send_money','cash') "+
  "AND "+PAYMENT_REVIEW_SCOPE_SQL+" AND ("+PAYMENT_GLOBAL_REVIEW_SQL+
  " OR (r.id IS NOT NULL AND (s.branch_id IS NULL OR s.branch_id IS r.branch_id) AND (s.pop_id IS NULL OR s.pop_id IS r.pop_id))) "+
  "ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?";
 const rows=await env.DB.prepare(sql).bind(["admin","super_admin"].includes(session.role)?1:0,...paymentReviewScopeArgs(session),session.staffId,session.role,pageSize+1,(page-1)*pageSize).all<SettlementRow>();
 return send({success:true,tab,page,hasNext:page<100000&&(rows.results||[]).length>pageSize,rows:(rows.results||[]).slice(0,pageSize),showPaymentGateways:canViewPaymentSettings(session),canSettle:hasPermission(session,"billing.collect")&&hasPermission(session,"payment.approve_settlement"),
  note:"Payments/invoices remain the source of truth. No PPPoE enable command is issued without verified billing-origin suspension and a safe Router Agent sync."});
}
export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST")return send({success:false,error:"POST required"},405);
 if(!isSameOrigin(request))return send({success:false,error:"Same origin required"},403);
 const env=context.cloudflare.env as AuthEnv,session=await getStaffSession(env,request);
 if(!session)return send({success:false,error:"Login required"},401);
 if(!hasPermission(session,"billing.collect")||!hasPermission(session,"payment.approve_settlement"))return send({success:false,error:"billing.collect permission required"},403);
 const form=await request.formData(),id=Number(form.get("payment_id")),op=String(form.get("operation")||"");
 if(!Number.isSafeInteger(id)||id<1||!["approve","reject"].includes(op))
  return send({success:false,error:"Invalid payment/operation"},400);
 try{
  const pending=await scopedPendingPayment(env.DB,id,session);
  if(!pending)return send({success:false,error:"Payment unavailable in assigned scope"},403);
  const guarded=guardStaffSettlement(env.DB,session,id,pending.customer_id);
  const result=op==="approve"
    ?await executeFinalSettlement(guarded,id,session)
    :await rejectManualSettlement(guarded,id,session,String(form.get("reason")||"").slice(0,500));
  return send({success:true,result,message:op==="approve"?"Payment settled and invoice/ledger updated. Connectivity unchanged until a verified authorized restore.":"Payment rejected and audited; no funds posted."});
 }catch(error){
  if(error instanceof SettlementError)return send({success:false,error:error.message},error.status);
  console.error("Payment settlement decision failed",error instanceof Error?error.message:"unknown");
  return send({success:false,error:"Settlement transaction failed. Refresh and inspect history before retrying."},500);
 }
}
const cell:React.CSSProperties={textAlign:"left",padding:"10px 12px",borderBottom:"1px solid #e2e8f0",fontSize:12};
export default function PaymentSettlements(){
  const { t } = useUiLanguage();
 const data=useLoaderData<typeof loader>() as {success:boolean;error?:string;tab:Tab;page:number;hasNext:boolean;rows:SettlementRow[];showPaymentGateways:boolean;canSettle:boolean;note:string};
 const action=useActionData<typeof action>() as {success?:boolean;error?:string;message?:string}|undefined;
 if(!data.success)return <p role="alert">{data.error}</p>;
 const tabsUi:{key:Tab;label:string}[]=[
  {key:"pending",label:"Pending Manual Settlements"},
  {key:"auto",label:"Auto-Settled History"},
  {key:"rejected",label:"Rejected"}
 ];
 return <main style={{maxWidth:1250,margin:"0 auto",color:"#1e293b"}}><SettingsWorkspaceNav visible={{payments:data.showPaymentGateways,settlements:true}}/>
  <header style={{marginBottom:14}}>
   <p style={{fontSize:12,color:"#64748b"}}>{t("Billing / Payment Settlements")}</p>
   <h1 style={{fontSize:25,margin:"5px 0"}}>{t("Payment Settlements")}</h1>
   <p style={{fontSize:12,color:"#64748b"}}>{data.note}</p>
  </header>
  <nav style={{display:"flex",gap:9,margin:"14px 0",flexWrap:"wrap"}}>
    {tabsUi.map(t=><Link key={t.key} to={"/billing/payment-settlements?tab="+t.key}
      aria-current={data.tab===t.key?"page":undefined}
      style={{padding:"9px 12px",background:data.tab===t.key?"#1e3a5f":"#f1f5f9",borderRadius:8,
      color:data.tab===t.key?"white":"#334155",fontWeight:700,fontSize:12,textDecoration:"none"}}>{t.label}</Link>)}
  </nav>
  {action?.message&&<p role="status" style={{color:"#166534"}}>{action.message}</p>}
  {action?.error&&<p role="alert" style={{color:"#b42318"}}>{action.error}</p>}
  <section style={{background:"#fff",border:"1px solid #dce5ef",borderRadius:12,padding:12}}>
   <p style={{color:"#64748b",fontSize:12,margin:0}}>{data.rows.length} {t("records")} · {t("Page")} {data.page}. {t("Branch/POP access is checked again on each approval.")}</p>
   <div style={{overflowX:"auto",marginTop:10}}>
    <table style={{width:"100%",minWidth:950,borderCollapse:"collapse"}}>
     <thead><tr style={{background:"#e9f1f7"}}>{["Customer","Branch / POP","Gateway","Amount","Sender Number","TrxID","Invoice","Status","Actions"].map(h=><th key={h} style={cell}>{h}</th>)}</tr></thead>
     <tbody>
      {data.rows.map(p=><tr key={p.id}>
       <td style={cell}><strong>{p.customer_name}</strong><div>{p.customer_code||"—"}</div></td>
       <td style={cell}>{p.branch_name||"Unassigned"}{p.pop_name?" / "+p.pop_name:""}</td>
       <td style={cell}>{p.payment_method}</td>
       <td style={cell}>৳{Number(p.amount).toLocaleString("en-BD")}</td>
       <td style={cell}>{p.sender_number||"—"}</td>
       <td style={cell}><code>{p.transaction_id||"—"}</code></td>
       <td style={cell}>{p.invoice_number}</td>
       <td style={cell}>{p.settlement_status||p.payment_status}</td>
       <td style={cell}>{data.tab==="pending"&&data.canSettle&&p.staff_reviewable===1?<div style={{display:"grid",gap:5,minWidth:155}}>
         <Form method="post"><input type="hidden" name="payment_id" value={p.id}/><input type="hidden" name="operation" value="approve"/>
          <button type="submit" style={{padding:8,border:0,borderRadius:7,background:"#047857",color:"#fff",fontSize:12,fontWeight:700}}>
           {t("Approve Settlement (review ON)")}
          </button>
         </Form>
         <Form method="post"><input type="hidden" name="payment_id" value={p.id}/><input type="hidden" name="operation" value="reject"/>
          <input name="reason" maxLength={500} placeholder={t("Reject reason")} aria-label={t("Reject reason")} style={{width:"100%",padding:6,border:"1px solid #cbd5e1",borderRadius:7}}/>
          <button type="submit" style={{marginTop:4,padding:"7px 12px",border:"1px solid #efb9b9",borderRadius:7,background:"#fff1f2",color:"#9f1239",fontWeight:700}}>{t("Reject")}</button>
         </Form>
        </div>:"—"}</td>
      </tr>)}
      {!data.rows.length&&<tr><td colSpan={9} style={{padding:20,color:"#64748b",textAlign:"center"}}>{t("No settlements for this tab and branch scope.")}</td></tr>}
     </tbody>
    </table>
   </div>
   <nav aria-label={t("Payment settlement pages")} style={{display:"flex",gap:12,marginTop:12}}>
    {data.page>1&&<Link to={"/billing/payment-settlements?tab="+data.tab+"&page="+(data.page-1)}>{t("Previous")}</Link>}
    {data.hasNext&&<Link to={"/billing/payment-settlements?tab="+data.tab+"&page="+(data.page+1)}>{t("Next")}</Link>}
   </nav>
  </section>
  <p style={{fontSize:12,color:"#9a3412",marginTop:12}}>Important: “Approve &amp; Enable User” settles the invoice and ledger only. The PPPoE ON command is NOT issued automatically, because an OFF state may be a manual security or service restriction. Use the existing authorized Client ON/OFF control after verifying billing-related suspension. Unverified gateway claims are never auto-approved.</p>
 </main>;
}
