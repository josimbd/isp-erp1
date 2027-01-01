export const ACCOUNT_HEADS=["Cash","bKash","Nagad","Bank","Other"] as const;
export type AccountHead=typeof ACCOUNT_HEADS[number];
export type EntryType="INCOME"|"EXPENSE";
export const ACCOUNTING_PAGES={overview:"/modules/accounting",income:"/modules/income",expense:"/modules/expense",daily:"/modules/daily-account"} as const;
export type AccountingPage=keyof typeof ACCOUNTING_PAGES;

// Suggestions only. Staff may type any category; saved categories are offered
// back from the ledger itself.
export const CATEGORY_SUGGESTIONS:Record<EntryType,{en:string;bn:string}[]>={
 INCOME:[{en:"Connection Fee",bn:"সংযোগ ফি"},{en:"Bandwidth Sale",bn:"ব্যান্ডউইথ বিক্রি"},{en:"Service Charge",bn:"সার্ভিস চার্জ"},{en:"Other Income",bn:"অন্যান্য আয়"}],
 EXPENSE:[{en:"Bandwidth Bill",bn:"ব্যান্ডউইথ বিল"},{en:"Office Rent",bn:"অফিস ভাড়া"},{en:"Staff Salary",bn:"কর্মীর বেতন"},{en:"Fiber Maintenance",bn:"ফাইবার রক্ষণাবেক্ষণ"},
  {en:"Electricity Bill",bn:"বিদ্যুৎ বিল"},{en:"Transport",bn:"যাতায়াত"},{en:"Equipment Purchase",bn:"যন্ত্রপাতি ক্রয়"},{en:"Other Expense",bn:"অন্যান্য খরচ"}]
};
export const HEAD_LABELS:Record<AccountHead,{en:string;bn:string}>={
 Cash:{en:"Cash",bn:"নগদ"},bKash:{en:"bKash",bn:"বিকাশ"},Nagad:{en:"Nagad",bn:"নগদ (মোবাইল)"},Bank:{en:"Bank",bn:"ব্যাংক"},Other:{en:"Other",bn:"অন্যান্য"}
};
export const SOURCE_LABELS:Record<string,{en:string;bn:string}>={
 manual:{en:"Manual",bn:"ম্যানুয়াল"},opening:{en:"Opening balance",bn:"প্রারম্ভিক জের"},
 isp_payment:{en:"ISP bill",bn:"ISP বিল"},pos_receipt:{en:"POS receipt",bn:"POS রসিদ"},
 payroll:{en:"Payroll",bn:"বেতন"},salary_advance:{en:"Salary advance",bn:"অগ্রিম বেতন"},vendor_payment:{en:"Vendor payment",bn:"ভেন্ডর পেমেন্ট"}
};

// Taka text to paisa. Accepts at most two decimals and rejects zero,
// negatives, exponents and grouping that could hide a typo.
export function parseTaka(value:string):number|null{
 const s=value.trim().replace(/,/g,"");
 if(!/^\d{1,12}(\.\d{1,2})?$/.test(s))return null;
 const [whole,fraction=""]=s.split(".");
 const paisa=Number(whole)*100+Number(fraction.padEnd(2,"0"));
 return Number.isSafeInteger(paisa)&&paisa>0&&paisa<=100_000_000_000?paisa:null;
}
export function formatTaka(paisa:number){
 const sign=paisa<0?"-":"",abs=Math.abs(paisa);
 return sign+"৳ "+(abs/100).toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2});
}
