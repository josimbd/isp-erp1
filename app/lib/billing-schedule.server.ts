import {prorationSetting,freeZeroInvoiceSetting} from "./billing-proration.server";

const prorationValue=`(SELECT value FROM settings WHERE key='${prorationSetting}')`;
const freeZeroValue=`(SELECT value FROM settings WHERE key='${freeZeroInvoiceSetting}')`;
const permanentMode="EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='permanent_billing_update')";
export const billingScheduleRevisionSql=`json_array(generation_mode,fixed_billing_day,invoice_due_day,enabled,billing_day,due_day,billing_hour,billing_minute,notify_sms,notify_email,updated_at,${prorationValue},${permanentMode},${freeZeroValue})`;
type ScheduleRow={generation_mode:string;fixed_billing_day:number;invoice_due_day:number;enabled:number;billing_day:number;due_day:number;billing_hour:number;billing_minute:number;notify_sms:number;notify_email:number;prorate:number;free_zero_invoice:number;permanent:number;revision:string};
export async function readBillingSchedule(db:D1Database){
 const row=await db.prepare(`SELECT generation_mode,fixed_billing_day,invoice_due_day,enabled,billing_day,due_day,billing_hour,billing_minute,notify_sms,notify_email,
  CASE WHEN ${prorationValue}='1' THEN 1 ELSE 0 END AS prorate,CASE WHEN ${freeZeroValue}='1' THEN 1 ELSE 0 END AS free_zero_invoice,${permanentMode} AS permanent,${billingScheduleRevisionSql} AS revision
  FROM monthly_billing_settings WHERE id=1`).first<ScheduleRow>();
 return row?{...row,prorate:row.prorate===1,free_zero_invoice:row.free_zero_invoice===1,permanent:row.permanent===1}:null;
}
