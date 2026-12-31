import {CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} from "./db";
import {optional} from "./branch-suite.server";

export type SwitchClient={id:number;version:number;name:string;code:string|null};
type SwitchCount={id:number;running:number;stopped:number};

const present="c.archived_at IS NULL AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'";
const refusedByRouter="q.sync_state='failed' AND q.requested_pppoe_username IS NULL";
/* Clients whose line can be turned off now. A client that is already off, unpaid or by hand, is not touched. */
const running=`FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN erp_mikrotik_routers directory_router ON ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL}
 JOIN pops pop ON pop.id=directory_router.pop_id AND pop.branch_id IS directory_router.branch_id
 LEFT JOIN customer_connection_control q ON q.customer_id=c.id
 LEFT JOIN customer_mikrotik_service_desired old ON old.customer_id=c.id
 LEFT JOIN pop_client_switches s ON s.customer_id=c.id
 WHERE ${present} AND lower(trim(COALESCE(c.status,'')))='active' AND lower(trim(COALESCE(c.protocol_type,'')))='pppoe' AND trim(COALESCE(c.username,''))<>''
  AND (q.desired_state='on' OR (q.customer_id IS NULL AND COALESCE(old.desired_enabled,1)=1) OR (q.desired_state='off' AND q.version=s.version AND ${refusedByRouter}))`;
/* Clients this switch turned off. A later change by staff or billing has a newer version and wins. */
const stopped=`FROM pop_client_switches s JOIN customers c ON c.id=s.customer_id JOIN customer_connection_control q ON q.customer_id=c.id
 WHERE ${present} AND ((q.desired_state='off' AND q.version=s.version) OR (q.desired_state='on' AND q.version=s.version+1 AND ${refusedByRouter}))`;

/** Null means the database update is not applied yet. */
export async function popClientSwitches(db:D1Database){
 return (await optional(db.prepare(`SELECT id,SUM(running) AS running,SUM(stopped) AS stopped FROM (
  SELECT pop.id,1 AS running,0 AS stopped ${running} UNION ALL SELECT s.pop_id,0,1 ${stopped}) GROUP BY id`).all<SwitchCount>()))?.results??null;
}
/** Records the request and returns its clients. Each line then changes through the normal client ON/OFF service. */
export async function startPopSwitch(db:D1Database,actorId:number,popId:number,turnOn:boolean):Promise<SwitchClient[]>{
 const {results:clients}=await db.prepare(`SELECT c.id,COALESCE(q.version,0) AS version,c.name,c.client_code AS code ${turnOn?stopped+" AND s.pop_id=?":running+" AND pop.id=?"} ORDER BY c.id`).bind(popId).all<SwitchClient>();
 if(clients.length)await db.batch([
  ...(turnOn?[]:[db.prepare(`INSERT INTO pop_client_switches(customer_id,pop_id,version,actor_id)
   SELECT json_extract(value,'$[0]'),?,json_extract(value,'$[1]')+1,? FROM json_each(?) WHERE 1
   ON CONFLICT(customer_id) DO UPDATE SET pop_id=excluded.pop_id,version=excluded.version,actor_id=excluded.actor_id,created_at=CURRENT_TIMESTAMP`)
   .bind(popId,actorId,JSON.stringify(clients.map(c=>[c.id,c.version])))]),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'branches','pop',?,?)")
   .bind(actorId,turnOn?"pop.clients.on":"pop.clients.off",String(popId),JSON.stringify({clients:clients.length}))
 ]);
 return clients;
}
