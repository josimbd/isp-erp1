export type Slot={key:string,origin:string,tenant:string,account:string|null,company:string|null,email:string|null,requested:number|null,activated:number|null};
export function slotKeys(env:object){
 return Object.keys(env).filter(k=>/^ISP_DEMO_SLOT_[A-Z0-9_]+$/.test(k));
}
export async function slotInfo(db:D1Database,key:string){
 const row=await db.prepare(`SELECT s.origin,s.tenant,s.account,a.company,a.email,u.requested,u.activated FROM isp_demo_slot s
 JOIN tenant_installation_state t ON t.tenant_id=s.tenant
 LEFT JOIN isp_demo_accounts a ON a.id=s.account LEFT JOIN isp_demo_upgrades u ON u.account=s.account
 WHERE s.id=1 AND (SELECT count(*) FROM tenant_installation_state)=1`).first<Omit<Slot,"key">>();
 if(!row)return null;
 const url=new URL(row.origin);
 if(url.protocol!=="https:"||url.origin!==row.origin)return null;
 return {...row,key};
}
export function slotDB(env:object,key:string){
 if(!slotKeys(env).includes(key))throw Error("Unknown installation");
 const bindings=env as Record<string,D1Database>;
 if(bindings[key]===bindings.DB)throw Error("Invalid assignment");
 return bindings[key];
}
export async function slots(env:object){
 const list=await Promise.all(slotKeys(env).map(async key=>{
  try{return await slotInfo(slotDB(env,key),key)}catch{return null}
 }));
 return list.filter((s):s is Slot=>s!==null);
}
export async function activateSlot(db:D1Database,slot:Slot,actor:number,retention:string){
 if(!slot.account||!slot.requested||slot.activated||!["keep","clear"].includes(retention))return false;
 const result=await db.batch([
  db.prepare("UPDATE isp_demo_slot SET retention=? WHERE account=? AND retention IS NULL AND origin=? AND tenant=? AND EXISTS(SELECT 1 FROM isp_demo_upgrades WHERE account=? AND live_origin IS NULL)").bind(retention,slot.account,slot.origin,slot.tenant,slot.account),
  db.prepare("UPDATE isp_demo_upgrades SET live_origin=?,activated=?,approved_by=? WHERE account=? AND live_origin IS NULL AND EXISTS(SELECT 1 FROM isp_demo_slot WHERE tenant=? AND origin=? AND account=? AND retention=?)").bind(slot.origin,Date.now(),actor,slot.account,slot.tenant,slot.origin,slot.account,retention)
 ]);
 return result[1].meta.changes===1;
}
