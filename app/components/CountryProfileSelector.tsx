import {useMemo} from "react";
import {countryCodes,countryName,countryReference} from "../lib/country-profile-draft";

export function CountryProfileSelector({value,onChange,language="en",hint=false,name}:{value:string;onChange:(country:string)=>void;language?:string;hint?:boolean;name?:string}){
 const bn=language==="bn",t=(en:string,bangla:string)=>bn?bangla:en;
 const options=useMemo(()=>countryCodes.map(code=>({code,label:countryName(code,language)})).sort((a,b)=>a.label.localeCompare(b.label,language)),[language]);
 const ref=countryReference(value);
 const unknown=value&&!countryCodes.includes(value);
 return <>
  <label style={{display:"grid",gap:5,minWidth:0}}>{t("Country / territory","দেশ / অঞ্চল")}
   <select aria-label={t("Country / territory","দেশ / অঞ্চল")} name={name} value={value} onChange={e=>onChange(e.currentTarget.value)} required style={{minWidth:0,maxWidth:"100%",minHeight:40}}>
    <option value="">{t("Choose country","দেশ নির্বাচন করুন")}</option>
    {unknown&&<option value={value}>{value} ({t("Saved code","সংরক্ষিত কোড")})</option>}
    {options.map(({code,label})=><option key={code} value={code}>{label} ({code})</option>)}
   </select>
  </label>
  {hint&&<small>{t("Suggested from connection country. Verify or change it. No device location requested.","সংযোগের দেশ থেকে প্রস্তাব করা হয়েছে। যাচাই বা পরিবর্তন করুন। ডিভাইস লোকেশন চাওয়া হয়নি।")}</small>}
  {ref&&<small>{t("Review editable metadata. Multiple or unavailable choices require manual selection; country is not proof of address.","সম্পাদনযোগ্য তথ্য যাচাই করুন। একাধিক বা অনুপলব্ধ মান নিজে নির্বাচন করুন; দেশ ঠিকানার প্রমাণ নয়।")}</small>}
 </>;
}

export function CountryMetadataLists({country,idPrefix}:{country:string;idPrefix:string}){
 const ref=countryReference(country);
 return <>{[["phone_dial_code",ref?.dialCodes],["currency_code",ref?.currencies],["timezone",ref?.timezones]].map(([key,values])=>
  <datalist id={idPrefix+key} key={String(key)}>{Array.isArray(values)&&values.map(v=><option key={v} value={v}/>)}</datalist>)}</>;
}
export function countryMetadataListId(key:string,idPrefix:string){
 return ["phone_dial_code","currency_code","timezone"].includes(key)?idPrefix+key:undefined;
}
