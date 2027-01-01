/** Discount calculations in integer paisa; no paid invoice is mutated here. */
export type DiscountType = "fixed" | "percent";
export type DiscountRule = {
  type: DiscountType;
  value: number;
  startsOn?: string;
  endsOn?: string;
};
export function calculateDiscountPaisa(amountPaisa: number, rule: DiscountRule, invoiceDate: string) {
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa < 0) throw new RangeError("Invalid invoice amount");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || !Number.isFinite(Date.parse(invoiceDate)) ||
      new Date(invoiceDate).toISOString().slice(0,10) !== invoiceDate) throw new RangeError("Invalid invoice date");
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
  if ((rule.startsOn && !validDate(rule.startsOn)) || (rule.endsOn && !validDate(rule.endsOn)) ||
      (rule.startsOn && rule.endsOn && rule.endsOn < rule.startsOn)) throw new RangeError("Invalid discount validity dates");
  if (rule.type !== "fixed" && rule.type !== "percent") throw new RangeError("Unsupported discount type");
  if (!Number.isFinite(rule.value) || rule.value < 0 || (rule.type === "percent" && rule.value > 100) ||
      (rule.type === "fixed" && !Number.isSafeInteger(rule.value))) throw new RangeError("Invalid discount value");
  if ((rule.startsOn && invoiceDate < rule.startsOn) || (rule.endsOn && invoiceDate > rule.endsOn)) {
    return {discountPaisa: 0, payablePaisa: amountPaisa};
  }
  return discountPaisaForAmount(amountPaisa,rule);
}
function discountPaisaForAmount(amountPaisa:number,rule:DiscountRule){
  if (!Number.isSafeInteger(amountPaisa)||amountPaisa<0||!Number.isFinite(rule.value) || rule.value < 0) throw new RangeError("Invalid discount");
  let discountPaisa: number;
  if (rule.type === "fixed") {
    if (!Number.isSafeInteger(rule.value)) throw new RangeError("Fixed discount must be integer paisa");
    discountPaisa = Math.min(amountPaisa, rule.value);
  } else if (rule.type === "percent") {
    if (rule.value > 100) throw new RangeError("Percent discount exceeds 100");
    discountPaisa = Math.min(amountPaisa, Math.round(amountPaisa * rule.value / 100));
  } else throw new RangeError("Unsupported discount type");
  return {discountPaisa, payablePaisa: amountPaisa - discountPaisa};
}

export const permanentDiscountPermission = "customers.discount.manage";
export const permanentDiscountFields = ["discount_type","discount_value","discount_note","vat_enabled"] as const;
export type PermanentDiscount = {discount_type:DiscountType;discount_value:number;discount_note:string;vat_enabled:0|1};
export const defaultPermanentDiscount:PermanentDiscount={discount_type:"fixed",discount_value:0,discount_note:"",vat_enabled:0};
export function readPermanentDiscount(form:FormData):PermanentDiscount|null{
  if(!permanentDiscountFields.some(key=>form.has(key)))return null;
  const type=form.get("discount_type"),value=form.get("discount_value"),note=form.get("discount_note"),vat=form.get("vat_enabled");
  if((type!=="fixed"&&type!=="percent")||typeof value!=="string"||!/^\d+(\.\d{1,2})?$/.test(value)||
    Number(value)>10000000||(type==="percent"&&Number(value)>100)||typeof note!=="string"||note.length>250||
    (vat!==null&&vat!=="1"))throw Error("Invalid permanent monthly discount.");
  return {discount_type:type,discount_value:Number(value),discount_note:note.trim(),vat_enabled:vat==="1"?1:0};
}
export function permanentDiscountPreview(amount:number, rule:PermanentDiscount,vatRate=0,mode:VatMode="excluded"){
  const cents=Math.round(amount*100);
  const {discountPaisa,payablePaisa}=discountPaisaForAmount(cents,{type:rule.discount_type,value:rule.discount_type==="fixed"?Math.round(rule.discount_value*100):rule.discount_value});
  const issued=invoiceVatPaisa(payablePaisa,rule.vat_enabled?{rate:vatRate,mode}:null);
  return {base:cents/100,discount:discountPaisa/100,net:issued.net/100,vat:issued.vat/100,total:issued.total/100};
}

/** A recurring insert explicitly opts in; imports/restores never set this transient marker. */
export async function recurringDiscountReady(db:D1Database){
  const row=await db.prepare("SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('base_amount','discount_amount','net_amount','vat_amount','vat_rate','net_tariff_verified','permanent_discount_pending')").first<{n:number}>();
  if(!row?.n)return false;
  if(row.n!==7||!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='permanent_monthly_invoice_snapshot'").first())throw Error("Incomplete permanent discount migration");
  return true;
}

export const billingVatPermission="billing.vat.manage";
export type VatMode="included"|"excluded";
export type VatPolicy={rate:number;mode:VatMode};
export type VatOverride={rate:number|null;mode:VatMode|null};
export function vatRate(value:unknown):number{
 if(typeof value!=="string"||!/^\d{1,3}(\.\d{1,2})?$/.test(value)||Number(value)>100)throw Error("VAT must be between 0 and 100 percent.");
 return Number(value);
}
export function vatMode(value:unknown):VatMode{
 if(value!=="included"&&value!=="excluded")throw Error("Invalid VAT mode.");
 return value;
}
/** Package VAT "none" stores a 0% exempt rate. An explicit client rate override is still honored. */
export type PackageVatMode=VatMode|"none";
export function packageVatMode(value:unknown):PackageVatMode{
 return value==="none"?"none":vatMode(value);
}
export async function packageVatExemptReady(db:D1Database){
 return Boolean(await db.prepare("SELECT 1 FROM pragma_table_info('package_configuration_details') WHERE name='vat_exempt'").first());
}
export function resolveVat(override:VatOverride,packagePolicy:VatPolicy|null,preset:VatPolicy|null):VatPolicy|null{
 const rate=override.rate??packagePolicy?.rate??preset?.rate;
 return rate===undefined?null:{rate,mode:override.mode??packagePolicy?.mode??preset?.mode??"excluded"};
}
export function invoiceVatPaisa(amount:number,policy:VatPolicy|null){
 if(!Number.isSafeInteger(amount)||amount<0)throw RangeError("Invalid invoice amount");
 if(!policy)return {net:amount,vat:0,total:amount};
 const {rate,mode}=policy;
 if(!Number.isFinite(rate)||rate<0||rate>100||!["included","excluded"].includes(mode))throw RangeError("Invalid VAT policy");
 if(mode==="included"){
  const net=Math.round(amount*100/(100+rate));
  return {net,vat:amount-net,total:amount};
 }
 const vat=Math.round(amount*rate/100);
 return {net:amount,vat,total:amount+vat};
}
export function issuedVatTotal(rows:readonly {vat_amount?:number|null}[]){
 if(!rows.length||rows.some(row=>typeof row.vat_amount!=="number"||!Number.isFinite(row.vat_amount)||row.vat_amount<0))return null;
 return rows.reduce((sum,row)=>sum+Math.round(row.vat_amount!*100),0)/100;
}

export async function vatSchemaReady(db:D1Database){
 return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='invoice_vat_policy_snapshot'").first());
}
export function parseVatOverride(form:FormData):VatOverride{
 const rate=form.get("vat_rate_override"),mode=form.get("vat_mode_override");
 return {rate:rate===""?null:vatRate(rate),mode:mode===""?null:vatMode(mode)};
}
