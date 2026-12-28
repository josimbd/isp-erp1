// Shared BTRC subscriber report fields and read-only query helpers.
import {verifiedNetTariffSql} from "./btrc-client-eligibility";
export const PAGE_SIZE = 50;
export const headers = ["client_type","connection_type","client_username","bandwidth_distribution_point","connectivity_type","activation_date","bandwidth_allocation","allocated_ip","division","district","thana","address","client_mobile","client_email","selling_price_bdt_excluding_vat"] as const;
export type Filters = { q:string; clientType:string; connectionType:string; status:string; zone:string; subZone:string; box:string; server:string; ipType:string; month:string; from:string; to:string; page:number };
export const validMonth = (v:string) => !v || /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export function bdMonthWindow(month:string){const [year,m]=month.split("-").map(Number);const offset=6*60*60*1000;const start=new Date(Date.UTC(year,m-1,1)-offset).toISOString();const end=new Date(Date.UTC(year,m,1)-offset).toISOString();return {start,end};}
export const validDate = (v:string) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export function csvCell(value:unknown){let s=String(value??"");if(/^\s*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
export function readFilters(url:URL):Filters {
 const p=url.searchParams;
 const n=(v:string)=>/^\d+$/.test(v)?Number(v):0;
 return {q:(p.get("q")||"").trim().slice(0,100),clientType:(p.get("clientType")||"").slice(0,40),connectionType:(p.get("connectionType")||"").slice(0,40),status:(p.get("status")||"").slice(0,20),zone:(p.get("zone")||"").slice(0,12),subZone:(p.get("subZone")||"").slice(0,12),box:(p.get("box")||"").slice(0,12),server:(p.get("server")||"").slice(0,100),ipType:(p.get("ipType")||"").slice(0,20),month:(p.get("month")||"").slice(0,7),from:(p.get("from")||"").slice(0,10),to:(p.get("to")||"").slice(0,10),page:Math.max(1,Math.min(100000,n(p.get("page")||"1")||1))};
}
export function whereFor(f:Filters){
 const clauses=["c.archived_at IS NULL"], values:unknown[]=[];
 const add=(sql:string,v:unknown)=>{clauses.push(sql);values.push(v);};
 if(f.q){clauses.push("(c.name LIKE ? OR c.client_code LIKE ? OR c.username LIKE ? OR c.mobile_number LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.address LIKE ? OR c.district LIKE ? OR c.upazila LIKE ?)");for(let i=0;i<9;i++)values.push("%"+f.q+"%");}
 if(f.clientType)add("c.client_type=? ",f.clientType);
 if(f.connectionType)add("c.connection_type=? ",f.connectionType);
 if(["active","inactive","left","blocked"].includes(f.status))add("c.status=?",f.status);
 if(f.zone&&/^\d+$/.test(f.zone))add("z.id=?",Number(f.zone));
 if(f.subZone&&/^\d+$/.test(f.subZone))add("sz.id=?",Number(f.subZone));
 if(f.box&&/^\d+$/.test(f.box))add("b.id=?",Number(f.box));
 if(f.server)add("c.server_name=? ",f.server);
 if(f.from&&validDate(f.from))add("date(c.connection_date)>=date(?)",f.from);
 if(f.to&&validDate(f.to))add("date(c.connection_date)<=date(?)",f.to);
 if(f.month&&validMonth(f.month)){const w=bdMonthWindow(f.month);clauses.push("EXISTS(SELECT 1 FROM network_pppoe_sessions ms WHERE ms.customer_id=c.id AND ms.started_at < ? AND COALESCE(ms.ended_at,ms.last_seen_at,ms.started_at) >= ?)");values.push(w.end,w.start);}
 if(f.ipType==="assigned")clauses.push("EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='')");
 if(f.ipType==="unassigned")clauses.push("NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='') AND NOT EXISTS(SELECT 1 FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated')");
 return {sql:" WHERE "+clauses.join(" AND "),values};
}
export const baseSql=` FROM customers c
 LEFT JOIN config_options b ON b.id=c.box_id AND b.category='box'
 LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone'
 LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
 LEFT JOIN packages p ON p.id=c.package_id`;
export const selectSql=`SELECT c.id,c.client_code,c.username,c.name,c.client_type,c.connection_type,c.server_name,c.status,c.connection_date,p.speed_mbps,
 COALESCE((SELECT d.ip_address FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!='' ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),(SELECT a.ip_address FROM ip_address_allocations a WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') AS allocated_ip,
 '' AS division,COALESCE(c.district,'') AS district,COALESCE(c.upazila,'') AS thana,COALESCE(c.address,c.present_address,'') AS address,
 COALESCE(c.mobile_number,c.phone,'') AS mobile,COALESCE(c.email,'') AS email,${verifiedNetTariffSql} AS monthly_bill,
 z.id AS zone_id,z.name AS zone_name,sz.id AS sub_zone_id,sz.name AS sub_zone_name,b.id AS box_id,b.name AS box_name`;
export function toRow(r:any){return [r.client_type||"",r.connection_type||"",r.username||"",r.server_name||r.box_name||r.zone_name||"",r.connectivity_type||"",r.connection_date||"",r.speed_mbps??"",r.allocated_ip||"",r.division||"",r.district||"",r.thana||"",r.address||"",r.mobile||"",r.email||"",r.monthly_bill??""];}
