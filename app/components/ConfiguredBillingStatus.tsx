import {useUiLanguage} from "../lib/use-ui-language";
import {billingStatusLabel} from "../lib/billing-status";

// Lists show the saved status only. Authorized changes use the existing Edit flow.
export function ConfiguredBillingStatus({options,value}:{options:{value:string;label:string}[];value:unknown;customerId:number;canEdit:boolean}){
 const {language}=useUiLanguage();
 const key=String(value??"").trim().toLowerCase();
 if(!key)return null;
 const current=options?.find(o=>String(o.value??"").trim().toLowerCase()===key);
 return <span className="customer-status" data-service-state={key}>{current?.label||billingStatusLabel(value,language==="bn")}</span>;
}
