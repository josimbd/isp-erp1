import {optional} from "./branch-suite.server";

/** Deleted POPs keep their row, so old bills and ledgers still have an owner. */
export async function archivedPops(db:D1Database){
 const rows=(await optional(db.prepare("SELECT id,pop_code FROM pops WHERE archived_at IS NOT NULL").all<{id:number;pop_code:string}>()))?.results??[];
 return {ids:new Set(rows.map(x=>Number(x.id))),codes:rows.map(x=>x.pop_code)};
}
export const isArchivedPop=async(db:D1Database,id:number)=>!!await optional(db.prepare("SELECT 1 FROM pops WHERE id=? AND archived_at IS NOT NULL").bind(id).first());

// Each check is true while the POP still owns something. ?1 is the POP id.
const blockers:[string,string][]=[
 ["EXISTS(SELECT 1 FROM erp_mikrotik_routers WHERE pop_id=?1)","Move this POP's routers and clients to another POP first."],
 ["EXISTS(SELECT 1 FROM network_devices WHERE pop_id=?1)","Move this POP's OLT and switch devices to another POP first."],
 ["EXISTS(SELECT 1 FROM pop_parents l JOIN pops child ON child.id=l.pop_id WHERE l.parent_pop_id=?1 AND child.archived_at IS NULL)","This POP has a Sub-POP. Move or delete the Sub-POP first."],
 ["EXISTS(SELECT 1 FROM reseller_wallets w JOIN reseller_wallet_entries e ON e.wallet_id=w.id WHERE w.scope='pop:'||CAST(?1 AS INTEGER) GROUP BY w.id HAVING SUM(e.delta_minor)<>0)","This POP still has a wallet balance or due. Settle it first."],
 ["EXISTS(SELECT 1 FROM finance_accounts a JOIN finance_ledger_entries l ON l.account_id=a.id WHERE a.pop_id=?1 GROUP BY a.id HAVING ABS(SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END))>=0.005)","This POP still has cash in its account. Transfer it first."]
];
export async function archivePop(db:D1Database,actorId:number,id:number){
 const pop=await db.prepare("SELECT name,pop_code FROM pops WHERE id=? AND archived_at IS NULL").bind(id).first<{name:string;pop_code:string}>();
 if(!pop)throw new Response("POP not found.",{status:404});
 const checks:string[]=[];
 for(const [check,message] of blockers){
  const row=await optional(db.prepare(`SELECT ${check} AS used`).bind(id).first<{used:number}>());
  if(row?.used)throw new Response(message,{status:409});
  if(row)checks.push("NOT "+check);
 }
 const gone="EXISTS(SELECT 1 FROM pops WHERE id=? AND archived_at IS NOT NULL)";
 // The same checks run inside the write, so a router or payment added meanwhile stops it.
 const [changed]=await db.batch([
  db.prepare(`UPDATE pops SET archived_at=datetime('now'),status='inactive',updated_at=strftime('%Y-%m-%d %H:%M:%f','now') WHERE id=?1 AND archived_at IS NULL${checks.map(x=>" AND "+x).join("")}`).bind(id),
  db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'pop.delete','branches','pop',?,? WHERE changes()=1").bind(actorId,String(id),JSON.stringify(pop)),
  // Close logins that see only this POP. Staff with other areas keep theirs.
  db.prepare(`INSERT INTO hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms,changed_by)
   SELECT s.id,0,?,? FROM staff s WHERE s.role NOT IN ('admin','super_admin') AND EXISTS(SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id AND e.pop_id=?)
    AND (SELECT COUNT(*) FROM enterprise_staff_scopes o WHERE o.staff_id=s.id)=1 AND ${gone}
   ON CONFLICT(staff_id) DO UPDATE SET login_enabled=0,revoked_after_ms=MAX(revoked_after_ms,excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')`).bind(Date.now(),actorId,id,id)
 ]);
 if(!changed.meta.changes)throw new Response("POP changed. Refresh and review.",{status:409});
}
