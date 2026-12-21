import {useEffect,useRef,useState} from "react";
type Choice={id:number;label:string;period:string;due:number};
export function InvoiceMonthTags({choices,selected,onChange,bn}:{choices:Choice[];selected:number[];onChange:(ids:number[])=>void;bn:boolean}){
 const [open,setOpen]=useState(false),ref=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!open)return;const close=(e:PointerEvent)=>{if(e.target instanceof Node&&!ref.current?.contains(e.target))setOpen(false);};document.addEventListener("pointerdown",close,true);return()=>document.removeEventListener("pointerdown",close,true);},[open]);
 const picked=choices.filter(x=>selected.includes(x.id));
 return <div ref={ref} className="invoice-month-tags" onKeyDown={e=>{if(e.key==="Escape"&&open){e.preventDefault();e.stopPropagation();setOpen(false);ref.current?.querySelector<HTMLButtonElement>("button[data-month-open]")?.focus();}}}>
  <strong>{bn?"মাস নির্বাচন":"Select Month(s)"}</strong>
  <div className="invoice-month-tag-box">
   <div className="invoice-month-chip-list">{picked.map(x=><button type="button" className="invoice-month-chip" key={x.id} onClick={()=>onChange(selected.filter(id=>id!==x.id))} aria-label={"Remove "+x.label}>× {x.label}</button>)}
   {!picked.length&&<span>{bn?"মাস বাছুন":"Select months"}</span>}</div>
   <button type="button" data-month-open="" className="invoice-month-open" aria-label={bn?"মাসের তালিকা":"Select months"} aria-expanded={open} onClick={()=>setOpen(x=>!x)}>⌄</button>
  </div>
  {open&&<div className="invoice-month-popover" role="group" aria-label={bn?"পরিশোধযোগ্য মাস":"Payable invoice months"}>
   {choices.map(x=>{const checked=selected.includes(x.id),samePeriod=picked.some(p=>p.period===x.period&&p.id!==x.id);return <button className="invoice-month-option" type="button" key={x.id} aria-pressed={checked} disabled={!checked&&(selected.length>=12||samePeriod||x.due===0&&selected.length>0||picked.some(p=>p.due===0))} onClick={()=>onChange(checked?selected.filter(id=>id!==x.id):[...selected,x.id])}><span className="invoice-month-check" aria-hidden="true">{checked?"✓":""}</span><span>{x.label}</span><b>৳{x.due.toFixed(2)}</b></button>})}
   <button className="invoice-month-done" type="button" onClick={()=>{setOpen(false);ref.current?.querySelector<HTMLButtonElement>("button[data-month-open]")?.focus();}}>{bn?"সম্পন্ন":"Done"}</button>
  </div>}
 </div>;
}
