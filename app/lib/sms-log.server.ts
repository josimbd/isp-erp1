// Use only fixed table identifiers. Legacy customer messages are not a projection.
export async function smsProjectionTable(db:D1Database):Promise<"sms_logs"|"sms_delivery_projection"|null> {
 // Validate the complete projection shape before preparing any projection SQL.
 // The separate canonical table is preferred on installations with legacy logs.
 try {
   const result=await db.prepare(`SELECT m.name FROM sqlite_schema m
    WHERE m.type='table' AND m.name IN ('sms_delivery_projection','sms_logs')
    AND (SELECT count(*) FROM pragma_table_info(m.name)
      WHERE name IN ('tenant_id','source_system_log_id','source','provider','recipient','status','provider_http_status','response_shape','counted','created_at'))=10
    AND (SELECT count(*) FROM pragma_table_info(m.name) WHERE pk>0)=3
    AND (SELECT count(*) FROM pragma_table_info(m.name)
      WHERE (pk=1 AND name='tenant_id') OR (pk=2 AND name='source') OR (pk=3 AND name='source_system_log_id'))=3
    AND NOT EXISTS(SELECT 1 FROM pragma_table_info(m.name) WHERE name IN ('mobile','message'))
    ORDER BY CASE m.name WHEN 'sms_delivery_projection' THEN 0 ELSE 1 END LIMIT 1`).first<{name:string}>();
   return result?.name==="sms_delivery_projection"||result?.name==="sms_logs"?result.name:null;
 } catch {return null;}
}

/**
 * Normalize only the finalized authoritative SMS audit record. No raw message,
 * transport credential, retry envelope or unmasked recipient is copied.
 * An unavailable optional projection must never cause a repeat provider call.
 */
export async function projectSmsLog(db:D1Database,tenant:string,id:unknown,source:"manual"|"automatic_api"):Promise<boolean>{
 if(tenant!=="owner_standalone"||typeof id!=="number"||!Number.isSafeInteger(id)||id<1)return false;
 const category=source==="manual"?"sms":"sms-auto-diagnostic";
 try{
   const projection=await smsProjectionTable(db);
   if(!projection)return false;
   const result=await db.prepare(`INSERT INTO ${projection}(tenant_id,source_system_log_id,source,provider,recipient,status,provider_http_status,response_shape,counted,created_at)
   SELECT ?,id,?,
    CASE WHEN typeof(json_extract(doc,'$.provider'))='text' AND length(json_extract(doc,'$.provider')) BETWEEN 1 AND 64 AND json_extract(doc,'$.provider') NOT GLOB '*[^a-z0-9_-]*' THEN json_extract(doc,'$.provider') END,
    CASE WHEN length(json_extract(doc,'$.phone'))=7 AND json_extract(doc,'$.phone') GLOB '[*][*][*][0-9][0-9][0-9][0-9]' THEN json_extract(doc,'$.phone') END,
    CASE WHEN json_extract(doc,'$.status') IN ('sending','accepted','rejected','unknown','skipped_off','invalid','failed','submitted','sent','delivered','not_configured') THEN json_extract(doc,'$.status') ELSE 'unknown' END,
    CASE WHEN typeof(json_extract(doc,'$.provider_http_status'))='integer' AND json_extract(doc,'$.provider_http_status') BETWEEN 100 AND 599 THEN json_extract(doc,'$.provider_http_status') END,
    CASE WHEN json_extract(doc,'$.provider_response_shape') IN ('json_object','json_array','other') THEN json_extract(doc,'$.provider_response_shape') END,
    CASE WHEN ?='manual' AND json_extract(doc,'$.transport') IN ('vault','validation') THEN 1 ELSE 0 END,created_at
   FROM (SELECT id,created_at,CASE WHEN json_valid(message) THEN message ELSE '{}' END doc FROM system_logs WHERE id=? AND category=?)
   WHERE (?='manual' AND (json_extract(doc,'$.tenant') IS NULL OR json_extract(doc,'$.tenant')=?)) OR (?='automatic_api' AND json_extract(doc,'$.tenant')=?)
   ON CONFLICT(tenant_id,source,source_system_log_id) DO UPDATE SET provider=excluded.provider,recipient=excluded.recipient,status=excluded.status,provider_http_status=excluded.provider_http_status,response_shape=excluded.response_shape,counted=excluded.counted`)
    .bind(tenant,source,source,id,category,source,tenant,source,tenant).run();
   return Number(result.meta.changes)>0;
 }catch{return false;}
}
