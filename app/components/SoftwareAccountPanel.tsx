import {useEffect} from "react";
import {Form,useNavigation} from "react-router";
import type {SoftwareAccount} from "../lib/isp-packages/account";
import {useUiLanguage} from "../lib/use-ui-language";

const taka=(amount:number)=>"৳"+(amount/100).toFixed(2);
export function SoftwareAccountPanel({account,checkout,failed,returnedUnpaid}:{account:SoftwareAccount;checkout:string|null;failed:boolean;returnedUnpaid:boolean}){
 const {language}=useUiLanguage(),busy=useNavigation().state!=="idle";
 const say=(en:string,bn:string)=>language==="bn"?bn:en;
 const date=(ms:number)=>new Intl.DateTimeFormat(language==="bn"?"bn-BD":"en-GB",{dateStyle:"medium",timeZone:"Asia/Dhaka"}).format(ms);
 // The gateway's page is another site, so the browser is sent there directly.
 useEffect(()=>{if(checkout)window.location.assign(checkout);},[checkout]);
 return <section className="subscription-settings">
  <h1>{say("Software bill","সফটওয়্যার বিল")}</h1>
  <p>{account.name}{account.packageName?" · "+account.packageName:""}</p>
  {returnedUnpaid&&<p role="alert">{say("The payment did not finish. If money left your account do not pay again; check again in a few minutes.","পেমেন্ট সম্পন্ন হয়নি। টাকা কেটে থাকলে আবার দেবেন না, কয়েক মিনিট পরে দেখুন।")}</p>}
  <dl className="software-account">
   <div><dt>{say("Total due","মোট বকেয়া")}</dt><dd>{taka(account.due)}</dd></div>
   <div><dt>{say("Monthly charge","মাসিক চার্জ")}</dt><dd>{account.monthly===null?"—":taka(account.monthly)}</dd></div>
   <div><dt>{say("Valid until","মেয়াদ")}</dt><dd>{account.term==="lifetime"?say("Lifetime","আজীবন"):account.expiresAt?date(account.expiresAt):"—"}</dd></div>
  </dl>
  {account.terms.length>0&&(account.gateways.length?<Form method="post">
   <input type="hidden" name="intent" value="pay"/>
   <label>{say("Pay for","কত মাসের")}<select name="months">{account.terms.map(x=><option key={x.months} value={x.months}>{x.months} {say("month(s)","মাস")} — {taka(x.amount)}</option>)}</select></label>
   {account.gateways.map(g=><button key={g.key} type="submit" name="gateway" value={g.key} disabled={busy||!!checkout}>{say("Pay with "+g.name,g.name+" দিয়ে পরিশোধ করুন")}</button>)}
   {failed&&<small role="alert">{say("The payment could not start. Please try again shortly.","পেমেন্ট শুরু করা যায়নি। একটু পরে আবার চেষ্টা করুন।")}</small>}
  </Form>:<p>{say("Online payment is not available just now.","এখন অনলাইনে পরিশোধ করা যাচ্ছে না।")}</p>)}
  {account.portal&&<p><a href={account.portal} target="_blank" rel="noopener noreferrer">{say("Open the billing portal","বিল পোর্টাল খুলুন")}</a></p>}
  <h2>{say("Paid invoices","পরিশোধিত ইনভয়েস")}</h2>
  {account.invoices.length?<div style={{overflowX:"auto"}}><table>
   <thead><tr><th>{say("Invoice","ইনভয়েস")}</th><th>{say("Date","তারিখ")}</th><th>{say("Months","মাস")}</th><th>{say("Amount","টাকা")}</th><th>{say("Paid by","মাধ্যম")}</th><th>TrxID</th></tr></thead>
   <tbody>{account.invoices.map(x=><tr key={x.number}><td>{x.number}</td><td>{date(x.paidAt)}</td><td>{x.months}</td><td>{taka(x.amountMinor)}</td><td>{x.gateway}</td><td>{x.trxId??"—"}</td></tr>)}</tbody>
  </table></div>:<p>{say("No invoice has been paid here yet.","এখানে এখনো কোনো ইনভয়েস পরিশোধ হয়নি।")}</p>}
 </section>;
}
