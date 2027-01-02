import reference from "../data/country-reference/country-reference.json";
import {localizationKeys,suggestTenantLocalization,type TenantLocalization} from "./tenant-localization";

type CountryReference=readonly [readonly string[],readonly string[],readonly string[]];
export const countryCodes=Object.keys(reference).sort();
export type LocalizationDraft=Record<keyof TenantLocalization,string>;
const supported=(country:unknown):country is keyof typeof reference=>typeof country==="string"&&Object.hasOwn(reference,country);
export function countryReference(country:string){
 const entry:CountryReference|undefined=supported(country)?reference[country] as unknown as CountryReference:undefined;
 if(!entry)return null;
 return {dialCodes:entry[0],currencies:entry[1].filter(code=>Intl.supportedValuesOf("currency").includes(code)),timezones:entry[2].filter(zone=>{
  try{new Intl.DateTimeFormat("en",{timeZone:zone});return true;}catch{return false;}
 })};
}
export function countryName(code:string,language:string){
 try{return new Intl.DisplayNames([language],{type:"region"}).of(code)??code;}catch{return code;}
}
// Only the original Worker request's platform metadata is eligible. Never use
// a forwarded country header, coordinates, IP storage or this hint as identity.
export function connectionCountry(request:Request):string|null{
 const country=(request as Request&{cf?:{country?:unknown}}).cf?.country;
 return supported(country)?country:null;
}
export function emptyCountryDraft():LocalizationDraft{
 return Object.fromEntries(localizationKeys.map(key=>[key,""])) as LocalizationDraft;
}
function localeFor(country:string){
 try{
  const locale=new Intl.Locale("und-"+country).maximize().baseName;
  return Intl.NumberFormat.supportedLocalesOf([locale]).length?locale:"en";
 }catch{return "en";}
}
export function suggestCountryDraft(code:string):LocalizationDraft{
 const draft=emptyCountryDraft(),country=code.toUpperCase(),entry=countryReference(country);
 if(!entry)return draft;
 const preset=suggestTenantLocalization(country),locale=preset?.default_locale??localeFor(country);
 if(preset)for(const key of localizationKeys)draft[key]=String(preset[key]);
 else{
  const dateParts=new Intl.DateTimeFormat(locale,{year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(Date.UTC(2025,0,5))).filter(p=>p.type==="year"||p.type==="month"||p.type==="day").map(p=>p.type);
  const format=dateParts.join(",")==="year,month,day"?"YYYY-MM-DD":dateParts[0]==="month"?"MM/DD/YYYY":"DD/MM/YYYY";
  Object.assign(draft,{country_code:country,address_region_label:"Region / District",kyc_id_label:"Identity document / Passport",default_locale:locale,number_grouping:"international",date_format:format,time_format:"24h",fiscal_year_start_month:"",week_start_day:""});
 }
 draft.country_code=country;
 // Shared or ambiguous metadata never guesses a user's local zone/currency.
 draft.phone_dial_code=entry.dialCodes.length===1?entry.dialCodes[0]:"";
 draft.timezone=entry.timezones.length===1?entry.timezones[0]:"";
 draft.currency_code=entry.currencies.length===1?entry.currencies[0]:"";
 draft.currency_symbol="";draft.currency_decimals="";draft.currency_position="";
 if(draft.currency_code){
  const fmt=new Intl.NumberFormat(locale,{style:"currency",currency:draft.currency_code,currencyDisplay:"narrowSymbol"});
  const parts=fmt.formatToParts(0),decimal=fmt.resolvedOptions().maximumFractionDigits;
  draft.currency_symbol=parts.find(p=>p.type==="currency")?.value??draft.currency_code;
  // Existing schema supports only 0 or 2; unsupported precision needs explicit review.
  draft.currency_decimals=decimal===0||decimal===2?String(decimal):"";
  draft.currency_position=parts.findIndex(p=>p.type==="currency")<parts.findIndex(p=>p.type==="integer")?"before":"after";
 }
 return draft;
}
