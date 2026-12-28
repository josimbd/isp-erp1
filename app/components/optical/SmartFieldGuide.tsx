import {useUiLanguage} from "../../lib/use-ui-language";

export function SmartFieldGuide(){
 const {language}=useUiLanguage();
 const bn=language==="bn";
 const p=(en:string,b:string)=>bn?b:en;
 return <aside className="optical-card optical-guide" aria-label={p("Smart Field Guide","স্মার্ট ফিল্ড গাইড")}>
  <h2>{p("Smart Field Guide","স্মার্ট ফিল্ড গাইড")}</h2>
  <details open><summary>{p("1. Check the PON and identity","১. PON ও পরিচয় যাচাই")}</summary><p>{p("Select the real OLT and PON. Match the verified ONU serial or MAC before mapping; never assume a match from a similar name.","প্রকৃত OLT ও PON নির্বাচন করুন। ম্যাপ করার আগে যাচাইকৃত ONU সিরিয়াল বা MAC মিলিয়ে নিন। শুধু একই নাম দেখে মিল ধরে নেবেন না।")}</p></details>
  <details><summary>{p("2. Trace the splitter chain","২. স্প্লিটার পথ যাচাই")}</summary><p>{p("Trace the upstream splitter and numbered output. Choose a free output; record the actual core color used in the field.","আগের স্প্লিটার এবং আউটপুট নম্বর যাচাই করুন। খালি আউটপুট নির্বাচন করে মাঠের প্রকৃত কোরের রং সংরক্ষণ করুন।")}</p></details>
  <details><summary>{p("3. Loss profiles and measurement","৩. লস প্রোফাইল ও পরিমাপ")}</summary><p>{p("Use a confirmed manufacturer profile or measured insertion loss. Missing loss and Rx/Tx values are unknown—not zero or a healthy connection.","প্রস্তুতকারকের যাচাইকৃত প্রোফাইল বা মাপা লস ব্যবহার করুন। লস বা Rx/Tx না থাকলে তা অজানা, শূন্য বা সুস্থ সংযোগ নয়।")}</p></details>
  <details><summary>{p("4. Record TJ and field position","৪. TJ ও অবস্থান সংরক্ষণ")}</summary><p>{p("Record the box code, pole, coordinates and physical condition. GPS is requested only when you choose Capture GPS.","বক্স কোড, খুঁটি, অবস্থান ও বাস্তব অবস্থা লিখুন। GPS শুধু ক্যাপচার বাটন চাপলে চাওয়া হবে।")}</p></details>
  <details><summary>{p("5. Faults and alerts","৫. ত্রুটি ও সতর্কতা")}</summary><p>{p("Confirm the affected branch before marking a fault. Alert drafts are local previews; no SMS or call is sent from this guide.","ত্রুটি চিহ্নিত করার আগে আক্রান্ত শাখা যাচাই করুন। সতর্কতার খসড়া স্থানীয় প্রিভিউ; এখান থেকে SMS বা কল পাঠানো হয় না।")}</p></details>
 </aside>;
}

// The guidance contains no device defaults. Suggestions are the actual
// authorized options in the field, not manufactured hardware values.
export function OpticalFieldHint({label}:{label:string}){
 return <small className="optical-field-hint">{label} — এখানে কী দেবেন: যাচাইকৃত তথ্য লিখুন বা তালিকা থেকে নির্বাচন করুন। / What to enter: use verified field information or an available configured option.</small>;
}
