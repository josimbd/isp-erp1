/** Remembers which provider a login address belongs to, as reported by the edge.
 * Runs after the response and never throws, so it cannot delay or break a login. */
export async function noteLoginNetwork(db:D1Database,request:Request){
 try{
  const ip=request.headers.get("CF-Connecting-IP"),cf=request.cf as {asOrganization?:unknown;asn?:unknown}|undefined,provider=typeof cf?.asOrganization==="string"?cf.asOrganization.trim().slice(0,120):"";
  if(!ip||ip.length>64||!provider)return;
  await db.prepare("INSERT INTO login_networks(ip_address,provider,asn) VALUES(?,?,?) ON CONFLICT(ip_address) DO UPDATE SET provider=excluded.provider,asn=excluded.asn,seen_at=datetime('now')")
   .bind(ip,provider,Number.isSafeInteger(cf?.asn)?cf!.asn as number:null).run();
 }catch{console.error("Login provider not recorded");}
}
