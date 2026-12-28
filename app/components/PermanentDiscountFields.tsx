import {useState} from "react";
import {defaultPermanentDiscount,permanentDiscountPreview,type PermanentDiscount,type DiscountType} from "../lib/billing-discount";
export function PermanentDiscountFields({amount,vatRate,initial,t}:{amount:number;vatRate:number;initial?:PermanentDiscount;t:(value:string)=>string}){
  const [type,setType]=useState<DiscountType>(initial?.discount_type??defaultPermanentDiscount.discount_type);
  const [value,setValue]=useState(String(initial?.discount_value??0));
  const [vat,setVat]=useState(Boolean(initial?.vat_enabled));
  const n=Number(value);
  const valid=Number.isFinite(n)&&n>=0&&n<=10000000&&(type!=="percent"||n<=100)&&Number.isFinite(amount)&&amount>=0;
  const preview=valid?permanentDiscountPreview(amount,{discount_type:type,discount_value:n,discount_note:"",vat_enabled:vat?1:0},vatRate):null;
  return <div className="client-form-field" style={{gridColumn:"1 / -1",padding:"8px 0"}}>
    <fieldset className="registration-grid" style={{border:"1px solid var(--border, currentColor)",borderRadius:8,padding:10}}>
      <legend>{t("Permanent Monthly Discount")}</legend>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Type")}</span><select name="discount_type" value={type} onChange={e=>setType(e.target.value as DiscountType)}><option value="fixed">{t("Fixed amount")} (৳)</option><option value="percent">{t("Percentage")} (%)</option></select></label>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Value")}</span><input name="discount_value" type="number" min="0" max={type==="percent"?100:10000000} step="0.01" required value={value} onChange={e=>setValue(e.target.value)}/></label>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Note")}</span><input name="discount_note" maxLength={250} defaultValue={initial?.discount_note??""}/></label>
      <label className="client-flag"><input name="vat_enabled" type="checkbox" value="1" checked={vat} onChange={e=>setVat(e.target.checked)}/> {t("Add configured package VAT")} ({vatRate}%)</label>
      {preview&&<output style={{gridColumn:"1 / -1"}} aria-live="polite">{t("Package Price")}: ৳{preview.base.toFixed(2)} − {t("Permanent Discount")}: ৳{preview.discount.toFixed(2)} = {t("Net Monthly Bill")}: ৳{preview.net.toFixed(2)}{vat&&<> + VAT ৳{preview.vat.toFixed(2)} = {t("Total Payable")}: ৳{preview.total.toFixed(2)}</>}</output>}
    </fieldset>
  </div>;
}
