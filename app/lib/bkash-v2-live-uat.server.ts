// Keep the existing module path for deployed imports. A legacy UAT approval
// cannot authorize general checkout. Only a new explicit Live Master ON can.
type DbEnv={DB:D1Database};
type Invoice={id:number;amountMinor:number};
export const checkoutKey=(tenant:string)=>"payments:bkash-v2:customer-checkout:v2:"+tenant;
// Live test-only mode for the provider's UAT: while the saved value is not a
// valid {"enabled":false}, only the listed client codes may see or start a
// live checkout. No saved value keeps the existing open checkout unchanged.
export const pilotKey=(tenant:string)=>"payments:bkash-v2:live-pilot:v1:"+tenant;
export const PILOT_MAX_CODES=20;
export type LivePilot={enabled:boolean;clientCodes:string[]};
const enabledSql=`SELECT s.merchant_account_id AS merchant FROM bkash_v2_mode_control m
 JOIN bkash_v2_settings s ON s.tenant_id=m.tenant_id AND s.environment=m.environment
 JOIN settings k ON k.key=? AND k.value=CAST(s.merchant_account_id AS TEXT)
 WHERE m.tenant_id=? AND m.environment='live' AND m.enabled=1 AND s.enabled=1 AND s.auto_settle=1`;
const dueSql=`SELECT i.id,ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0))
 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS amountMinor
 FROM invoices i JOIN customers c ON c.id=i.customer_id
 WHERE i.customer_id=? AND c.client_code=? COLLATE BINARY AND i.archived_at IS NULL
 AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue')
 AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending')
 AND (NOT EXISTS(SELECT 1 FROM settings pk WHERE pk.key=? AND NOT (json_valid(pk.value) AND json_extract(pk.value,'$.enabled') IS 0))
  OR EXISTS(SELECT 1 FROM settings pk,json_each(pk.value,'$.clientCodes') j WHERE pk.key=? AND json_valid(pk.value)
   AND json_extract(pk.value,'$.enabled') IS 1 AND j.value=c.client_code COLLATE BINARY))`;
export async function checkoutMerchant(e:DbEnv,t:string){
 const row=await e.DB.prepare(enabledSql).bind(checkoutKey(t),t).first<{merchant:number}>();
 return row?.merchant??null;
}
export async function checkoutInvoices(e:DbEnv,t:string,id:number,code:string){
 if(!t||!Number.isSafeInteger(id)||id<=0||!code||!await checkoutMerchant(e,t))return [];
 const rows=await e.DB.prepare(`SELECT * FROM (${dueSql}) WHERE amountMinor>0 ORDER BY id`).bind(id,code,pilotKey(t),pilotKey(t)).all<Invoice>();
 return rows.results.filter(i=>Number.isSafeInteger(i.amountMinor));
}
// Run in the same D1 batch that claims the invoice, including a fresh check
// of Master, merchant, authenticated customer, current balance and pending funds.
export function reservation(t:string,merchant:number,customer:number,code:string,invoice:number,amount:number){
 return {condition:`EXISTS(SELECT 1 FROM (${enabledSql}) WHERE merchant=?)
 AND EXISTS(SELECT 1 FROM (${dueSql} AND i.id=?) WHERE amountMinor=? AND amountMinor>0)`,
 bindings:[checkoutKey(t),t,merchant,customer,code,pilotKey(t),pilotKey(t),invoice,amount]};
}
export async function mayReserve(e:DbEnv,guard:ReturnType<typeof reservation>){
 return !!await e.DB.prepare("SELECT 1 WHERE "+guard.condition).bind(...guard.bindings).first();
}
export async function checkoutLinkAvailable(e:DbEnv,t:string,id:number,code:string){
 try{return (await checkoutInvoices(e,t,id,code)).length>0;}catch{return false;}
}
export async function readPilot(e:DbEnv,t:string):Promise<LivePilot|null>{
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(pilotKey(t)).first<{value:string}>();
 if(!row)return null;
 try{
  const v=JSON.parse(row.value) as {enabled?:unknown;clientCodes?:unknown};
  const codes=Array.isArray(v.clientCodes)?v.clientCodes.filter((x):x is string=>typeof x==="string"):[];
  // Anything but an explicit false reads as ON, matching the SQL guard.
  return {enabled:v.enabled!==false,clientCodes:codes};
 }catch{return {enabled:true,clientCodes:[]};}
}
// Validates the staff input only; existence and archive state are checked by the caller.
export function pilotInput(b:Record<string,unknown>):LivePilot{
 if(typeof b.enabled!=="boolean")throw new Error("PILOT_SWITCH_REQUIRED");
 const raw=Array.isArray(b.clientCodes)?b.clientCodes:[];
 if(raw.length>PILOT_MAX_CODES||raw.some(x=>typeof x!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(x.trim())))throw new Error("PILOT_INVALID_CLIENT_CODES");
 const clientCodes=[...new Set((raw as string[]).map(x=>x.trim()))];
 if(b.enabled&&!clientCodes.length)throw new Error("PILOT_TEST_CLIENT_REQUIRED");
 return {enabled:b.enabled,clientCodes};
}
