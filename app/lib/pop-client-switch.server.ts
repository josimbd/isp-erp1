import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {optional} from "./branch-suite.server";

export type SwitchClient={id:number;version:number;name:string;code:string|null};
/** scope is "pop:ID", or "branch:ID" for clients directly under an own branch. */
export type SwitchCount={scope:string;running:number;stopped:number};

const present="c.archived_at IS NULL AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'";
const refusedByRouter="q.sync_state='failed' AND q.requested_pppoe_username IS NULL";
const scopeSql="CASE WHEN directory_router.pop_id IS NULL THEN 'branch:'||directory_router.branch_id ELSE 'pop:'||pop.id END";
/* Staff set this client ON by hand. A switch restore is not a decision about one client. */
const manualSql=`CASE WHEN s.version IS NOT NULL THEN s.manual WHEN q.desired_state='on' AND q.requested_by_staff_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM customer_connection_control_audit mark WHERE mark.customer_id=c.id AND mark.version=q.version AND mark.action='requested' AND mark.detail LIKE 'branch switch%') THEN 1 ELSE 0 END`;
/* Clients whose line can be turned off now. A client that is already off, unpaid or by hand, is not touched. */
const running=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
 LEFT JOIN pops pop ON pop.id=directory_router.pop_id AND pop.branch_id IS directory_router.branch_id
 LEFT JOIN customer_connection_control q ON q.customer_id=c.id
 LEFT JOIN customer_mikrotik_service_desired old ON old.customer_id=c.id
 LEFT JOIN pop_client_switches s ON s.customer_id=c.id AND s.version=q.version AND q.desired_state='off'
 WHERE ${present} AND lower(trim(COALESCE(c.status,'')))='active' AND lower(trim(COALESCE(c.protocol_type,'')))='pppoe' AND trim(COALESCE(c.username,''))<>''
  AND (q.desired_state='on' OR (q.customer_id IS NULL AND COALESCE(old.desired_enabled,1)=1) OR (s.version IS NOT NULL AND ${refusedByRouter}))`;
/* Clients this switch turned off. A later change by staff or billing has a newer version and wins. */
const stopped=`FROM pop_client_switches s JOIN customers c ON c.id=s.customer_id JOIN customer_connection_control q ON q.customer_id=c.id
 WHERE ${present} AND ((q.desired_state='off' AND q.version=s.version AND q.requested_by_staff_id=s.actor_id) OR (q.desired_state='on' AND s.restored_by IS NOT NULL AND q.version=s.version+1 AND ${refusedByRouter}))`;

/** Null means the database update is not applied yet. */
export async function clientSwitches(db:D1Database){
 return (await optional(db.prepare(`SELECT scope,SUM(running) AS running,SUM(stopped) AS stopped FROM (
  SELECT ${scopeSql} AS scope,1 AS running,0 AS stopped ${running} UNION ALL SELECT s.scope,0,1 ${stopped}) WHERE scope IS NOT NULL GROUP BY scope`).all<SwitchCount>()))?.results??null;
}
/** Records the request and returns its clients. Each line then changes through the normal client ON/OFF service. */
export async function startClientSwitch(db:D1Database,actorId:number,scope:string,turnOn:boolean):Promise<SwitchClient[]>{
 const {results}=await db.prepare(`SELECT c.id,COALESCE(q.version,0) AS version,c.name,c.client_code AS code,${turnOn?"s.version":manualSql} AS mark
  ${turnOn?stopped+" AND s.scope=?":running+" AND "+scopeSql+"=?"} ORDER BY c.id`).bind(scope).all<SwitchClient&{mark:number}>();
 if(!results.length)return [];
 const rows=JSON.stringify(results.map(c=>[c.id,c.version,c.mark])),[kind,id]=scope.split(":");
 await db.batch([
  turnOn?db.prepare(`UPDATE pop_client_switches SET restored_by=?,version=(SELECT json_extract(value,'$[1]') FROM json_each(?) WHERE json_extract(value,'$[0]')=customer_id)
   WHERE scope=? AND EXISTS(SELECT 1 FROM json_each(?) WHERE json_extract(value,'$[0]')=customer_id AND json_extract(value,'$[2]')=version)`).bind(actorId,rows,scope,rows)
  :db.prepare(`INSERT INTO pop_client_switches(customer_id,version,scope,manual,actor_id)
   SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]')+1,?,json_extract(value,'$[2]'),? FROM json_each(?) WHERE 1
   ON CONFLICT(customer_id,version) DO UPDATE SET scope=excluded.scope,manual=excluded.manual,actor_id=excluded.actor_id,restored_by=NULL,created_at=CURRENT_TIMESTAMP`)
   .bind(scope,actorId,rows),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'branches',?,?,?)")
   .bind(actorId,turnOn?"pop.clients.on":"pop.clients.off",kind,id,JSON.stringify({clients:results.length}))
 ]);
 return results.map(({mark:_,...client})=>client);
}
