import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

// The caller owns authorization, revision checks and the section-specific save.
// Never submit the surrounding form or post its unsaved inputs on reset.
export function RestoreSectionDefaults({description,restore,busy=false}:{
 description:[string,string];restore:()=>unknown;busy?:boolean;
}){
 const bn=useUiLanguage().language==="bn";
 const [saving,setSaving]=useState(false),[failed,setFailed]=useState(false);
 const label=bn?"ডিফল্ট সেটিংস ফিরিয়ে আনুন":"Restore Default Settings";
 async function confirmReset(){
  if(saving||busy||!window.confirm(label+"?\n"+description[bn?1:0]))return;
  setSaving(true);setFailed(false);
  try{await restore();}catch{setFailed(true);}finally{setSaving(false);}
 }
 return <span>
  <button type="button" disabled={saving||busy} onClick={confirmReset}>{label}</button>
  {failed&&<span role="alert">{bn?"সংরক্ষণ নিশ্চিত হয়নি। আবার চেষ্টা করার আগে পাতা রিফ্রেশ করুন।":"Save unconfirmed. Reload before retrying."}</span>}
 </span>;
}
