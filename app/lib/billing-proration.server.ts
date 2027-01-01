export const prorationSetting="billing.prorate_activation_cycle";
export const freeZeroInvoiceSetting="billing.free_zero_invoice";
export async function prorateActivation(db:D1Database){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(prorationSetting).first<{value:string}>();
 return row?.value==="1";
}
// Inputs are internal SQL expressions for the period, billing day, and as-of date.
// Calendar days are counted in the ISP's billing calendar. Round only once to paisa.
export function activationCycleSql(issue:string,anchor:string,asOf:string){
 const nextMonth="date("+issue+",'start of month','+1 month')";
 const lastDay="cast(strftime('%d',date("+nextMonth+",'+1 month','-1 day')) as integer)";
 const end="date("+nextMonth+",printf('+%d days',min("+anchor+","+lastDay+")-1))";
 const start="date(c.connection_date)";
 const days="(julianday("+end+")-julianday("+issue+"))";
 const full="round(c.monthly_bill*100)";
 const amount="(CASE WHEN "+start+">"+asOf+" THEN 0 WHEN "+start+" IS NULL OR "+start+"<="+issue+" THEN "+full+" WHEN "+start+">="+end+" OR "+start+">"+asOf+" THEN 0 ELSE round("+full+"*(julianday("+end+")-julianday("+start+"))/"+days+") END)/100.0";
 return {amount,eligible:"("+amount+")>0",start,end};
}

export async function permanentAutoBilling(db:D1Database){
 return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='permanent_billing_update'").first();
}
