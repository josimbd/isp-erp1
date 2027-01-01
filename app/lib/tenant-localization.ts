// Pure helpers. Every deployment-specific setting must be supplied by a verified
// tenant profile. Formatting is not a change to stored ledger currency or values.
export type TenantLocalization = {
 country_code:string;phone_dial_code:string;address_region_label:string;kyc_id_label:string;
 default_locale:string;number_grouping:"south_asian"|"international";timezone:string;
 date_format:"DD/MM/YYYY"|"MM/DD/YYYY"|"YYYY-MM-DD";time_format:"12h"|"24h";
 week_start_day:"saturday"|"sunday"|"monday";currency_code:string;currency_symbol:string;
 currency_position:"before"|"after";currency_decimals:0|2;fiscal_year_start_month:number;
};
export const localizationKeys = ["country_code","phone_dial_code","address_region_label","kyc_id_label","default_locale","number_grouping","timezone","date_format","time_format","week_start_day","currency_code","currency_symbol","currency_position","currency_decimals","fiscal_year_start_month"] as const satisfies readonly (keyof TenantLocalization)[];
function invalid():never{throw new Error("Invalid tenant localization profile");}
function clean(value:unknown,max:number):string{
 if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))invalid();
 return value.trim();
}
export function validateTenantLocalization(raw:unknown):TenantLocalization{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))invalid();
 const o=raw as Record<string,unknown>;
 if(Object.keys(o).length!==localizationKeys.length||localizationKeys.some(k=>!Object.hasOwn(o,k)))invalid();
 const country=clean(o.country_code,2),dial=clean(o.phone_dial_code,5),locale=clean(o.default_locale,35),zone=clean(o.timezone,100),currency=clean(o.currency_code,3);
 if(!/^[A-Z]{2}$/.test(country)||!/^\+[1-9]\d{0,3}$/.test(dial)||!/^[A-Z]{3}$/.test(currency))invalid();
 // Runtime CLDR support, not an embedded country-to-currency policy.
 try{
  if(Intl.getCanonicalLocales(locale).length!==1||!Intl.NumberFormat.supportedLocalesOf([locale]).length)invalid();
  if(!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(zone))invalid();
  new Intl.DateTimeFormat(locale,{timeZone:zone}).format(0);
  if(!Intl.supportedValuesOf("currency").includes(currency))invalid();
 }catch{invalid();}
 if(o.number_grouping!=="south_asian"&&o.number_grouping!=="international")invalid();
 if(o.date_format!=="DD/MM/YYYY"&&o.date_format!=="MM/DD/YYYY"&&o.date_format!=="YYYY-MM-DD")invalid();
 if(o.time_format!=="12h"&&o.time_format!=="24h")invalid();
 if(o.week_start_day!=="saturday"&&o.week_start_day!=="sunday"&&o.week_start_day!=="monday")invalid();
 if(o.currency_position!=="before"&&o.currency_position!=="after")invalid();
 if(o.currency_decimals!==0&&o.currency_decimals!==2)invalid();
 if(typeof o.fiscal_year_start_month!=="number"||!Number.isInteger(o.fiscal_year_start_month)||o.fiscal_year_start_month<1||o.fiscal_year_start_month>12)invalid();
 return {country_code:country,phone_dial_code:dial,address_region_label:clean(o.address_region_label,80),kyc_id_label:clean(o.kyc_id_label,80),default_locale:Intl.getCanonicalLocales(locale)[0],number_grouping:o.number_grouping,timezone:zone,date_format:o.date_format,time_format:o.time_format,week_start_day:o.week_start_day,currency_code:currency,currency_symbol:clean(o.currency_symbol,12),currency_position:o.currency_position,currency_decimals:o.currency_decimals,fiscal_year_start_month:o.fiscal_year_start_month};
}
export function formatTenantDateTime(value:Date|number,profile:TenantLocalization):string{
 const date=value instanceof Date?value:new Date(value);
 if(!Number.isFinite(date.getTime()))throw new Error("Invalid timestamp");
 const fmt=new Intl.DateTimeFormat(profile.default_locale,{timeZone:profile.timezone,calendar:"gregory",numberingSystem:"latn",year:"numeric",month:"2-digit",day:"2-digit"});
 const p=Object.fromEntries(fmt.formatToParts(date).map(x=>[x.type,x.value]));
 const day=p.day,month=p.month,year=p.year;
 const d=profile.date_format==="YYYY-MM-DD"?[year,month,day].join("-"):profile.date_format==="MM/DD/YYYY"?[month,day,year].join("/"):[day,month,year].join("/");
 const time=new Intl.DateTimeFormat(profile.default_locale,{timeZone:profile.timezone,hour:"2-digit",minute:"2-digit",hourCycle:profile.time_format==="24h"?"h23":"h12"}).format(date);
 return d+" "+time;
}
export function formatTenantMoney(amount:number,profile:TenantLocalization):string{
 if(!Number.isFinite(amount)||Math.abs(amount)>Number.MAX_SAFE_INTEGER/(10**profile.currency_decimals))throw new Error("Invalid display amount");
 const formatter=new Intl.NumberFormat(profile.default_locale,{useGrouping:false,minimumFractionDigits:profile.currency_decimals,maximumFractionDigits:profile.currency_decimals});
 const parts=formatter.formatToParts(Math.abs(amount));
 const digits=Array.from(parts.filter(p=>p.type==="integer").map(p=>p.value).join(""));
 const sep=new Intl.NumberFormat(profile.default_locale,{useGrouping:true}).formatToParts(123456789).find(p=>p.type==="group")?.value??",";
 const chunks:string[]=[];
 let width=3;
 while(digits.length){chunks.unshift(digits.splice(Math.max(0,digits.length-width),width).join(""));width=profile.number_grouping==="south_asian"?2:3;}
 const number=chunks.join(sep)+parts.filter(p=>p.type==="decimal"||p.type==="fraction").map(p=>p.value).join("");
 const sign=amount<0?(formatter.formatToParts(-1).find(p=>p.type==="minusSign")?.value??"-"):"";
 return sign+(profile.currency_position==="before"?profile.currency_symbol+" "+number:number+" "+profile.currency_symbol);
}
// Accept E.164 or explicit national significant digits, not ambiguous local trunk
// prefixes. No guessing a country's numbering plan or rewriting stored numbers.
export function formatTenantPhone(value:string,profile:TenantLocalization):string{
 if(typeof value!=="string"||value.length>64||!/^[+0-9 ()-]+$/.test(value))throw new Error("Invalid phone");
 const compact=value.replace(/[ ()-]/g,"");
 const full=compact.startsWith("+")?compact:profile.phone_dial_code+compact;
 if((!compact.startsWith("+")&&!/^[1-9]\d*$/.test(compact))||!/^\+[1-9]\d{6,14}$/.test(full))throw new Error("Use international format or national significant digits");
 return full;
}

