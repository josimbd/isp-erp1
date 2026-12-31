import {Link,isRouteErrorResponse,useLocation,useNavigate,useNavigation,useRouteError} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";

export function OptionalModuleBoundary(){
 const error=useRouteError(),location=useLocation(),navigate=useNavigate(),navigation=useNavigation(),{language}=useUiLanguage();
 const bn=language==="bn",l=(en:string,bd:string)=>bn?bd:en;
 const status=isRouteErrorResponse(error)?error.status:500;
 const title=status===401?l("Sign in required","লগইন করতে হবে"):
  status===403?l("Access denied","প্রবেশের অনুমতি নেই"):
  status===404?l("Page not found","পাতাটি পাওয়া যায়নি"):
  status===429?l("Please try again shortly","একটু পর আবার চেষ্টা করুন"):
  l("This module is temporarily unavailable","এই মডিউলটি সাময়িকভাবে অনুপলব্ধ");
 return <section role="alert" style={{margin:"16px 0",padding:20,minWidth:0,border:"1px solid var(--jos-line)",borderRadius:14,background:"var(--jos-paper)",color:"var(--jos-ink)"}}>
  <h2 style={{marginTop:0}}>{title}</h2>
  <p>{status>=500?l("Other available ERP modules remain usable. If you were saving a change, verify its result before repeating it.","ERP-এর অন্যান্য চালু মডিউল ব্যবহার করতে পারবেন। কোনো পরিবর্তন সংরক্ষণ করতে গিয়ে সমস্যা হলে আবার করার আগে ফল যাচাই করুন।"):l("Check your access or return to the dashboard.","অনুমতি যাচাই করুন অথবা ড্যাশবোর্ডে ফিরে যান।")}</p>
  <div style={{display:"flex",flexWrap:"wrap",gap:10,alignItems:"center"}}>
   {status===401?<Link className="j-account-button" to="/login">{l("Sign in","লগইন")}</Link>:null}
   {status>=500||status===429?<button type="button" className="j-account-button" disabled={navigation.state!=="idle"} onClick={()=>void navigate({pathname:location.pathname,search:location.search,hash:location.hash},{replace:true})}>{l("Reload data","আবার তথ্য দেখুন")}</button>:null}
   <Link className="j-account-button" to="/">{l("Return to Dashboard","ড্যাশবোর্ডে ফিরে যান")}</Link>
  </div>
 </section>;
}
