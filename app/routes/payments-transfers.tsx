import {displayBdt} from "../lib/display-format";
import { StudioTable } from "../components/StudioTable";
import { useUiLanguage } from "../lib/use-ui-language";
import { useEffect, useState } from "react";
import { useRouteLoaderData } from "react-router";

type Account={id:number;account_name:string;account_type:string;balance:number};
type Transfer={id:number;request_number:string;from_account:string;to_account:string;amount:number;currency:string;reference:string|null;reason:string;status:string;created_at:string;requested_by:number;approved_by:number|null};
export default function PaymentTransfersPage(){
  const { t } = useUiLanguage();
 const grants=(useRouteLoaderData("root") as {sessionPermissions?:string[]}|undefined)?.sessionPermissions??[];
 const canRequest=grants.includes("*")||grants.includes("payments.transfer.request");
 const [rows,setRows]=useState<Transfer[]>([]);const [accounts,setAccounts]=useState<Account[]>([]);const [loading,setLoading]=useState(true);const [saving,setSaving]=useState(false);const [error,setError]=useState("");const [notice,setNotice]=useState("");
 const [from,setFrom]=useState("");const [to,setTo]=useState("");const [amount,setAmount]=useState("");const [reference,setReference]=useState("");const [reason,setReason]=useState("");
 async function load(){setLoading(true);try{const r=await fetch("/api/payment-transfers",{credentials:"same-origin",cache:"no-store"});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Transfer list unavailable");setRows(j.data||[]);}catch(e){setError(e instanceof Error?e.message:"Could not load transfers");}finally{setLoading(false);}}
 useEffect(()=>{void load();void fetch("/api/finance-accounts",{credentials:"same-origin",cache:"no-store"}).then(r=>r.ok?r.json() as Promise<{success?:boolean;data?:any[]}>:null).then(j=>{if(j?.success)setAccounts(j.data||[])}).catch(()=>{});},[]);
 async function submit(e:React.FormEvent){e.preventDefault();setSaving(true);setError("");setNotice("");try{const r=await fetch("/api/payment-transfers",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({from_account:from,to_account:to,amount:Number(amount),reference,reason})});const j=await r.json() as any;if(!r.ok||!j.success)throw new Error(j.error||"Transfer request failed");setNotice(j.message||("Request "+j.request_number+" submitted"));setFrom("");setTo("");setAmount("");setReference("");setReason("");await load();}catch(e){setError(e instanceof Error?e.message:"Could not submit transfer");}finally{setSaving(false);}}
 const money=(v:number)=>displayBdt(v||0, {minimumFractionDigits:2,maximumFractionDigits:2});
 const field:React.CSSProperties={width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff",marginTop:5};
 return <main style={{maxWidth:1100,margin:"0 auto",color:"#1e293b"}}>
  <header style={{marginBottom:18}}><div style={{fontSize:12,color:"#64748b"}}>{t("Finance / Controls")}</div><h1 style={{fontSize:25,margin:"5px 0"}}>{t("Payment Account Transfers")}</h1><p style={{fontSize:12,color:"#64748b",margin:0}}>{t("Submit inter-account transfer requests. Every request requires a different authorized approver.")}</p></header>
  {notice&&<p role="status" style={{background:"#ecfdf5",color:"#047857",padding:11,borderRadius:8}}>{notice}</p>}{error&&<p role="alert" style={{background:"#fef2f2",color:"#b91c1c",padding:11,borderRadius:8}}>{error}</p>}
  {canRequest&&<section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:16}}>
   <h2 style={{fontSize:17,margin:"0 0 12px"}}>{t("New transfer request")}</h2><p style={{fontSize:12,color:"#64748b"}}>Only registered active Finance Accounts are accepted. Add/manage accounts from Finance Ledger & Archive Controls first.</p><datalist id="finance-account-options">{accounts.map(a=><option key={a.id} value={a.account_name}/>)}</datalist>
   <form onSubmit={submit} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
    <label style={{fontSize:12,fontWeight:700}}>{t("From account")}<input required maxLength={100} value={from} onChange={e=>setFrom(e.target.value)} placeholder="Choose registered account" list="finance-account-options" style={field}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("To account")}<input required maxLength={100} value={to} onChange={e=>setTo(e.target.value)} placeholder="Choose registered account" list="finance-account-options" style={field}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Amount (BDT)")}<input required type="number" min="0.01" max="100000000" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} style={field}/></label>
    <label style={{fontSize:12,fontWeight:700}}>{t("Reference (optional)")}<input maxLength={100} value={reference} onChange={e=>setReference(e.target.value)} style={field}/></label>
    <label style={{fontSize:12,fontWeight:700,gridColumn:"1/-1"}}>Reason<textarea required maxLength={500} rows={2} value={reason} onChange={e=>setReason(e.target.value)} style={field}/></label>
    <button disabled={saving} style={{padding:11,border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:700,cursor:"pointer",justifySelf:"start"}}>{saving?t("Submitting…"):t("Submit for approval")}</button>
   </form>
  </section>}
  <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18}}>
   <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><h2 style={{fontSize:17,margin:0}}>{t("Transfer request history")}</h2><button onClick={()=>void load()} disabled={loading} style={{padding:"8px 12px",border:0,borderRadius:7,background:"#334155",color:"#fff"}}>{t("Refresh")}</button></div>
   {loading?<p>{t("Loading…")}</p>:rows.length===0?<p style={{color:"#64748b"}}>{t("No transfer requests yet.")}</p>:<div style={{overflowX:"auto",marginTop:12}}><StudioTable tableId="t1" style={{width:"100%",borderCollapse:"collapse",fontSize:12,minWidth:700}}><thead><tr>{["Request","From → To","Reason","Date","Amount","Status"].map(x=><th key={x} style={{textAlign:"left",padding:10,background:"#f8fafc",borderBottom:"1px solid #e2e8f0"}}>{x}</th>)}</tr></thead><tbody>{rows.map(t=><tr key={t.id}><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.request_number}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.from_account} → {t.to_account}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{t.reason}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{String(t.created_at||"").slice(0,16)}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9"}}>{money(t.amount)}</td><td style={{padding:10,borderBottom:"1px solid #f1f5f9",fontWeight:700,textTransform:"capitalize"}}>{t.status}</td></tr>)}</tbody></StudioTable></div>}
  </section>
 </main>;
}
