import {useLayoutEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {useUiLanguage} from "../lib/use-ui-language";
import "../styles/print-sheet.css";
import "./inventory-stock.css";

type Line={item_name:string;serial:string|null;mac:string|null;quantity_milli:number;unit_price_minor:number;line_minor:number};
export type Receipt={title:string;number:string;business?:string|null;logo?:string|null;header?:string|null;footer?:string|null;branch?:string|null;issuedAt:string;party:string;mobile?:string|null;lines:Line[];totalMinor:number;paidMinor:number|null};
const money=(n:number)=>(n/100).toFixed(2);
const papers={thermal:{label:"Thermal print (80mm)",margin:"3mm"},a4:{label:"A4 print",margin:"12mm"}} as const;

/** Print buttons and the sheet they print. Unknown payments stay unstated. */
export function SaleReceipt({receipt:r}:{receipt:Receipt}){
 const {t}=useUiLanguage(),[paper,setPaper]=useState<keyof typeof papers|null>(null);
 const sheet=useRef<HTMLElement>(null),[length,setLength]=useState(0);
 useLayoutEffect(()=>{
  if(!paper)return;
  // A roll has no fixed page height, so the page follows the measured receipt.
  const height=Math.ceil((sheet.current?.offsetHeight??0)*25.4/96)+12;
  if(length!==height){setLength(height);return;}
  const done=()=>setPaper(null);
  addEventListener("afterprint",done,{once:true});
  const frame=requestAnimationFrame(()=>window.print());
  return ()=>{cancelAnimationFrame(frame);removeEventListener("afterprint",done);};
 },[paper,length]);
 return <div className="receipt-actions print:hidden" role="group" aria-label={t("Print receipt")}>
  {(Object.keys(papers) as (keyof typeof papers)[]).map(key=><button key={key} type="button" className="btn-3d" data-variant={key==="thermal"?"plum":undefined} onClick={()=>setPaper(key)}>{t(papers[key].label)}</button>)}
  {paper?createPortal(<article ref={sheet} className="print-sheet receipt-sheet" data-paper={paper} aria-hidden="true">
   <style>{`@page{size:${paper==="a4"?"A4":`80mm ${Math.max(length,60)}mm`};margin:${papers[paper].margin}}`}</style>
   {r.logo?<img src={r.logo} alt=""/>:null}
   {r.business?<h1>{r.business}</h1>:null}{r.header?<p className="receipt-text">{r.header}</p>:null}
   <h2>{t(r.title)} #{r.number}</h2>
   <dl><dt>{t("Date")}</dt><dd>{r.issuedAt}</dd>{r.branch?<><dt>{t("Branch")}</dt><dd>{r.branch}</dd></>:null}<dt>{t("Name")}</dt><dd>{r.party}</dd>{r.mobile?<><dt>{t("Mobile")}</dt><dd>{r.mobile}</dd></>:null}</dl>
   <table><thead><tr><th>{t("Item")}</th><th>{t("Qty")}</th><th>{t("Price")}</th><th>{t("Amount")}</th></tr></thead>
    <tbody>{r.lines.map((l,i)=><tr key={i}><td>{l.item_name}{l.serial?<small>SN {l.serial}</small>:null}{l.mac?<small>MAC {l.mac}</small>:null}</td><td>{l.quantity_milli/1000}</td><td>{money(l.unit_price_minor)}</td><td>{money(l.line_minor)}</td></tr>)}</tbody>
    <tfoot><tr><th colSpan={3}>{t("Total")} (BDT)</th><td>{money(r.totalMinor)}</td></tr>{r.paidMinor===null?null:<><tr><th colSpan={3}>{t("Paid")}</th><td>{money(r.paidMinor)}</td></tr><tr><th colSpan={3}>{t("Due")}</th><td>{money(r.totalMinor-r.paidMinor)}</td></tr></>}</tfoot></table>
   {r.footer?<p className="receipt-text">{r.footer}</p>:null}
  </article>,document.body):null}
 </div>;
}
