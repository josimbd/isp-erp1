// Answers "do we already have service at this place?" from what this ISP has
// on its own map: drawn coverage areas and zones, distribution boxes, and
// active clients. Public callers only ever receive the status and area names.
export type Coverage="covered"|"nearby"|"outside"|"unknown";
export type CoverageResult={coverage:Coverage;area:string|null;distance:number|null;zoneId:number|null;subzoneId:number|null;district:string|null;upazila:string|null;branchId:number|null;popId:number|null};
const COVERED_M=300,NEARBY_M=1500,MAX_ACCURACY_M=1000;
const nothing:CoverageResult={coverage:"unknown",area:null,distance:null,zoneId:null,subzoneId:null,district:null,upazila:null,branchId:null,popId:null};

export function metres(aLat:number,aLng:number,bLat:number,bLng:number){
 const rad=Math.PI/180,x=(bLng-aLng)*rad*Math.cos((aLat+bLat)/2*rad),y=(bLat-aLat)*rad;
 return Math.sqrt(x*x+y*y)*6371000;
}
export function insidePolygon(lat:number,lng:number,points:[number,number][]){
 let inside=false;
 for(let i=0,j=points.length-1;i<points.length;j=i++){
  const [ya,xa]=points[i],[yb,xb]=points[j];
  if((ya>lat)!==(yb>lat)&&lng<(xb-xa)*(lat-ya)/(yb-ya)+xa)inside=!inside;
 }
 return inside;
}
export function polygon(raw:string|null):[number,number][]{
 try{
  let v=JSON.parse(raw||"[]");if(Array.isArray(v)&&Array.isArray(v[0])&&Array.isArray(v[0][0]))v=v[0];
  const points=(v as unknown[]).map(p=>Array.isArray(p)?[Number(p[0]),Number(p[1])]:[Number((p as {lat?:unknown}).lat),Number((p as {lng?:unknown}).lng)]) as [number,number][];
  return points.length>2&&points.every(p=>p.every(Number.isFinite))?points:[];
 }catch{return [];}
}
const optional=async<T>(read:Promise<D1Result<T>>):Promise<T[]>=>{
 try{return (await read).results;}catch(error){if(/no such (table|column)/i.test(String(error)))return [];throw error;}
};
type Point={latitude:number;longitude:number;area:string|null;zone_id:number|null;subzone_id:number|null;district:string|null;upazila:string|null;branch_id:number|null;pop_id:number|null};
type Area={name:string;polygon:string|null;lat:number|null;lng:number|null;radius:number|null};

export async function findCoverage(db:D1Database,lat:number|null,lng:number|null,accuracy:number|null):Promise<CoverageResult>{
 if(lat===null||lng===null||accuracy!==null&&accuracy>MAX_ACCURACY_M)return nothing;
 const dLat=NEARBY_M/111000,dLng=dLat/Math.max(.1,Math.cos(lat*Math.PI/180)),box=[lat-dLat,lat+dLat,lng-dLng,lng+dLng];
 const near=(t:string)=>`${t}.latitude BETWEEN ?1 AND ?2 AND ${t}.longitude BETWEEN ?3 AND ?4`;
 const blank="NULL zone_id,NULL subzone_id,NULL district,NULL upazila";
 const [areas,zones,clients,boxes,splitters]=await Promise.all([
  optional(db.prepare("SELECT name,polygon_coordinates polygon,center_lat lat,center_lng lng,radius_m radius FROM coverage_areas WHERE status='active' LIMIT 500").all<Area>()),
  optional(db.prepare("SELECT name,NULL polygon,center_lat lat,center_lng lng,radius_m radius FROM zones WHERE status='active' AND center_lat IS NOT NULL AND radius_m>0 LIMIT 500").all<Area>()),
  optional(db.prepare(`SELECT c.latitude,c.longitude,z.name area,z.id zone_id,sz.id subzone_id,c.district,c.upazila,router.branch_id,router.pop_id FROM customers c
   LEFT JOIN config_options b ON b.id=c.box_id LEFT JOIN config_options sz ON sz.id=b.parent_id AND sz.category='sub-zone' LEFT JOIN config_options z ON z.id=sz.parent_id AND z.category='zone'
   LEFT JOIN erp_mikrotik_routers router ON router.id=c.mikrotik_router_id AND router.is_active=1
   WHERE c.status='active' AND c.archived_at IS NULL AND ${near("c")} LIMIT 2000`).bind(...box).all<Point>()),
  optional(db.prepare(`SELECT t.latitude,t.longitude,t.area_zone area,${blank},t.branch_id,t.pop_id FROM optical_tj_boxes t WHERE ${near("t")} LIMIT 1000`).bind(...box).all<Point>()),
  optional(db.prepare(`SELECT s.latitude,s.longitude,NULL area,${blank},s.branch_id,s.pop_id FROM nms_splitters s WHERE ${near("s")} LIMIT 1000`).bind(...box).all<Point>())
 ]);
 const ranked=[...clients,...boxes,...splitters].map(p=>({...p,d:metres(lat,lng,p.latitude,p.longitude)})).sort((a,b)=>a.d-b.d),nearest=ranked[0]?.d<=NEARBY_M?ranked[0]:null;
 const local=ranked.filter(p=>p.d<=NEARBY_M);
 const area=[...areas,...zones].find(a=>{
  const points=polygon(a.polygon);
  return points.length?insidePolygon(lat,lng,points):a.lat!==null&&a.lng!==null&&Number(a.radius)>0&&metres(lat,lng,a.lat,a.lng)<=Number(a.radius);
 });
 // Without any map data, "outside" would be a guess.
 if(!area&&!nearest){
  const known=areas.some(a=>polygon(a.polygon).length||Number(a.radius)>0)||zones.length>0||!!await db.prepare("SELECT 1 FROM customers WHERE status='active' AND latitude IS NOT NULL AND latitude<>0 LIMIT 1").first();
  return {...nothing,coverage:known?"outside":"unknown"};
 }
 const zone=local.find(p=>p.zone_id),place=local.find(p=>p.district||p.upazila),office=local.find(p=>p.branch_id||p.pop_id);
 return {coverage:area||nearest!.d<=COVERED_M?"covered":"nearby",area:area?.name??local.find(p=>p.area)?.area??null,distance:nearest?Math.round(nearest.d):null,
  zoneId:zone?.zone_id??null,subzoneId:zone?.subzone_id??null,district:place?.district??null,upazila:place?.upazila??null,branchId:office?.branch_id??null,popId:office?.pop_id??null};
}
export function readLocation(input:{latitude?:unknown;longitude?:unknown;accuracy?:unknown}){
 const n=(v:unknown,limit:number)=>{const x=v===""||v==null?NaN:Number(v);return Number.isFinite(x)&&Math.abs(x)<=limit?x:null;};
 const latitude=n(input.latitude,90),longitude=n(input.longitude,180),accuracy=n(input.accuracy,1e6);
 return latitude===null||longitude===null?{latitude:null,longitude:null,accuracy:null}:{latitude,longitude,accuracy:accuracy===null?null:Math.abs(accuracy)};
}
