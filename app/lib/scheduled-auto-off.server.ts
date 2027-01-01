import { customerGraceSql } from "./customer-grace";
import { addUtcCalendarDays, dhakaCalendarDate, remainingBalance } from "./daily-billing-preflight";
import { linkedCustomerRouter } from "./customer-connection.server";

// A line restored by the Branch / POP switch follows the normal due rule again, also after a later
// automatic renewal. ON set by hand for one client still wins.
const switchedByBranch=(control:string)=>`EXISTS(SELECT 1 FROM customer_connection_control_audit mark
  WHERE mark.customer_id=${control}.customer_id AND mark.action='requested' AND mark.detail LIKE 'branch switch%'
    AND (mark.version=${control}.version OR ${control}.requested_by_staff_id IS NULL))`;
// A synced ON with no staff actor came from payment renewal or a portal promise.
// It must not exempt the line from the next due cycle. Staff ON keeps winning,
// and an active portal promise is closed by its own expiry worker.
const automaticOn=(control:string,portal:boolean)=>`(${control}.desired_state='on' AND ${control}.requested_by_staff_id IS NULL
  AND ${control}.sync_state='synced' AND ${control}.last_synced_state='on'${portal?`
  AND NOT EXISTS(SELECT 1 FROM expired_portal_requests promise
    WHERE promise.customer_id=${control}.customer_id AND promise.kind='grace' AND promise.state='active')`:""})`;
type Candidate = {id:number;username:string;router_id:number};
type Enqueue = (db:D1Database,routerId:number,customerId:number)=>Promise<void>;
export type ScheduledAutoOffResult = {
  enabled:boolean; eligible:number; queued:number; skipped:number; errors:number;
  scheduled_time:string; date_dhaka:string;
};

/**
 * A separate, administrator-opt-in PPPoE OFF queue. Do not mutate billing,
 * customer lifecycle, invoices, payments, or router secrets.
 *
 * The cron arrives every 5 minutes; we process bounded batches for the first
 * 60 minutes from the selected Dhaka time, without a second Cron trigger.
 * Pending/acknowledged operator overrides ALWAYS win, and rows inserted by
 * this worker carry a NULL staff actor in the existing audit trigger.
 */
