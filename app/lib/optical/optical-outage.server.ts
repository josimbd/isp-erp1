import { opticalFail,cleanText,enumValue,opticalBox,loadOpticalEntityScope,type OpticalScope } from "./optical-identity.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../customer-branch-scope.server";
import { VERIFIED_CUSTOMER_ONU_SQL } from "../verified-customer-onu.server";
export async function outageImpact(s:OpticalScope,kindRaw:unknown,idRaw:unknown){
 const kind=enumValue(kindRaw,["tj","splitter","output"] as const,"entity type"),entity=cleanText(idRaw,"entity",200)!;
 let candidates:{id:string;olt_id:string;pon_port:string}[];
 if(kind==="tj"){
  await opticalBox(s,entity);
  const rows=await s.db.prepare("SELECT id,olt_id,pon_port FROM optical_splitters WHERE tenant_id=? AND tj_box_id=?").bind(s.tenant,entity).all<{id:string;olt_id:string;pon_port:string}>();
  candidates=[];
  for(const z of rows.results){try{await loadOpticalEntityScope(s,"optical_splitters",z.id);candidates.push(z);}catch(e){if(!(e instanceof Response)||![403,404].includes(e.status))throw e;}}
 }else{
  const table=kind==="splitter"?"optical_splitters":"optical_splitter_outputs";
  const {port}=await loadOpticalEntityScope(s,table,entity);candidates=[{id:entity,olt_id:port.olt_id,pon_port:port.pon_port}];
 }
 const roots=candidates.map(c=>c.id);if(!roots.length)return {success:true,affected:[],mapped_count:0,unresolved_count:0,note:"No authorized mapped branches"};
 const rows=await s.db.prepare(`WITH RECURSIVE scope_ports(id) AS (
  SELECT o.id FROM optical_splitter_outputs o WHERE o.tenant_id=? AND ((?='output' AND o.id IN(SELECT value FROM json_each(?))) OR (?<>'output' AND o.splitter_id IN(SELECT value FROM json_each(?))))
  UNION SELECT child.id FROM scope_ports p JOIN optical_splitter_outputs parent ON parent.id=p.id AND parent.tenant_id=? AND parent.allocation_type='CHILD_SPLITTER'
   JOIN optical_splitter_outputs child ON child.tenant_id=parent.tenant_id AND child.splitter_id=parent.allocated_id
 )
 SELECT DISTINCT u.id,u.olt_id,u.pon_port,u.source_namespace,u.source_record_id,u.onu_mac_or_sn,u.onu_status,u.matched_client_id,u.matched_pppoe_username
 FROM scope_ports p JOIN optical_splitter_outputs o ON o.id=p.id AND o.tenant_id=? AND o.allocation_type='CLIENT_ONU'
 JOIN optical_unassigned_pool u ON u.tenant_id=o.tenant_id AND u.id=o.allocated_id
 ORDER BY u.id LIMIT 10001`).bind(s.tenant,kind,JSON.stringify(roots),kind,JSON.stringify(roots),s.tenant,s.tenant).all<{id:string;olt_id:string;pon_port:string;source_namespace:string;source_record_id:string;onu_mac_or_sn:string;onu_status:string|null;matched_client_id:string|null;matched_pppoe_username:string|null}>();
 if(rows.results.length>10000)opticalFail("Impact list exceeds response; select a smaller branch.",413);
 const affected=[];let unresolved=0;
 for(const u of rows.results){
  // Re-verify existing customer mapping; a stored old/ambiguous match cannot
  // authorize phone or PPPoE disclosure. Modern source without verified alias
  // stays anonymous even if a label contains a subscriber name.
  let c:{id:number;name:string;username:string;phone:string|null}|null=null;
  if(s.canCustomers&&u.source_namespace==="nms_olt_onus"&&/^\d+$/.test(u.source_record_id)&&u.matched_client_id&&u.matched_pppoe_username){
   c=await s.db.prepare(`SELECT c.id,c.name,c.username,c.phone AS phone
    FROM nms_olt_onus o JOIN nms_onu_pppoe_mappings m ON m.onu_id=o.id JOIN customers c ON c.id=m.customer_id
    LEFT JOIN packages p ON p.id=c.package_id JOIN erp_mikrotik_routers r ON r.id=COALESCE(c.mikrotik_router_id,p.mikrotik_router_id)
    JOIN network_devices d ON d.id=o.olt_device_id JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?
    WHERE o.id=? AND CAST(c.id AS TEXT)=? AND lower(trim(c.username))=lower(trim(?))
     AND NOT EXISTS(SELECT 1 FROM network_workspace_devices w WHERE w.device_id=d.id AND w.tenant_id<>?)
     AND ${VERIFIED_CUSTOMER_ONU_SQL} AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) LIMIT 1`)
    .bind(s.tenant,Number(u.source_record_id),u.matched_client_id,u.matched_pppoe_username,s.tenant,Number(s.access.head),s.actor.staffId,Number(s.access.head),s.actor.staffId).first<{id:number;name:string;username:string;phone:string|null}>().catch(()=>null);
  }
  if(!c)unresolved++;
  affected.push({onu_pool_id:u.id,onu_mac_or_sn:u.onu_mac_or_sn,onu_status:u.onu_status,matched_client_id:c?String(c.id):null,matched_pppoe_username:c?.username??null,name:c?.name??null,phone:c?.phone??null});
 }
 return {success:true,affected,mapped_count:affected.length,unresolved_count:unresolved,note:"Mapped dependency impact only; no actual SMS/WhatsApp sent."};
}
