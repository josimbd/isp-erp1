import {useEffect,useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import {downloadCsv} from "../lib/csv-download";
import type {LedgerRow} from "../routes/api.jos-inventory-ledger";
import "./inventory-stock.css";

const types={purchase:"Purchase",sale:"Sale",assignment:"Issued",return:"Returned",transfer_in:"Transfer in",transfer_out:"Transfer out",adjustment:"Adjustment",reversal:"Reversal",wastage:"Wastage"} as const;
type Filters={type:string;q:string;from:string;to:string};
const blank:Filters={type:"",q:"",from:"",to:""};
const when=(value:string)=>new Date(value.replace(" ","T")+"Z").toLocaleString("en-GB",{timeZone:"Asia/Dhaka",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});

export function InventoryLedger({branch,refresh}:{branch:string;refresh?:string}){
 const {t}=useUiLanguage();
 const [filters,setFilters]=useState(blank),[page,setPage]=useState(1);
 const [view,setView]=useState<{rows:LedgerRow[];total:number}|null>(null),[error,setError]=useState("");
 const query=(extra:Record<string,string>)=>"/api/jos-inventory/ledger?"+new URLSearchParams(Object.entries({...filters,branch_id:branch,...extra}).filter(([,v])=>v));
 useEffect(()=>{
  const control=new AbortController(),timer=setTimeout(()=>{
   fetch(query({page:String(page)}),{credentials:"same-origin",signal:control.signal}).then(async r=>{
    const body=await r.json() as {success?:boolean;error?:string;rows?:LedgerRow[];total?:number};
    if(!r.ok||!body.success)throw Error(body.error||"Stock ledger is not available yet");
    setView({rows:body.rows??[],total:body.total??0});setError("");
   }).catch(e=>{if(!control.signal.aborted){setView(null);setError(e instanceof Error?e.message:"Stock ledger is not available yet");}});
  },250);
  return ()=>{clearTimeout(timer);control.abort();};
 },[filters,page,branch,refresh]);
 const change=(key:keyof Filters,value:string)=>{setFilters(old=>({...old,[key]:value}));setPage(1);};
 async function exportCsv(){
  const r=await fetch(query({export:"1"}),{credentials:"same-origin"}).catch(()=>null),body=await r?.json().catch(()=>null) as {rows?:LedgerRow[]}|null;
  if(!r?.ok||!body?.rows){setError("Could not export the ledger. Please try again.");return;}
  downloadCsv("stock-ledger.csv",[[t("Date"),t("Product"),t("Branch / POP"),t("Movement"),t("Quantity"),t("Balance"),t("Unit"),t("Serial"),t("Received by / from"),t("Reference"),t("Recorded by")],
   ...body.rows.map(row=>[when(row.created_at),row.item,row.branch,t(types[row.type as keyof typeof types]??row.type),row.quantity,row.balance??"",row.unit,row.serial??"",row.party??"",row.reference,row.actor??""])]);
 }
 const pages=Math.max(1,Math.ceil((view?.total??0)/50));
 return <section className="inv-card" data-section-key="inventory-stock-ledger" id="stock-ledger">
  <header><h2>{t("Stock ledger")}</h2><p>{t("Every purchase, sale, issue, return and transfer with the balance after it.")}</p></header>
  <div className="inv-grid">
   <label>{t("Search")}<input type="search" maxLength={80} value={filters.q} placeholder={t("Product, serial or name")} onChange={e=>change("q",e.target.value)}/></label>
   <label>{t("Movement")}<select value={filters.type} onChange={e=>change("type",e.target.value)}><option value="">{t("All")}</option>{Object.entries(types).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}</select></label>
   <label>{t("From")}<input type="date" value={filters.from} max={filters.to||undefined} onChange={e=>change("from",e.target.value)}/></label>
   <label>{t("To")}<input type="date" value={filters.to} min={filters.from||undefined} onChange={e=>change("to",e.target.value)}/></label>
   <button type="button" className="btn-3d" disabled={!view?.rows.length} onClick={()=>void exportCsv()}>{t("Export CSV")}</button>
  </div>
  {error?<p role="alert">{t(error)}</p>:!view?<p role="status">{t("Loading stock ledger…")}</p>:!view.rows.length?<p>{t("No stock movement matches these filters.")}</p>:
  <div className="inv-scroll"><table><thead><tr>{["Date","Product","Movement","Quantity","Balance","Serial","Received by / from","Recorded by"].map(h=><th key={h}>{t(h)}</th>)}</tr></thead>
   <tbody>{view.rows.map(row=><tr key={row.id}><td data-label={t("Date")}>{when(row.created_at)}</td><td data-label={t("Product")}><strong>{row.item}</strong><small>{row.branch}</small></td>
    <td data-label={t("Movement")}><span className="inv-move" data-in={row.quantity>0}>{t(types[row.type as keyof typeof types]??row.type)}</span></td>
    <td data-label={t("Quantity")}>{row.quantity>0?"+":""}{row.quantity} {row.unit}</td><td data-label={t("Balance")}>{row.balance??"—"}</td><td data-label={t("Serial")}>{row.serial??"—"}</td>
    <td data-label={t("Received by / from")}>{row.party??"—"}</td><td data-label={t("Recorded by")}>{row.actor??"—"}</td></tr>)}</tbody></table></div>}
  {view&&pages>1?<nav aria-label={t("Stock ledger")}><button type="button" className="btn-3d" data-variant="plain" disabled={page<2} onClick={()=>setPage(page-1)}>{t("Previous")}</button><span>{page} / {pages}</span><button type="button" className="btn-3d" data-variant="plain" disabled={page>=pages} onClick={()=>setPage(page+1)}>{t("Next")}</button></nav>:null}
 </section>;
}
