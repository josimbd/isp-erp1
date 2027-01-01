import {useState,type RefObject} from "react";
import type {GraceAllowance} from "../lib/customer-grace";

type Props={date:string;today:string;allowance?:GraceAllowance;bn:boolean;
  onDate?:(date:string)=>void;onDuration?:(unit:"days"|"hours"|null,quantity:number)=>void;
  focusRef?:RefObject<HTMLInputElement|null>;name?:string};

export function GracePeriodInput({date,today,allowance,bn,onDate,onDuration,focusRef,name="date"}:Props){
  const [unit,setUnit]=useState<"date"|"days"|"hours"|"clear">("date");
  const [quantity,setQuantity]=useState("");
  const max=allowance?.maxDays;
  const limit=max==null?undefined:unit==="hours"?max*24:max;
  const exhausted=max===0||(allowance?.maxCount!=null&&allowance.used>=allowance.maxCount);
  const timed=date.includes("T")&&Number.isFinite(Date.parse(date));
  const promise=(days:number)=>{setUnit("days");setQuantity(String(days));onDuration?.("days",days);};
  return <div className="cbs-grace-period">
    <div className="cbs-promise" role="group" aria-label={bn?"পেমেন্টের প্রতিশ্রুতি":"Promise to pay"}>
      <span>{bn?"পেমেন্টের প্রতিশ্রুতি":"Promise to pay"}</span>
      {[1,3,7].map(days=><button key={days} type="button" className="cbs-promise-chip" data-menu-key={"grace-promise-"+days}
        disabled={exhausted||(max!=null&&days>max)} aria-pressed={unit==="days"&&quantity===String(days)} onClick={()=>promise(days)}>
        {bn?`+${days.toLocaleString("bn-BD")} দিন`:`+${days} ${days===1?"day":"days"}`}</button>)}
    </div>
    <label>{bn?"গ্রেস নির্ধারণ":"Grace period"}
      <select name="graceUnit" value={unit} onChange={e=>{
        const next=e.target.value as typeof unit;setUnit(next);setQuantity("");
        onDuration?.(next==="days"||next==="hours"?next:null,0);
        if(next==="clear")onDate?.("");
      }}>
        <option value="date">{bn?"ক্যালেন্ডারের তারিখ":"Calendar date"}</option>
        <option disabled={exhausted} value="days">{bn?"দিন":"Days"}</option><option disabled={exhausted} value="hours">{bn?"ঘণ্টা":"Hours"}</option>
        {date&&<option value="clear">{bn?"গ্রেস সরান":"Clear grace"}</option>}
      </select>
    </label>
    {unit==="clear"?<small>{bn?"সংরক্ষণ করলে প্রতিষ্ঠানের সাধারণ নিয়ম প্রযোজ্য হবে।":"Saving restores the company defaults."}</small>:unit==="date"?<label>{bn?"গ্রেস শেষের তারিখ":"Grace until"}
      <input ref={focusRef} type="date" name={name} min={today} max={allowance?.maxDate??undefined}
        readOnly={exhausted} defaultValue={timed?"":date} onChange={e=>onDate?.(timed&&!e.target.value?date:e.target.value)} data-billing-setting="grace"/>
      <small>{bn?"নির্বাচিত দিনের শেষ পর্যন্ত (ঢাকা)।":"Through the end of the selected day in Dhaka."}</small>
    </label>:<label>{unit==="days"?(bn?"দিন সংখ্যা":"Number of days"):(bn?"ঘণ্টা সংখ্যা":"Number of hours")}
      <input ref={focusRef} type="number" name="quantity" value={quantity} min="1" max={limit} step="1" required
        disabled={exhausted} onChange={e=>{setQuantity(e.target.value);onDuration?.(unit,Number(e.target.value));}}/>
    </label>}
    {timed&&<small>{bn?"গ্রেসের শেষ সময়":"Grace deadline"} · {new Intl.DateTimeFormat(bn?"bn-BD":"en-GB",
      {timeZone:"Asia/Dhaka",dateStyle:"medium",timeStyle:"medium"}).format(new Date(date))} (Dhaka)</small>}
    {exhausted&&<small>{bn?"গ্রেসের সীমা পূর্ণ।":"Grace limit reached."}</small>}
    {allowance&&<small>{bn?"এই বিলিং চক্রে ব্যবহৃত":"Used this billing cycle"} {allowance.used} / {allowance.maxCount??"∞"}</small>}
  </div>;
}
