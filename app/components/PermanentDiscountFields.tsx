import {useState} from "react";
import {defaultPermanentDiscount,permanentDiscountPreview,type PermanentDiscount,type DiscountType} from "../lib/billing-discount";
import {resolveVat,type VatPolicy,type VatOverride,type VatMode,vatRate as validateRate} from "../lib/billing-discount";
type VatControls={canManage:false}|{canManage:true;preset:VatPolicy|null;packages:Record<number,VatPolicy>;override:VatOverride};
export function PermanentDiscountFields({amount,vatRate,initial,t,vatControls,packageId}:{amount:number;vatRate:number;initial?:PermanentDiscount;t:(value:string)=>string;vatControls?:VatControls;packageId?:number}){
  const [type,setType]=useState<DiscountType>(initial?.discount_type??defaultPermanentDiscount.discount_type);
  const [value,setValue]=useState(String(initial?.discount_value??0));
  const [vat,setVat]=useState(Boolean(initial?.vat_enabled));
  const [vatTouched,setVatTouched]=useState(false);
  const settings=vatControls?.canManage?vatControls:null,packagePolicy=settings?.packages[Number(packageId)]??null;
  const [rate,setRate]=useState(settings?.override.rate==null?"":String(settings.override.rate));
  const [mode,setMode]=useState<VatMode|"">(settings?.override.mode??"");
  const preserveLegacy=Boolean(initial?.vat_enabled)&&!vatTouched&&!packagePolicy&&settings?.override.rate==null&&rate==="";
  const preset=preserveLegacy?{rate:0,mode:"excluded" as const}:settings?.preset??null;
  let policy:VatPolicy|null=null;
  if(settings)try{policy=resolveVat({rate:rate===""?null:validateRate(rate),mode:mode||null},packagePolicy,preset);}catch{/* Invalid rate has no preview. */}
  const canShowVat=!vatControls||Boolean(settings);
  const n=Number(value);
  const valid=Number.isFinite(n)&&n>=0&&n<=10000000&&(type!=="percent"||n<=100)&&Number.isFinite(amount)&&amount>=0;
  const preview=valid&&(!vat||!settings||policy)?permanentDiscountPreview(amount,{discount_type:type,discount_value:n,discount_note:"",vat_enabled:vat&&canShowVat?1:0},settings?(policy?.rate??0):vatRate,policy?.mode):null;
  return <div className="client-form-field" style={{gridColumn:"1 / -1",padding:"8px 0"}}>
    <fieldset className="registration-grid" style={{border:"1px solid var(--border, currentColor)",borderRadius:8,padding:10}}>
      <legend>{t("Permanent Monthly Discount")}</legend>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Type")}</span><select name="discount_type" value={type} onChange={e=>setType(e.target.value as DiscountType)}><option value="fixed">{t("Fixed amount")} (৳)</option><option value="percent">{t("Percentage")} (%)</option></select></label>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Value")}</span><input name="discount_value" type="number" min="0" max={type==="percent"?100:10000000} step="0.01" required value={value} onChange={e=>setValue(e.target.value)}/></label>
      <label className="client-form-field"><span className="jos-field-caption">{t("Discount Note")}</span><input name="discount_note" maxLength={250} defaultValue={initial?.discount_note??""}/></label>
      {canShowVat&&<label className="client-flag"><input name="vat_enabled" type="checkbox" value="1" checked={vat} onChange={e=>{setVatTouched(true);setVat(e.target.checked);}}/> {t(settings?"Apply VAT":"Add configured package VAT")} ({settings?policy?.rate??"—":vatRate}%)</label>}
      {settings&&<>
       <input type="hidden" name="vat_policy_present" value="1"/>
       <input type="hidden" name="vat_previous" value={JSON.stringify(settings.override)}/>
       <input type="hidden" name="vat_rate_override" value={rate||(!preserveLegacy&&!packagePolicy&&vat&&policy?String(policy.rate):"")}/>
       <input type="hidden" name="vat_mode_override" value={mode||(!preserveLegacy&&!packagePolicy&&vat&&policy?policy.mode:"")}/>
       {vat&&<>
        <label className="client-form-field"><span className="jos-field-caption">{t("VAT (%)")}</span><input type="number" min="0" max="100" step="0.01" required value={rate||String(packagePolicy?.rate??preset?.rate??"")} onChange={e=>{setVatTouched(true);setRate(e.target.value);}}/></label>
        <label className="client-form-field"><span className="jos-field-caption">{t("VAT mode")}</span><select value={mode} onChange={e=>setMode(e.target.value as VatMode|"")}><option value="">{t("Use configured VAT mode")} ({t((packagePolicy??preset)?.mode==="included"?"VAT Included":"VAT Excluded")})</option><option value="included">{t("VAT Included")}</option><option value="excluded">{t("VAT Excluded")}</option></select></label>
        <button type="button" onClick={()=>{setVatTouched(true);setRate("");setMode("");}}>{t("Use configured VAT rate")}</button>{settings.preset&&<button type="button" onClick={()=>{setVatTouched(true);setRate(String(settings.preset!.rate));setMode(settings.preset!.mode);}}>{t("Use ISP VAT preset")}</button>}
       </>}
      </>}
      {preview&&<output style={{gridColumn:"1 / -1"}} aria-live="polite">{t("Package Price")}: ৳{preview.base.toFixed(2)} − {t("Permanent Discount")}: ৳{preview.discount.toFixed(2)} · {t("Net Monthly Bill")}: ৳{preview.net.toFixed(2)}{vat&&canShowVat&&<> + VAT ৳{preview.vat.toFixed(2)} = {t("Total Payable")}: ৳{preview.total.toFixed(2)}</>}</output>}
    </fieldset>
  </div>;
}
