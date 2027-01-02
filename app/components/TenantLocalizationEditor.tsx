import {useEffect,useState} from "react";
import {useFetcher} from "react-router";
import {localizationKeys,validateTenantLocalization,formatTenantMoney,formatTenantDateTime,type TenantLocalization} from "../lib/tenant-localization";
import {CountryProfileSelector,CountryMetadataLists,countryMetadataListId} from "./CountryProfileSelector";
import {suggestCountryDraft} from "../lib/country-profile-draft";
import {useUiLanguage} from "../lib/use-ui-language";
import type {LocalizationState} from "../lib/tenant-localization.server";
const labels:Record<keyof TenantLocalization,string>={
 country_code:"Country (ISO alpha-2)",phone_dial_code:"International dial code",address_region_label:"Address region label",kyc_id_label:"Identity document label",
 default_locale:"Locale (BCP 47)",number_grouping:"Number grouping",timezone:"Time zone (IANA)",date_format:"Date format",time_format:"Time format",week_start_day:"Week starts",
 currency_code:"Currency (ISO 4217)",currency_symbol:"Currency symbol",currency_position:"Currency position",currency_decimals:"Currency decimal places",fiscal_year_start_month:"Fiscal year start month"
};
const options:Partial<Record<keyof TenantLocalization,readonly string[]>>={number_grouping:["south_asian","international"],date_format:["DD/MM/YYYY","MM/DD/YYYY","YYYY-MM-DD"],time_format:["12h","24h"],week_start_day:["saturday","sunday","monday"],currency_position:["before","after"],currency_decimals:["0","2"],fiscal_year_start_month:Array.from({length:12},(_,i)=>String(i+1))};
export function TenantLocalizationEditor({state}:{state:LocalizationState|null}){
 const {language}=useUiLanguage();
 const fetcher=useFetcher<{saved:boolean;message:string}>();
 const [values,setValues]=useState(()=>Object.fromEntries(localizationKeys.map(key=>[key,String(state?.profile?.[key]??"")])) as Record<keyof TenantLocalization,string>);
 const [previewTime,setPreviewTime]=useState(Date.UTC(2026,0,15,12));
 useEffect(()=>{setPreviewTime(Date.now());const timer=setInterval(()=>setPreviewTime(Date.now()),30000);return()=>clearInterval(timer);},[]);
 function changeValue(key:keyof TenantLocalization,value:string){
  setValues(previous=>{
   if(key==="country_code")return value===previous.country_code?previous:suggestCountryDraft(value);
   return {...previous,[key]:value};
  });
 }
 let profile:TenantLocalization|null=null;
 try{profile=validateTenantLocalization({...values,currency_decimals:values.currency_decimals===""?null:Number(values.currency_decimals),fiscal_year_start_month:values.fiscal_year_start_month===""?null:Number(values.fiscal_year_start_month)});}catch{/* Draft is incomplete. */}
 if(!state)return <p role="alert">Verified installation identity or localization storage is unavailable.</p>;
 if(!state.schemaReady)return <p role="status">The additive localization migration is required in an isolated test database before this profile can be saved.</p>;
 return <section>
  <p>Save a tenant localization profile for preview and later integration. This does not convert existing invoices, change tax rules, activate payment gateways or alter billing schedules.</p>
  <p>Profile revision: {state.revision}</p>
  <p>Country selection suggests editable values only. Verify the IANA time zone (especially multi-zone countries), fiscal year and legal tax settings before use.</p>
  <fetcher.Form method="post" action="/settings/customizer">
   <input type="hidden" name="intent" value="save-localization-profile"/>
   <input type="hidden" name="revision" value={state.revision}/>
   <CountryProfileSelector value={values.country_code} onChange={value=>changeValue("country_code",value)} name="country_code" language={language}/>
   <CountryMetadataLists country={values.country_code} idPrefix="settings-meta-"/>
   {localizationKeys.filter(key=>key!=="country_code").map(key=><label className="uc-field" key={key}>{labels[key]}{options[key]?<select required name={key} value={values[key]} onChange={e=>changeValue(key,e.target.value)}><option value="">Select</option>{options[key]!.map(v=><option key={v} value={v}>{v}</option>)}</select>:<input required name={key} list={countryMetadataListId(key,"settings-meta-")} value={values[key]} maxLength={key==="currency_code"?3:key==="phone_dial_code"?5:key==="currency_symbol"?12:key==="default_locale"?35:key==="timezone"?100:80} onChange={e=>changeValue(key,e.target.value)}/>}</label>)}
   {profile&&<div aria-label="Localization sample"><p>{formatTenantMoney(123456.5,profile)}</p><p>{formatTenantDateTime(previewTime,profile)}</p></div>}
   <button type="submit" disabled={!profile||fetcher.state!=="idle"}>Save localization profile</button>
   {fetcher.data&&<p role={fetcher.data.saved?"status":"alert"}>{fetcher.data.message}</p>}
  </fetcher.Form>
  {state.taxDraft&&state.profile&&<TenantTaxDraftEditor key={state.revision} revision={state.revision} draft={state.taxDraft}/>}
 </section>;
}

function TenantTaxDraftEditor({revision,draft}:{revision:number;draft:import("../lib/tenant-tax-draft").TenantTaxDraft}){
 const fetcher=useFetcher<{saved:boolean;message:string}>();
 const [enabled,setEnabled]=useState(draft.enabled);
 const [label,setLabel]=useState(draft.label),[rate,setRate]=useState(String(draft.rateBps/100)),[registration,setRegistration]=useState(draft.registrationNo),[inclusive,setInclusive]=useState(draft.inclusive);
 return <section aria-label="Tax and VAT draft">
  <h3>Tax / VAT / GST preferences</h3>
  <p>Draft only. This does not enable taxation of any invoice, payment, tariff or regulatory report. The existing billing VAT engine must be reviewed and integrated before activation.</p>
  <fetcher.Form method="post" action="/settings/customizer">
   <input type="hidden" name="intent" value="save-tax-draft"/>
   <input type="hidden" name="revision" value={revision}/>
   <label className="uc-field">Prepare tenant tax policy<select name="tax_enabled" value={enabled?"1":"0"} onChange={e=>setEnabled(e.currentTarget.value==="1")}><option value="0">OFF</option><option value="1">ON</option></select></label>
   {enabled&&<>
    <label className="uc-field">Tax label (VAT / GST / other)<input name="tax_label" value={label} maxLength={40} required onChange={e=>setLabel(e.currentTarget.value)}/></label>
    <label className="uc-field">Tax rate (%)<input name="tax_rate" type="number" min="0" max="100" step="0.01" required value={rate} onChange={e=>setRate(e.currentTarget.value)}/></label>
    <label className="uc-field">Tax registration number<input name="tax_registration_no" value={registration} maxLength={120} onChange={e=>setRegistration(e.currentTarget.value)}/></label>
    <label className="uc-field">Price basis<select name="tax_inclusive" value={inclusive?"1":"0"} onChange={e=>setInclusive(e.currentTarget.value==="1")}><option value="0">Excluded — add tax</option><option value="1">Included — within price</option></select></label>
   </>}
   <button type="submit" disabled={fetcher.state!=="idle"}>Save tax draft</button>
   {fetcher.data&&<p role={fetcher.data.saved?"status":"alert"}>{fetcher.data.message}</p>}
  </fetcher.Form>
 </section>;
}
