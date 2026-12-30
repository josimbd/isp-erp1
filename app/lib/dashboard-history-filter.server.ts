import {dhakaCalendarDate} from "./daily-billing-preflight";
import {STAFF_CUSTOMER_SCOPE_SQL} from "./customer-branch-scope.server";
import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";

const reject=(message:string,status=400):never=>{throw new Response(message,{status})};
const dayMs=86400000;
function calendarDay(value:string){
  if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+"T00:00:00Z");
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
function single(params:URLSearchParams,key:string){
  const values=params.getAll(key);
  if(values.length>1)return reject("Duplicate dashboard history filter");
  return values[0]??null;
}
export function parseDashboardHistoryFilter(params:URLSearchParams,now:Date,maxDays:number){
  if(!Number.isSafeInteger(maxDays)||maxDays<1||maxDays>366)throw Error("Invalid history range limit");
  const today=dhakaCalendarDate(now);
  const first=single(params,"from"),last=single(params,"to"),branch=single(params,"branch");
  if((first===null)!==(last===null))return reject("Choose both start and end dates");
  const from=first??today,to=last??today;
  if(!calendarDay(from)||!calendarDay(to)||from>to||to>today)return reject("Invalid dashboard history dates");
  const days=(Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z"))/dayMs+1;
  if(days>maxDays)return reject("Choose a shorter dashboard history range",422);
  if(branch!==null&&!/^[1-9]\d*$/.test(branch))return reject("Invalid branch");
  const branchId=branch===null?null:Number(branch);
  if(branchId!==null&&!Number.isSafeInteger(branchId))return reject("Invalid branch");
  return {from,to,days,branchId};
}

type Actor={staffId:number;role:string};
// Caller must authenticate and enforce the dashboard, billing and customer
// metadata permissions. The returned clause narrows current customer scope;
// it never represents the customer's historical Branch/POP at payment time.
// Even All excludes unmapped, inactive, archived or foreign-mapped clients;
// do not use this narrowed population as total installation receipts.
export async function readDashboardHistoryScope(db:D1Database,actor:Actor,branchId:number|null){
  if(!Number.isSafeInteger(actor.staffId)||actor.staffId<1)return reject("Authentication required",401);
  if(branchId!==null&&(!Number.isSafeInteger(branchId)||branchId<1))return reject("Invalid branch");
  const drift=await db.prepare(`WITH raw AS (
    SELECT branch_id,pop_id FROM staff_branch_scopes WHERE staff_id=?
    UNION ALL SELECT NULL,pop_id FROM staff_direct_pop_scopes WHERE staff_id=?
  ) SELECT 1 FROM raw r WHERE NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=? AND s.branch_id IS r.branch_id AND s.pop_id IS r.pop_id)
  UNION ALL SELECT 1 FROM enterprise_staff_scopes s WHERE s.staff_id=? AND NOT EXISTS(SELECT 1 FROM raw r WHERE r.branch_id IS s.branch_id AND r.pop_id IS s.pop_id) LIMIT 1`)
    .bind(actor.staffId,actor.staffId,actor.staffId,actor.staffId).first();
  if(drift)return reject("Branch scope unavailable",403);
  const unrestricted=await unrestrictedDashboardScope(db,actor);
  const scope=unrestricted?`(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) OR ${STAFF_CUSTOMER_SCOPE_SQL})`:STAFF_CUSTOMER_SCOPE_SQL;
  const args=unrestricted?[actor.staffId,actor.staffId,actor.staffId,actor.staffId]:[actor.staffId];
  const rows=(await db.prepare(`SELECT b.id,b.name FROM branches b
    WHERE EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
      JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
      WHERE c.archived_at IS NULL AND directory_router.branch_id=b.id AND ${scope})
    ORDER BY b.name,b.id LIMIT 501`).bind(...args).all<{id:number;name:string}>()).results;
  if(rows.length>500)return reject("Branch selection unavailable",422);
  if(branchId!==null&&!rows.some(row=>row.id===branchId))return reject("Branch is outside your current scope",403);
  const branch=branchId===null?"":" AND directory_router.branch_id=?";
  const narrowed=`${scope} AND c.archived_at IS NULL AND EXISTS(
    SELECT 1 FROM erp_mikrotik_routers directory_router LEFT JOIN packages p ON p.id=c.package_id
    WHERE ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}${branch}
  )`;
  return {branches:rows,customerSql:narrowed,bindings:branchId===null?args:[...args,branchId]};
}

import {hasPermission,type AuthEnv,type StaffSession} from "./auth.server";
import {cascade} from "./cascade.server";
import {requireBtrcTenant} from "./btrc-reporting.server";
import {sandboxPaymentSql} from "./provider-payment-history.server";

type ReceiptPeriodReady=ReturnType<typeof parseDashboardHistoryFilter>&{
  status:"ready";today:string;branches:{id:number;name:string}[];total:number;transactions:number;
};
export type DashboardReceiptPeriod=ReceiptPeriodReady|{status:"invalid"|"unavailable";today:string;reason:"filters"|"scope"|"read"}|null;

// One bounded selected receipt range, not a historical balance, network
// snapshot or installation-wide receipt total. All = current mapped scope.
export async function readDashboardReceiptPeriod(env:AuthEnv,actor:StaffSession,params:URLSearchParams,now:Date):Promise<DashboardReceiptPeriod>{
  if(!actor||!Number.isSafeInteger(actor.staffId)||actor.staffId<1)return null;
  const required=["dashboard.view","dashboard.finance.view","payments.view","customers.view","network.mikrotik.view"];
  if(!required.every(key=>hasPermission(actor,key)))return null;
  const today=dhakaCalendarDate(now);
  try{
    const rights=await cascade(env,actor);
    if(!required.every(key=>rights.permission(key))||!rights.cards("widget.collections")||
      !["/billing/list","/billing/collections","/customers","/modules/mikrotik"].every(path=>rights.pathLevel(path)>0))return null;
    const tenant=await requireBtrcTenant(env);
    let filter:ReturnType<typeof parseDashboardHistoryFilter>;
    try{filter=parseDashboardHistoryFilter(params,now,31)}catch(error){
      if(error instanceof Response)return {status:"invalid",today,reason:"filters"};
      throw error;
    }
    let scope:Awaited<ReturnType<typeof readDashboardHistoryScope>>;
    try{scope=await readDashboardHistoryScope(env.DB,actor,filter.branchId)}catch(error){
      if(error instanceof Response)return {status:"invalid",today,reason:"scope"};
      throw error;
    }
    const row=await env.DB.prepare(`SELECT COUNT(*) as transactions,
      COALESCE(SUM(p.amount+COALESCE(p.advance_amount,0)),0) as total,
      COALESCE(SUM(CASE WHEN typeof(p.amount) NOT IN ('integer','real') OR typeof(COALESCE(p.advance_amount,0)) NOT IN ('integer','real') THEN 1 ELSE 0 END),0) as invalid
      FROM payments p LEFT JOIN customers c ON c.id=p.customer_id
      WHERE lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
      AND date(p.payment_date,'+6 hours') BETWEEN date(?) AND date(?) AND ${scope.customerSql}
      AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)`)
      .bind(filter.from,filter.to,...scope.bindings,tenant).first<{transactions:number;total:number;invalid:number}>();
    if(!row||!Number.isSafeInteger(row.transactions)||row.transactions<0||!Number.isFinite(row.total)||row.invalid!==0)
      return {status:"unavailable",today,reason:"read"};
    return {status:"ready",today,...filter,branches:scope.branches,total:row.total,transactions:row.transactions};
  }catch{return {status:"unavailable",today,reason:"read"};}
}