export async function runScheduledAutoOff(db:D1Database,when:Date,enqueue:Enqueue):Promise<ScheduledAutoOffResult> {
  const rows=await db.prepare(
    "SELECT key,value FROM settings WHERE key IN ('auto_off_enabled','auto_off_time_dhaka','auto_off_grace_days')"
  ).all<{key:string;value:string}>();
  const settings=Object.fromEntries((rows.results||[]).map(row=>[row.key,row.value]));
  const date=dhakaCalendarDate(when);
  const scheduled=String(settings.auto_off_time_dhaka||"00:05");
  const enabled=settings.auto_off_enabled==="true";
  const result:ScheduledAutoOffResult={enabled,eligible:0,queued:0,skipped:0,errors:0,scheduled_time:scheduled,date_dhaka:date};
  if(!enabled||!(/^(?:[01]\d|2[0-3]):(?:00|05|10|15|20|25|30|35|40|45|50|55)$/.test(scheduled)))return result;
  const parts=new Intl.DateTimeFormat("en-GB",{
    timeZone:"Asia/Dhaka",hour:"2-digit",minute:"2-digit",hourCycle:"h23"
  }).formatToParts(when);
  const part=(key:string)=>Number(parts.find(p=>p.type===key)?.value||0);
  const currentMinutes=part("hour")*60+part("minute");
  const [hours,minutes]=scheduled.split(":").map(Number);
  const scheduledMinutes=hours*60+minutes;
  const after=(currentMinutes-scheduledMinutes+1440)%1440;
  // One hour window allows up to 12 batches of 200 customers in large ISPs.
  if(after>55||currentMinutes%5!==0)return result;
  const grace=Number(settings.auto_off_grace_days);
  const graceDays=Number.isSafeInteger(grace)&&grace>=0&&grace<=90?grace:7;
  const cutoff=addUtcCalendarDays(date,-graceDays);
  const portal=Boolean(await db.prepare("SELECT 1 AS ok FROM sqlite_schema WHERE type='table' AND name='expired_portal_requests'").first());
  // Reuse the exact eligibility test in the final write. A new expiry,
  // payment or operator override can arrive while router mapping is read.
  const eligible=`FROM customers c
    JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
      AND r.is_active=1 AND r.connection_mode='router_agent'
    JOIN mikrotik_router_agent_tokens t ON t.router_id=r.id AND t.is_active=1
    LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
    LEFT JOIN customer_mikrotik_service_desired old ON old.customer_id=c.id
    WHERE c.archived_at IS NULL
      AND lower(trim(coalesce(c.status,'')))='active'
      AND lower(trim(coalesce(c.billing_status,'')))='active'
      AND lower(trim(coalesce(c.protocol_type,'')))='pppoe'
      AND coalesce(c.is_vip,0)=0
      AND (ctrl.customer_id IS NULL OR (ctrl.requested_by_staff_id IS NULL AND ctrl.desired_state='off' AND ctrl.sync_state='failed' AND ctrl.requested_pppoe_username IS NULL AND ctrl.last_error='Auto OFF cancelled: no longer eligible')
        OR (ctrl.desired_state='on' AND ${switchedByBranch("ctrl")}) OR ${automaticOn("ctrl",portal)})
      AND COALESCE(${customerGraceSql},'')<?
      AND coalesce(old.manual_override,0)=0
      AND coalesce(old.desired_enabled,1)=1
      AND length(trim(coalesce(c.username,'')))>0
      AND substr(coalesce(c.expire_date,''),1,10) BETWEEN '2000-01-01' AND ?
      AND NOT EXISTS(
        SELECT 1 FROM customers duplicate
        WHERE duplicate.id<>c.id AND duplicate.archived_at IS NULL
          AND lower(trim(duplicate.username))=lower(trim(c.username))
      )
      AND EXISTS(
        SELECT 1 FROM invoices i WHERE i.customer_id=c.id
          AND i.archived_at IS NULL AND i.status IN ('unpaid','overdue','partial')
          AND substr(coalesce(i.due_date,''),1,10)<?
          AND ${remainingBalance}>0
      )`;
  const candidates=await db.prepare(`
    SELECT c.id,trim(c.username) AS username,r.id AS router_id ${eligible}
    ORDER BY c.expire_date,c.id LIMIT 200
  `).bind(date,cutoff,date).all<Candidate>();
  result.eligible=(candidates.results||[]).length;
  for(const customer of candidates.results||[]){
    try {
      // Verify device, package and customer router mappings remain unambiguous.
      const mapping=await linkedCustomerRouter(db,customer.id);
      if(!mapping||Number(mapping.router_id)!==Number(customer.router_id)){result.skipped++;continue;}
      const saved=await db.prepare(`
        INSERT OR IGNORE INTO customer_connection_control
          (customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id)
        SELECT c.id,'off','pending',1,trim(c.username),NULL ${eligible}
          AND c.id=? AND trim(c.username)=? AND r.id=?
          AND EXISTS(SELECT 1 FROM settings WHERE key='auto_off_enabled' AND value='true')
        ON CONFLICT(customer_id) DO UPDATE SET desired_state='off',requested_by_staff_id=NULL,version=version+1,requested_pppoe_username=excluded.requested_pppoe_username,
          sync_state='pending',retry_count=0,next_retry_at=NULL,last_error=NULL,requested_at=datetime('now')
        WHERE (requested_by_staff_id IS NULL AND desired_state='off' AND sync_state='failed' AND requested_pppoe_username IS NULL
          AND last_error='Auto OFF cancelled: no longer eligible') OR (desired_state='on' AND ${switchedByBranch("customer_connection_control")})
          OR ${automaticOn("customer_connection_control",portal)}
      `).bind(date,cutoff,date,customer.id,customer.username,customer.router_id).run();
      if(Number(saved.meta?.changes)!==1){result.skipped++;continue;}
      // Use the same versioned Router Agent command as the manual ON/OFF switch.
      await enqueue(db,customer.router_id,customer.id);
      result.queued++;
    }catch(error){
      result.errors++;
      console.error("Scheduled PPPoE OFF queue failed",{
        customerId:customer.id,message:error instanceof Error?error.message:String(error)
      });
    }
  }
  if(result.queued||result.errors) {
    await db.prepare(
      "INSERT INTO system_logs(level,category,message,entity_type) VALUES('info','billing',?,'automatic_activity')"
    ).bind("Automatic PPPoE OFF "+date+" "+scheduled+": queued "+result.queued+", skipped "+result.skipped+", errors "+result.errors).run();
  }
  return result;
}
