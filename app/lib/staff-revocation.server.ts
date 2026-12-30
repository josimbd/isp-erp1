// Run inside the same tenant DB batch as the permission change. Both KV
// and D1 sessions already compare their original creation time to this cutoff.
type Target = "staff" | "role" | "branch" | "pop";
const members:Record<Target,string>={
 staff:"SELECT id FROM staff WHERE id=?",
 role:"SELECT staff_id FROM staff_role_assignments WHERE role_id=?",
 branch:"SELECT staff_id FROM enterprise_staff_scopes WHERE branch_id=?",
 pop:"SELECT staff_id FROM enterprise_staff_scopes WHERE pop_id=?"
};

function cutoff(db:D1Database,source:string,actor:number,values:(string|number)[],afterAudit=false){
 return db.prepare(`INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,changed_by)
   SELECT DISTINCT id, MAX(?,CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)), ?
   FROM staff WHERE id IN (${source})${afterAudit?" AND changes()=1":""}
   ON CONFLICT(staff_id) DO UPDATE SET
    revoked_after_ms=MAX(COALESCE(hrm_staff_account_controls.revoked_after_ms,0),excluded.revoked_after_ms),
    changed_by=excluded.changed_by,changed_at=datetime('now')`).bind(Date.now(),actor,...values);
}

export function revokeAccess(db:D1Database,actor:number,kind:Target,id:number){
 return cutoff(db,members[kind],actor,[id]);
}

export function revokePolicyAccess(db:D1Database,actor:number,target:string){
 const match=/^(staff|role|branch|pop):([1-9]\d*)$/.exec(target);
 if(!match||!Number.isSafeInteger(Number(match[2])))throw Error("Invalid access target");
 // The preceding audit insert succeeds only if the policy compare-and-swap won.
 return cutoff(db,members[match[1] as Target],actor,[Number(match[2])],true);
}

export function revokeUiAccess(db:D1Database,actor:number,key:string,retained:string[]){
 return cutoff(db,`SELECT a.staff_id FROM staff_role_assignments a JOIN roles r ON r.id=a.role_id
   WHERE r.is_active=1 AND r.role_key NOT IN (SELECT value FROM json_each(?))
   AND (NOT EXISTS(SELECT 1 FROM erp_ui_capabilities c JOIN permissions p ON p.id=c.permission_id WHERE p.permission_key=?)
     OR EXISTS(SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
       WHERE rp.role_id=r.id AND rp.allowed=1 AND p.permission_key=?))`,actor,[JSON.stringify(retained),key,key]);
}


// Removing a published grant must not revoke unrelated roles when that grant
// never existed. Use the same batch, before removing the actual grant rows.
export function revokeRemovedUiGrants(db:D1Database,actor:number,keys:string[]){
 return cutoff(db, `SELECT a.staff_id FROM staff_role_assignments a
   JOIN roles r ON r.id=a.role_id JOIN role_permissions rp ON rp.role_id=r.id
   JOIN permissions p ON p.id=rp.permission_id WHERE r.is_active=1 AND rp.allowed=1
   AND p.permission_key IN (SELECT value FROM json_each(?))`,actor,[JSON.stringify(keys)]);
}

// The projection includes both branch and direct POP assignments and their
// signed scope IDs. Read the affected staff from that projection in the batch.
export function revokeRemovedScope(db:D1Database,actor:number,scopeId:number){
 return cutoff(db,"SELECT staff_id FROM enterprise_staff_scopes WHERE id=?",actor,[scopeId]);
}
