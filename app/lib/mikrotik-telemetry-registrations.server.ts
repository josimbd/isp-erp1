import {collectionKeyPrefix,collectionPreset,type CollectionPolicy} from "./mikrotik-collection.server";
import {routerConfigStamp} from "./router-connection-evidence.server";
export type TelemetryRegistration = {
  id: number;
  name: string;
  is_active: number;
  mikrotik_router_id: number | null;
  last_seen_at: string | null;
  telemetry_online: number;
};

export async function listTelemetryRegistrations(db: D1Database, role: string, standaloneOnly = false): Promise<TelemetryRegistration[]> {
  // A standalone registration has no Branch/POP owner. Only administrators see it.
  if (role !== "admin" && role !== "super_admin") return [];
  const { results } = await db.prepare(`SELECT r.id,r.name,CASE WHEN r.is_active=1 AND (r.mikrotik_router_id IS NULL OR m.is_active=1) THEN 1 ELSE 0 END AS is_active,r.mikrotik_router_id,
    COALESCE(c.last_seen_at,r.last_seen_at) AS last_seen_at,
    CASE WHEN r.is_active=1 AND (r.mikrotik_router_id IS NULL OR m.is_active=1) AND COALESCE(c.last_seen_at,r.last_seen_at)>=datetime('now','-120 seconds') THEN 1 ELSE 0 END AS telemetry_online
    FROM network_ingest_routers r LEFT JOIN network_ingest_credentials c ON c.router_id=r.id LEFT JOIN erp_mikrotik_routers m ON m.id=r.mikrotik_router_id
    ${standaloneOnly ? "WHERE r.mikrotik_router_id IS NULL" : ""}
    ORDER BY is_active DESC,r.name,r.id`).all<TelemetryRegistration>();
  return results;
}

// Create both identities in one D1 transaction. An older unassigned registration
// can only be placed by an administrator who selects that registration explicitly.
export async function registerScopedHttpsRouter(db: D1Database, session: {staffId: number; role: string},
  name: string, branchId: number, popId: number | null, registrationId: number | null, collect: boolean | CollectionPolicy = true): Promise<Response> {
  const admin = session.role === "admin" || session.role === "super_admin";
  if (registrationId !== null && !admin) return Response.json({success:false,error:"Administrator permission required."},{status:403});
  const host = "router-agent-" + crypto.randomUUID() + ".invalid";
  const inputs = [name, branchId, popId, registrationId, session.staffId, admin ? 1 : 0, host];
  const context = `WITH request(name,branch,pop,registration,staff,admin,host) AS (VALUES(?,?,?,?,?,?,?)),
    location AS (SELECT q.* FROM request q JOIN branches b ON b.id=q.branch AND b.status='active'
      WHERE (q.pop IS NULL OR EXISTS (SELECT 1 FROM pops p WHERE p.id=q.pop AND p.branch_id=b.id AND p.status='active'))
      AND (q.admin=1 OR EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=q.staff AND s.branch_id=b.id
        AND (s.pop_id IS NULL OR s.pop_id=q.pop)))),
    named AS (SELECT r.* FROM erp_mikrotik_routers r JOIN location q ON r.branch_id=q.branch
      AND r.pop_id IS q.pop AND lower(trim(r.name))=lower(q.name)) `;
  const prepare = (sql: string) => db.prepare(context + sql).bind(...inputs);
  const clock=await routerConfigStamp(db);
  const results = await db.batch([
    prepare("SELECT 1 AS allowed FROM location"),
    prepare(`INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,connection_mode,branch_id,pop_id${clock.column})
      SELECT q.name,q.host,0,'router-agent','','router_agent',q.branch,q.pop${clock.value} FROM location q
      WHERE NOT EXISTS (SELECT 1 FROM named)
      AND (q.registration IS NULL OR EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.id=q.registration
        AND t.is_active=1 AND t.mikrotik_router_id IS NULL AND lower(trim(t.name))=lower(q.name)))
      AND NOT EXISTS(SELECT 1 FROM network_ingest_routers t WHERE t.is_active=1 AND t.mikrotik_router_id IS NULL
        AND lower(trim(t.name))=lower(q.name) AND t.id IS NOT q.registration)`),
    registrationId === null
      ? prepare(`INSERT INTO network_ingest_routers(name,mikrotik_router_id,created_by)
          SELECT q.name,r.id,q.staff FROM location q JOIN named r ON r.host=q.host`)
      : prepare(`UPDATE network_ingest_routers SET mikrotik_router_id=(SELECT r.id FROM named r JOIN location q ON r.host=q.host)
          WHERE id=(SELECT registration FROM location) AND is_active=1 AND mikrotik_router_id IS NULL
          AND EXISTS(SELECT 1 FROM named r JOIN location q ON r.host=q.host)`),
    db.prepare(context+`INSERT OR IGNORE INTO settings(key,value)
      SELECT ?||r.id,? FROM named r JOIN location q ON r.host=q.host WHERE q.registration IS NULL`)
      .bind(...inputs,collectionKeyPrefix+"inventory.",JSON.stringify(typeof collect==="boolean"?collectionPreset(collect):collect)),
    prepare(`SELECT t.id,t.name,t.is_active,t.last_seen_at,t.mikrotik_router_id FROM named r
      JOIN network_ingest_routers t ON t.mikrotik_router_id=r.id JOIN location q
      WHERE r.is_active=1 AND t.is_active=1 AND (q.registration IS NULL OR q.registration=t.id)
      AND (SELECT count(*) FROM named)=1`)
  ]);
  if (!results[0].results?.length) return Response.json({success:false,error:"Select an active location in your assigned Branch/POP."},{status:403});
  const router = results[4].results?.[0];
  if (!router) return Response.json({success:false,error:"An existing registration needs review. Select the saved router in HTTPS setup to confirm its identity."},{status:409});
  return Response.json({success:true,router,already_registered:results[1].meta.changes===0},{headers:{"Cache-Control":"no-store"}});
}
