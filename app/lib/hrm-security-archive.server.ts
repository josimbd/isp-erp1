/**
 * Private, append-only R2 copy of selected employee/security audit metadata.
 * R2 objects are never exposed through public Worker routes. Do not archive
 * passwords, session cookies/tokens, original document files, or raw audit payloads.
 * The D1 manifest is written only after R2 put succeeds.
 */
type Source="staff_login_activity"|"staff_geo_login_events"|"staff_geo_session_checkpoints"|"hrm_attendance_events"|"erp_audit_logs";
const SOURCES:ReadonlyArray<{name:Source;time:string;columns:string}>= [
 {name:"staff_login_activity",time:"created_at",columns:"id,staff_id,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,created_at"},
 {name:"staff_geo_login_events",time:"created_at",columns:"id,staff_id,policy_mode,verdict,decision,latitude,longitude,accuracy_m,nearest_location_id,ip_address,created_at"},
 {name:"staff_geo_session_checkpoints",time:"occurred_at",columns:"id,staff_id,event_type,verdict,latitude,longitude,accuracy_m,nearest_location_id,ip_address,occurred_at"},
 {name:"hrm_attendance_events",time:"occurred_at",columns:"id,staff_id,punch_type,source,latitude,longitude,location_accuracy,processing_status,occurred_at"},
 {name:"erp_audit_logs",time:"created_at",columns:"id,actor_staff_id,action,module,entity_type,entity_id,created_at"}
];
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const utf8=new TextEncoder();
const BATCH=250;
export async function runHrmSecurityArchive(db:D1Database,bucket:R2Bucket|undefined,scheduledAt:Date,encryptedExternalArchive?:(id:string,bytes:Uint8Array)=>Promise<void>){
 if(!bucket)return{ok:false,reason:"Private BACKUPS R2 bucket unavailable",archived:0};
 const yesterdayUtc=new Date(Date.UTC(scheduledAt.getUTCFullYear(),scheduledAt.getUTCMonth(),scheduledAt.getUTCDate())).toISOString().slice(0,10);
 let archived=0;
 const failures:string[]=[];
 for(const source of SOURCES){
  try{
   await db.prepare("INSERT OR IGNORE INTO hrm_security_archive_progress(source,last_id) VALUES(?,0)").bind(source.name).run();
   for(let attempt=0;attempt<2;attempt++){
    const cursor=await db.prepare("SELECT last_id FROM hrm_security_archive_progress WHERE source=?").bind(source.name).first<{last_id:number}>();
    const prev=Number(cursor?.last_id||0);
    const sql=`SELECT ${source.columns} FROM ${source.name} WHERE id>? AND substr(${source.time},1,10)<? ORDER BY id LIMIT ${BATCH}`;
    const rows=(await db.prepare(sql).bind(prev,yesterdayUtc).all<Record<string,unknown>>()).results||[];
    if(!rows.length)break;
    const first=Number(rows[0].id),last=Number(rows[rows.length-1].id);
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<=prev||last<first)throw Error("Invalid archive cursor");
    const text=rows.map(row=>JSON.stringify(row)).join("\n")+"\n";
    const bytes=utf8.encode(text);
    const sha256=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
    const key=`hrm/private-security-history/v1/${source.name}/${String(first).padStart(12,"0")}-${String(last).padStart(12,"0")}.jsonl`;
    const existing=await bucket.head(key);
    if(existing){
     if(existing.customMetadata?.sha256!==sha256)throw Error("Archive object integrity mismatch");
    }else{
     await bucket.put(key,bytes,{httpMetadata:{contentType:"application/x-ndjson"},customMetadata:{sha256,source:source.name,version:"1"}});
    }
    // D1 batch is transactional; cursor advances only with manifest evidence.
    const times=rows.map(x=>String(x[source.time]||"")).filter(Boolean).sort();
    await db.batch([
     db.prepare("INSERT OR IGNORE INTO hrm_security_archive_manifests(source,first_id,last_id,records,r2_key,sha256,earliest_event_time,latest_event_time) VALUES(?,?,?,?,?,?,?,?)")
      .bind(source.name,first,last,rows.length,key,sha256,times[0]||null,times[times.length-1]||null),
     db.prepare("UPDATE hrm_security_archive_progress SET last_id=?,last_archived_at=datetime('now'),updated_at=datetime('now') WHERE source=? AND last_id=?")
      .bind(last,source.name,prev)
    ]);
    if(encryptedExternalArchive)await encryptedExternalArchive("audit-"+sha256.slice(0,58),bytes);
    archived+=rows.length;
   }
  }catch(error){failures.push(source.name+":"+(error instanceof Error?error.message:String(error)));}
 }
 return{ok:failures.length===0,archived,failures};
}
