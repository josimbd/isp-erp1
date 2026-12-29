// Display-only training examples. Not part of any form, catalog import or server action.
import {useUiLanguage} from "../lib/use-ui-language";

const samples=[
  {en:"Example ONU",bn:"নমুনা ONU",serial:"DEMO-ONU-001",mac:"02:00:00:00:00:01"},
  {en:"Example Wi-Fi router",bn:"নমুনা Wi-Fi রাউটার",serial:"DEMO-RTR-002",mac:"02:00:00:00:00:02"},
  {en:"Example optical module",bn:"নমুনা অপটিক্যাল মডিউল",serial:"DEMO-SFP-003",mac:null},
] as const;

export function InventorySerialDemo(){
  const {language}=useUiLanguage();
  const text=(en:string,bn:string)=>language==="bn"?bn:en;
  return <details className="rounded-xl border p-4 print:hidden" data-inventory-demo="display-only">
    <summary className="cursor-pointer font-semibold">{text("Demo: how to enter a product and serial","ডেমো: পণ্য ও সিরিয়াল কীভাবে লিখবেন")}</summary>
    <p className="mt-2">{text("These are examples only. They never add an item, stock or an accounting entry.","এগুলো শুধু উদাহরণ। পণ্য, স্টক বা হিসাবের কোনো এন্ট্রি তৈরি করে না।")}</p>
    <ol className="my-3 list-decimal space-y-1 ps-5">
      <li>{text("Create or import the real product under its category with zero opening stock for tracked items.","সঠিক ক্যাটাগরিতে আসল পণ্য তৈরি বা ইমপোর্ট করুন। সিরিয়াল-ট্র্যাক করা পণ্যে প্রারম্ভিক স্টক শূন্য রাখুন।")}</li>
      <li>{text("Open the stock purchase, choose the branch and product, then use the serial and MAC on the actual device label.","স্টক ক্রয় খুলে শাখা ও পণ্য বেছে নিন। আসল ডিভাইসের লেবেল দেখে সিরিয়াল ও MAC লিখুন।")}</li>
      <li>{text("Save the real purchase, then check the Serial / MAC registry.","আসল ক্রয়টি সেভ করে Serial / MAC রেজিস্ট্রিতে মিলিয়ে নিন।")}</li>
    </ol>
    <ul className="grid list-none gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
      {samples.map(row=><li key={row.serial} className="min-w-0 rounded-lg border p-3">
        <strong>{text(row.en,row.bn)}</strong>
        <div>{text("Serial","সিরিয়াল")} <code dir="ltr">{row.serial}</code></div>
        <div>MAC {row.mac?<code dir="ltr">{row.mac}</code>:text("Not applicable","প্রযোজ্য নয়")}</div>
      </li>)}
    </ul>
  </details>;
}
