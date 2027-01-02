/** Makes an ISP's database ready before its first request: structure and shipped
 * defaults, then the Super Admin from the contact details given at registration. */
import {hashPassword} from "../auth.server";
import {provision} from "./provision";

export type Contact={owner_name:string;mobile:string;email:string;name:string};
export async function registeredContact(central:D1Database,tenant:string){
 return central.prepare("SELECT c.owner_name,c.mobile,c.email,t.display_name name FROM saas_isp_contacts c JOIN saas_tenants t ON t.tenant_id=c.tenant_id WHERE c.tenant_id=?")
  .bind(tenant).first<Contact>();
}
/** The account is created with a password nobody knows. The owner sets their
 * own through password recovery, which sends the code to the registered contact. */
export async function seedAdmin(own:D1Database,contact:Contact|null){
 if(!contact||await own.prepare("SELECT 1 FROM staff LIMIT 1").first())return;
 const unknown=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
 const hashed=await hashPassword(unknown);
 await own.batch([
  own.prepare("INSERT INTO staff(name,email,phone,role,is_active) SELECT ?,?,?,'super_admin',1 WHERE NOT EXISTS(SELECT 1 FROM staff)").bind(contact.owner_name,contact.email,contact.mobile),
  own.prepare("INSERT OR IGNORE INTO staff_auth(staff_id,password_hash,password_salt,iterations) SELECT id,?,?,? FROM staff WHERE email=?").bind(hashed.passwordHash,hashed.passwordSalt,hashed.iterations,contact.email),
  own.prepare("INSERT OR IGNORE INTO auth_bootstrap(id) VALUES(1)"),
  own.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('company_name',?)").bind(contact.name)
 ]);
}
export async function firstAdmin(central:D1Database,own:D1Database,tenant:string){
 if(await own.prepare("SELECT 1 FROM staff LIMIT 1").first())return;
 await seedAdmin(own,await registeredContact(central,tenant));
}
const ready=new Map<string,Promise<void>>();
/** Once per Worker start for each ISP, so a release's new tables reach every ISP. */
export function prepareIsp(template:D1Database,central:D1Database,own:D1Database,tenant:string){
 let work=ready.get(tenant);
 if(!work){
  const build=async()=>{await provision(template,own);await firstAdmin(central,own,tenant);};
  // A second Worker may build at the same moment; its transaction wins and this one retries.
  work=build().catch(build);
  ready.set(tenant,work);
  work.catch(()=>ready.delete(tenant));
 }
 return work;
}
