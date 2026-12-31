import {hasPermission,type StaffSession} from "./auth.server";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";
import {canManageFeatures,enterpriseFeatures,featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {routerOverview} from "./package-network.server";
import {readHardwareHealth,healthCounts} from "./olt-network-health.server";
import {readCollectorControl} from "./collector-policy.server";
import {deviceOverrides} from "./device-visibility.server";
import {failureKey,type FailureSource} from "./overview-failures.server";
import {sandboxPaymentSql,invoiceReportingDueSql} from "./provider-payment-history.server";

export type Counts={online:number;offline:number;stale:number;unknown:number};
type State=keyof Counts;
function group(states:State[]):Counts{
 const counts={online:0,offline:0,stale:0,unknown:0};
 for(const state of states)counts[state]++;
 return counts;
}
// Customer, invoice and NMS tables belong to the isolated installation D1.
// Shared-format tables additionally require the verified server-side tenant key.
export async function readCentralOverview(env:PaymentPolicyEnv,actor:StaffSession,hardwareOlt?:Counts|null){
 if(!hasPermission(actor,"dashboard.view")||!["super_admin","admin"].includes(actor.role))return null;
 const tenant=await installationTenant(env);
 if(!await canManageFeatures(env,actor)||!await unrestrictedDashboardScope(env.DB,actor))return null;
 const on=new Set((await enterpriseFeatures(env)).filter(x=>x.enabled).map(x=>x.id));
 if(!on.has("central_overview"))return null;
 const db=env.DB,perm=(key:string)=>hasPermission(actor,key);
 const read=<T>(sql:string,...args:(string|number)[])=>db.prepare(sql).bind(...args).first<T>().catch(()=>null);
 const wantsNetwork=perm("network.view")||perm("network.mikrotik.view")||perm("network.olt.view")||perm("network.nms.view");
 const disabled=wantsNetwork?await deviceOverrides(db,tenant,actor.role).catch(()=>null):null;
 const showFamily=(id:string)=>disabled!==null&&!disabled.includes("family."+id);
 const routers=on.has("mikrotik_workspace")&&perm("network.mikrotik.view")&&showFamily("mikrotik");
 const olts=on.has("network_device_workspace")&&perm("network.olt.view")&&showFamily("olt");
 const control=on.has("network_device_workspace")&&perm("network.view")&&showFamily("collector")?await readCollectorControl(db).catch(()=>null):null;
 const queryHealth=(source:string,...args:(number|string)[])=>read<Counts>("WITH observations AS ("+source+") SELECT count(CASE WHEN state='online' THEN 1 END) online,count(CASE WHEN state='offline' THEN 1 END) offline,count(CASE WHEN state='stale' THEN 1 END) stale,count(CASE WHEN state='unknown' THEN 1 END) unknown FROM observations",...args);
 const [customers,cash,debt,routerRows,olt,collector,spikes]=await Promise.all([
  perm("customers.view")?read<{total:number;active:number;expired:number}>(`SELECT count(*) total,count(CASE WHEN lower(trim(status))='active' THEN 1 END) active,
   count(CASE WHEN lower(trim(status))='expired' OR date(expire_date)<date('now','+6 hours') THEN 1 END) expired FROM customers WHERE archived_at IS NULL`):undefined,
  perm("billing.view")?read<{today:number;month:number;advance:number}>(`SELECT coalesce(sum(CASE WHEN date(payment_date,'+6 hours')=date('now','+6 hours') THEN amount+coalesce(advance_amount,0) END),0) today,coalesce(sum(amount+coalesce(advance_amount,0)),0) month,
   coalesce(sum(p.advance_amount),0) advance
   FROM payments p WHERE lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")} AND datetime(p.payment_date)>=datetime('now','+6 hours','start of month','-6 hours') AND datetime(p.payment_date)<=datetime('now')`):undefined,
  perm("billing.view")?read<{amount:number}>(`SELECT coalesce(sum(${invoiceReportingDueSql("i")}),0) amount FROM invoices i JOIN customers c ON c.id=i.customer_id
   WHERE i.archived_at IS NULL AND c.archived_at IS NULL AND lower(i.status) IN ('paid','unpaid','partial','overdue')`):undefined,
  routers?routerOverview(db,actor,tenant).catch(()=>null):undefined,
  olts?(hardwareOlt===undefined?readHardwareHealth(env,actor,perm).then(v=>v.view.olt?healthCounts(v.devices,"olt"):null).catch(()=>null):Promise.resolve(hardwareOlt)):undefined,
  control?.enabled&&control.valid?queryHealth(`SELECT CASE WHEN julianday(last_seen_at) IS NULL OR julianday(last_seen_at)>julianday('now') THEN 'unknown' WHEN julianday(last_seen_at)<julianday('now',?) THEN 'offline' ELSE 'online' END state FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL`,"-"+control.offline_after_seconds+" seconds",tenant):undefined,
  olts&&perm("network.nms.view")?read<{total:number}>(`SELECT count(*) total FROM nms_alert_events e WHERE e.entity_kind='support_pon' AND e.resolved_at IS NULL AND EXISTS(SELECT 1 FROM support_pon_incidents s WHERE s.tenant_id=? AND s.olt_id=e.device_id AND s.pon_key=e.entity_key)`,tenant):undefined
 ]);
 const last=async(source:FailureSource)=>{
  const row=await read<{stamp:number|null}>("SELECT MAX(CAST(value AS INTEGER)) stamp FROM settings WHERE key=? AND CAST(value AS INTEGER) BETWEEN ? AND ?",failureKey(tenant,source),Date.now()-86400000,Date.now());
  return row?{stamp:row.stamp}:null;
 };
 const [paybill,preflight,monthly]=await Promise.all([perm("payments.settlement.settings")?last("paybill"):undefined,perm("billing.view")?last("daily-preflight"):undefined,perm("billing.view")?last("monthly-billing"):undefined]);
 if([customers,cash,debt,routerRows,olt,collector,spikes,paybill,preflight,monthly].every(v=>v===undefined))return null;
 const billingStatuses=perm("customers.view")&&perm("billing.view")?await db.prepare(`SELECT o.name AS label,lower(coalesce(nullif(o.code,''),o.name)) AS value,coalesce(counts.n,0) AS count
  FROM config_options o LEFT JOIN (SELECT lower(billing_status) AS value,count(*) AS n FROM customers WHERE archived_at IS NULL GROUP BY lower(billing_status)) counts
  ON counts.value=lower(coalesce(nullif(o.code,''),o.name)) WHERE o.category='billing-status' AND o.status='active' ORDER BY o.name`).all<{label:string;value:string;count:number}>().then(r=>r.results).catch(()=>undefined):undefined;
 if(!await featureEnabled(env,"central_overview"))return null;
 return {billingStatuses,asOf:Date.now(),canOpenCollector:control?.enabled&&actor.role==="super_admin",customers,cash,debt,routers:routers?(routerRows?group(routerRows.map(r=>r.state)):null):undefined,
  tunnels:routers&&!disabled!.includes("vpn.workspace")&&!disabled!.includes("mode.tunnel_rest")?(routerRows?group(routerRows.flatMap(r=>r.tunnel?[r.tunnel]:[])):null):undefined,olt,collector,spikes,paybill,preflight,monthly};
}