/** Reference suggestions only; never applied automatically to stored financial
 * records or chosen from the deployment's IP, brand or browser location. */
export const localizationPresetCountries=["BD","TH","CN","MY","AE","IN","US"] as const;
export type LocalizationPresetCountry=typeof localizationPresetCountries[number];
const countryPresets:Record<LocalizationPresetCountry,{locale:string;timezone:string;dial:string;currency:string;grouping:TenantLocalization["number_grouping"];date:TenantLocalization["date_format"];week:TenantLocalization["week_start_day"];region:string;kyc:string}> = {
 BD:{locale:"bn-BD",timezone:"Asia/Dhaka",dial:"+880",currency:"BDT",grouping:"south_asian",date:"DD/MM/YYYY",week:"saturday",region:"District / Zone",kyc:"NID / Passport"},
 TH:{locale:"th-TH",timezone:"Asia/Bangkok",dial:"+66",currency:"THB",grouping:"international",date:"DD/MM/YYYY",week:"monday",region:"Province / City",kyc:"National ID / Passport"},
 CN:{locale:"zh-CN",timezone:"Asia/Shanghai",dial:"+86",currency:"CNY",grouping:"international",date:"YYYY-MM-DD",week:"monday",region:"Province / City",kyc:"National ID / Passport"},
 MY:{locale:"ms-MY",timezone:"Asia/Kuala_Lumpur",dial:"+60",currency:"MYR",grouping:"international",date:"DD/MM/YYYY",week:"monday",region:"State / District",kyc:"National ID / Passport"},
 AE:{locale:"ar-AE",timezone:"Asia/Dubai",dial:"+971",currency:"AED",grouping:"international",date:"DD/MM/YYYY",week:"monday",region:"Emirate / City",kyc:"Emirates ID / Passport"},
 IN:{locale:"en-IN",timezone:"Asia/Kolkata",dial:"+91",currency:"INR",grouping:"south_asian",date:"DD/MM/YYYY",week:"sunday",region:"State / District",kyc:"Identity document / Passport"},
 US:{locale:"en-US",timezone:"America/New_York",dial:"+1",currency:"USD",grouping:"international",date:"MM/DD/YYYY",week:"sunday",region:"State / County",kyc:"Identity document / Passport"},
};
export function suggestTenantLocalization(country:string):TenantLocalization|null{
 const code=country.trim().toUpperCase();
 if(!Object.hasOwn(countryPresets,code))return null;
 const preset=countryPresets[code as LocalizationPresetCountry];
 const currency_symbol=new Intl.NumberFormat(preset.locale,{style:"currency",currency:preset.currency,currencyDisplay:"narrowSymbol"}).formatToParts(0).find(p=>p.type==="currency")?.value??preset.currency;
 return validateTenantLocalization({country_code:code,phone_dial_code:preset.dial,address_region_label:preset.region,kyc_id_label:preset.kyc,default_locale:preset.locale,number_grouping:preset.grouping,timezone:preset.timezone,date_format:preset.date,time_format:"24h",week_start_day:preset.week,currency_code:preset.currency,currency_symbol,currency_position:"before",currency_decimals:2,fiscal_year_start_month:1});
}

/** Runtime CLDR hints for any ISO region, including those without a preset.
 * Only suggestions for the form; the installer still validates every value. */
export function regionHints(country:string):{locale:string|null;timezones:string[];week_start_day:TenantLocalization["week_start_day"]|null}{
 const code=country.trim().toUpperCase();
 if(!/^[A-Z]{2}$/.test(code))return {locale:null,timezones:[],week_start_day:null};
 try{
  const region=new Intl.Locale("und",{region:code}).maximize() as Intl.Locale&{getTimeZones?:()=>string[];timeZones?:string[];getWeekInfo?:()=>{firstDay:number};weekInfo?:{firstDay:number}};
  const timezones=region.getTimeZones?.()??region.timeZones??[];
  const firstDay=(region.getWeekInfo?.()??region.weekInfo)?.firstDay;
  const week=firstDay===6?"saturday":firstDay===7?"sunday":firstDay===1?"monday":null;
  return {locale:region.language+"-"+code,timezones,week_start_day:week};
 }catch{return {locale:null,timezones:[],week_start_day:null};}
}
