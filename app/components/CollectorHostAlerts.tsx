import {RestoreSectionDefaults} from "./RestoreSectionDefaults";
import {useUiLanguage} from "../lib/use-ui-language";
import {useCollectorAutomation} from "./CollectorAutomation";
import type {collectorAlertBoard} from "../lib/collector-offline-alerts.server";
type Board=Awaited<ReturnType<typeof collectorAlertBoard>>;
export default function CollectorHostAlerts({isp}:{isp?:string}){
 const {language}=useUiLanguage(),tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const state=useCollectorAutomation<Board>("alerts",isp),board=state.data?.available?state.data:null;
 return <section className="cw-panel" data-section-key="collector-host-alerts" data-erp-style="collector.host-alerts">
  <h3>{tr("Collector host offline alerts","কালেক্টর হোস্ট offline alert")}</h3>
  <p className="cw-note">{tr("Use existing Telegram/WhatsApp-compatible webhook relays for enrolled hosts that previously checked in. Checked every five minutes; one offline event per destination resets after recovery. A relay receipt does not confirm delivery by the messaging provider.","আগে সংযুক্ত হয়েছিল এমন নিবন্ধিত হোস্টের জন্য বিদ্যমান Telegram/WhatsApp-compatible webhook relay ব্যবহার করুন। প্রতি পাঁচ মিনিটে যাচাই হয়; হোস্ট ফিরলে offline event resolved হয়। Relay-এর রসিদ messaging provider-এর delivery নিশ্চিত করে না।")}</p>
  {state.error&&<p role="alert">{state.error}</p>}{state.notice&&<p role="status">{state.notice}</p>}
  {!state.data&&!state.error&&<p>{tr("Loading host alert policy…","Host alert policy লোড হচ্ছে…")}</p>}
  {state.data&&!state.data.available&&<p>{state.data.message}</p>}
  {board&&<form key={board.revision} className="cw-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void state.save({operation:"host-alert-settings",enabled:f.has("enabled"),threshold_seconds:Number(f.get("threshold"))*60,rule_ids:f.getAll("rule").map(Number),revision:board.revision});}}>
   <label className="cw-field"><span><input data-menu-key="collector.host-alert.enabled" type="checkbox" name="enabled" defaultChecked={board.enabled}/>{tr("Enable host offline alerts","Host offline alert চালু করুন")}</span></label>
   <label className="cw-field">{tr("Offline threshold (minutes)","Offline সীমা (মিনিট)")}<input data-menu-key="collector.host-alert.threshold" name="threshold" type="number" min={1} max={1440} defaultValue={board.threshold_seconds/60} required/></label>
   <fieldset><legend>{tr("Existing destinations (up to three)","বিদ্যমান গন্তব্য (সর্বোচ্চ তিনটি)")}</legend>{board.rules.map(rule=><label key={rule.id} className="cw-field"><span><input type="checkbox" name="rule" value={rule.id} disabled={!rule.configured} defaultChecked={board.rule_ids.includes(rule.id)}/>{rule.channel??tr("Dashboard","ড্যাশবোর্ড")} #{rule.id} · {rule.pop_name??rule.branch_name??tr("All authorized POPs","অনুমোদিত সব POP")}{!rule.configured?" · "+tr("destination not configured","গন্তব্য কনফিগার করা হয়নি"):""}</span></label>)}
    {!board.rules.length&&<p>{tr("Create an existing device alert destination below, then return to this tab to select it.","নিচে একটি device alert destination সংরক্ষণ করে এই ট্যাবে ফিরে সেটি বাছুন।")}</p>}</fieldset>
   <button className="cw-primary" data-menu-key="collector.host-alert.save" disabled={state.busy}>{tr("Save host alert policy","Host alert policy সংরক্ষণ করুন")}</button>
   <RestoreSectionDefaults busy={state.busy} description={["Turn off host alerts and clear this policy’s destination selection. Saved destinations stay intact.","হোস্ট অ্যালার্ট বন্ধ হবে। এই নীতিতে গন্তব্য নির্বাচন উঠে যাবে। সংরক্ষিত গন্তব্য থাকবে।"]}
    restore={()=>state.save({operation:"host-alert-settings",enabled:false,threshold_seconds:180,rule_ids:[],revision:board.revision})}/>
  </form>}
  {!!board?.events.length&&<div className="cw-table-scroll"><table><thead><tr>{[tr("Host event","Host event"),tr("Detected","শনাক্ত হয়েছে"),tr("Delivery","পাঠানোর অবস্থা"),tr("State","অবস্থা")].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{board.events.map(e=><tr key={String(e.id)}><td>{String(e.message)}</td><td>{String(e.detected_at)}</td><td>{e.delivery_attempt==="claimed"?tr("Outcome unknown — review","ফলাফল অনিশ্চিত — যাচাই করুন"):e.delivery_attempt==="sent"?tr("Relay accepted","Relay গ্রহণ করেছে"):String(e.delivery_attempt??e.delivery_status)}</td><td>{e.resolved_at?tr("Resolved","Resolved"):tr("Offline","Offline")}</td></tr>)}</tbody></table></div>}
 </section>;
}
