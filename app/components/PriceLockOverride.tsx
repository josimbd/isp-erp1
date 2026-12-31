import {useUiLanguage} from "../lib/use-ui-language";
/** Shown only after the server refuses a price and the ISP Super Admin may override it. */
export function PriceLockOverride(){
 const {language}=useUiLanguage();
 return <label style={{display:"flex",gap:8,alignItems:"center",marginTop:8,fontWeight:700}}>
  <input type="checkbox" name="price_override" value="1"/>
  {language==="bn"?"কেনা রেটের কমে সেভ করুন (ISP Super Admin)":"Save below the buy rate (ISP Super Admin)"}
 </label>;
}
