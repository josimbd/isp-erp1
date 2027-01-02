/** Short provider rules in plain Bengali, shown on each gateway page so staff
 * do not press a test or reset button by mistake. Taken from the providers'
 * own guides (bKash Tokenized Checkout V2 mail, Nagad v3.3, PayBill v1.4). */
const RULES={
 bkash:{title:"bKash-এর নিয়ম (ভুল করে চাপবেন না)",items:[
  "Grant Token ঘণ্টায় সর্বোচ্চ ২ বার। বেশি চাইলে bKash ১ ঘণ্টা আটকে দেয়। তাই Test Connection বারবার চাপবেন না।",
  "টোকেন জমা থাকলে Test Connection নতুন টোকেন চায় না। জমা না থাকলে একবার চায়।",
  "প্রতিটি কল ৩০ সেকেন্ড পর্যন্ত অপেক্ষা করে।",
  "Execute ৩০ সেকেন্ডে উত্তর না দিলে আবার Execute নয়, Query চালান। ERP নিজেও তা করে।",
  "Refund ৩০ সেকেন্ডে উত্তর না দিলে আবার Refund নয়, Refund Status চালান।",
  "Token রিসেট শুধু তখন করুন, যখন bKash টোকেন বাতিল করছে (যেমন কোড 9999)। রিসেটের পরে একবার Test Connection চাপুন।",
  "Sandbox আর Live আলাদা। Live-এ আসল টাকা কাটে।"]},
 nagad:{title:"Nagad-এর নিয়ম",items:[
  "Nagad-এ কোনো টোকেন জমা থাকে না। প্রতিটি অনুরোধ RSA সই দিয়ে যাচাই হয়, তাই রিসেটের কিছু নেই।",
  "একই Order ID একই দিনে দুবার চলে না (কোড 16_0006_083)। ERP প্রতিবার নতুন Order ID দেয়।",
  "সার্ভারের সময় ঠিক না থাকলে Nagad বাতিল করে (কোড 16_0006_076)।",
  "Callback এলেও শুধু Verify API-এর Success দেখে টাকা জমা হয়। পেজে Success দেখলেই আবার পেমেন্ট করাবেন না।",
  "Sandbox আর Live আলাদা। Live-এ আসল টাকা কাটে।"]},
 paybill:{title:"bKash PayBill-এর নিয়ম",items:[
  "PayBill-এ bKash নিজে ERP-কে ডাকে (queryBill, payBill, searchTransaction)। এখানে কোনো টোকেন নেই, রিসেটের কিছু নেই।",
  "UserName, Password আর keyValue bKash-এর কাছে যা দেওয়া আছে, ঠিক তাই থাকতে হবে। বদলালে সব পেমেন্ট 403 হবে।",
  "টাকার পরিমাণ বিলের সাথে না মিললে 439, বিল আগেই দেওয়া থাকলে 436, গ্রাহক না পেলে 404 যায়।",
  "একই TrxId দুবার এলে ERP একবারই জমা করে।",
  "bKash-এর IP ঠিকানার তালিকা শুধু bKash-এর দেওয়া তথ্য থেকে বসান। ভুল ঠিকানা দিলে সব পেমেন্ট আটকাবে, আর অজানা ঠিকানা দিলে অন্য কেউ পেমেন্ট দেখাতে পারবে।"]}
} as const;
export type GatewayRulesKey=keyof typeof RULES;
export function PaymentGatewayRules({gateway}:{gateway:GatewayRulesKey}){
 const r=RULES[gateway];
 return <section className="rounded border p-3 space-y-1" aria-label={r.title} style={{borderColor:"var(--jos-logo-cyan,#0088CC)",background:"var(--erp-canvas,#F4F7FB)"}}>
  <h3 className="font-semibold" style={{color:"var(--jos-logo-plum,#5B1B6B)"}}>{r.title}</h3>
  <ul className="list-disc pl-5 text-sm space-y-1">{r.items.map(x=><li key={x}>{x}</li>)}</ul>
 </section>;
}
