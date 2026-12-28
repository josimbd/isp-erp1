// Read-only projection of existing BTRC flow OR NAT evidence. Never combine
// those streams as if they were unique connections or infer missing evidence.
export const LOG_HEADERS = ["DateTime","Router IP","User","Protocol","MAC","Src IP","Port","Destination IP","Port","NAT IP","Port"] as const;
export const PAGE_SIZE = 50;
export const EXPORT_LIMIT = 1000;
const fields = ["user","router_ip","mac","source_ip","source_port","destination_ip","destination_port","nat_ip","nat_port","protocol"] as const;
export type LogFilters = {source:"flows"|"nat";from:string;to:string;router_id:string;page:number;start:string;end:string} & Record<typeof fields[number],string>;
const invalid = () => {throw new Error("Invalid filter: choose a valid Bangladesh time range (maximum 24 hours) and valid filter values.");};
function dhaka(value:string) {
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value))return invalid();
  const normalized=value.length===16?value+":00":value;
  const ms=Date.parse(normalized+"+06:00");
  if(!Number.isFinite(ms)||new Date(ms+21600000).toISOString().slice(0,19)!==normalized)return invalid();
  return new Date(ms).toISOString();
}
export function parseLogFilters(params:URLSearchParams):LogFilters {
  const source=params.get("source")||"flows",from=params.get("from")||"",to=params.get("to")||"";
  const router_id=params.get("router_id")||"",page=Number(params.get("page")||1);
  if((source!=="flows"&&source!=="nat")||!Number.isSafeInteger(page)||page<1||page>200|| (router_id&&(!/^[1-9]\d*$/.test(router_id)||!Number.isSafeInteger(Number(router_id)))))return invalid();
  const start=from?dhaka(from):"",end=to?dhaka(to):"";
  if(Boolean(start)!==Boolean(end)||(start&&(end<start||Date.parse(end)-Date.parse(start)>86400000)))return invalid();
  const values=Object.fromEntries(fields.map(key=>[key,(params.get(key)||"").trim()])) as Record<typeof fields[number],string>;
  for(const k of fields){
    if(values[k].length>128||/[\u0000-\u001f\u007f]/.test(values[k]))return invalid();
    if(k.endsWith("_port")&&values[k]&&(!/^\d{1,5}$/.test(values[k])||Number(values[k])>65535))return invalid();
  }
  if(values.mac&&!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(values.mac))return invalid();
  if(values.protocol&&!["tcp","udp","icmp","icmpv6","gre","esp","other"].includes(values.protocol))return invalid();
  return {source,from,to,router_id,page,start,end,...values};
}
export function logQuery(f:LogFilters,admin:boolean,staffId:number,limit:number,offset:number) {
  if(!f.start||!f.end)throw new Error("A bounded time range is required.");
  const flow=f.source==="flows";
  const ts=flow?"x.first_seen_at":"x.mapping_started_at";
  const src=flow?"x.source_ip":"x.private_ip",sp=flow?"x.source_port":"x.private_port";
  const nat=flow?"x.translated_source_ip":"x.public_ip",np=flow?"x.translated_source_port":"x.public_port";
  const table=flow?"network_flow_records":"network_nat_mappings";
  // Only a unique, matching session ID on the same router with matching
  // subscriber/IP and a recorded observation covering the event is eligible.
  // NAS address and caller ID are session evidence, not exporter fields.
  const joined=" LEFT JOIN network_pppoe_sessions s ON s.router_id=x.router_id AND s.session_id=x.session_id AND s.pppoe_username=x.pppoe_username AND s.remote_ip="+src+" AND s.started_at<="+ts+" AND s.last_seen_at>="+ts+" AND (s.ended_at IS NULL OR s.ended_at>="+ts+") ";
  let sql="SELECT x.id,"+ts+" AS event_time,x.router_id,r.name AS router_name,s.nas_ip AS router_ip,x.pppoe_username AS username,x.protocol,s.caller_id AS mac,"+src+" AS source_ip,"+sp+" AS source_port,x.destination_ip,x.destination_port,"+nat+" AS nat_ip,"+np+" AS nat_port FROM "+table+" x JOIN network_ingest_routers r ON r.id=x.router_id "+joined+" WHERE "+ts+">=? AND "+ts+"<=?";
  const values:(string|number)[]=[f.start,f.end];
  if(!admin){sql+=" AND EXISTS(SELECT 1 FROM network_ingest_routers nr JOIN erp_mikrotik_routers mr ON mr.id=nr.mikrotik_router_id JOIN enterprise_staff_scopes sc ON sc.branch_id IS mr.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=mr.pop_id) WHERE nr.id=x.router_id AND sc.staff_id=?)";values.push(staffId);}
  if(f.router_id){sql+=" AND x.router_id=?";values.push(Number(f.router_id));}
  const expressions={user:"x.pppoe_username",router_ip:"s.nas_ip",mac:"upper(s.caller_id)",source_ip:src,source_port:sp,destination_ip:"x.destination_ip",destination_port:"x.destination_port",nat_ip:nat,nat_port:np,protocol:"lower(x.protocol)"};
  for(const k of fields)if(f[k]){sql+=" AND "+expressions[k]+"=?";values.push(k.endsWith("_port")?Number(f[k]):k==="mac"?f[k].toUpperCase():f[k]);}
  sql+=" ORDER BY "+ts+" DESC,x.id DESC LIMIT ? OFFSET ?";
  return {sql,values:[...values,limit,offset]};
}
export type LogRow = {id:number;event_time:string;router_id:number;router_name:string;router_ip:string|null;username:string|null;protocol:string|null;mac:string|null;source_ip:string|null;source_port:number|null;destination_ip:string|null;destination_port:number|null;nat_ip:string|null;nat_port:number|null};
export function rowCells(row:LogRow) {
  const stamp=Date.parse(row.event_time);
  const date=Number.isFinite(stamp)?new Date(stamp+21600000).toISOString().slice(0,19).replace("T"," "):"";
  const mac=row.mac&&/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(row.mac)?row.mac.toUpperCase():"";
  return [date,row.router_ip,row.username,row.protocol?.toUpperCase(),mac,row.source_ip,row.source_port,row.destination_ip,row.destination_port,row.nat_ip,row.nat_port];
}
export function logCsv(rows:LogRow[]){
  const cell=(v:unknown)=>{let s=String(v??"");if(/^[\s]*[=+@-]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  return "\uFEFF"+[LOG_HEADERS,...rows.map(rowCells)].map(line=>line.map(cell).join(",")).join("\r\n");
}
