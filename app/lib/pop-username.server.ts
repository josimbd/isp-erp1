/** The PPPoE prefix of the POP that owns the router. New clients of that POP get it once. */
export async function withPopPrefix(db:D1Database,username:string|null,packageId:number|null,routerId:number|null){
 if(!username)return username;
 try{
  const row=await db.prepare(`SELECT f.username_prefix AS prefix FROM erp_mikrotik_routers r JOIN pop_profiles f ON f.pop_id=r.pop_id
   WHERE r.id=COALESCE(NULLIF(?,0),(SELECT mikrotik_router_id FROM packages WHERE id=?)) AND f.username_prefix IS NOT NULL`).bind(routerId,packageId).first<{prefix:string}>();
  return !row||username.toLowerCase().startsWith(row.prefix.toLowerCase())?username:row.prefix+username;
 }catch(error){if(/no such (table|column)/i.test(String(error)))return username;throw error;}
}
/** Prefix by package, for the hint on the New Client form. */
export async function packagePrefixes(db:D1Database){
 try{return Object.fromEntries((await db.prepare(`SELECT p.id,f.username_prefix AS prefix FROM packages p JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id
  JOIN pop_profiles f ON f.pop_id=r.pop_id WHERE f.username_prefix IS NOT NULL`).all<{id:number;prefix:string}>()).results.map(row=>[row.id,row.prefix]));}
 catch(error){if(/no such (table|column)/i.test(String(error)))return {};throw error;}
}
