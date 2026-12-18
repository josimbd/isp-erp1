import {featureEnabled} from "./enterprise-controls.server";
import {inventorySetupAccess,readInventorySetup} from "./enterprise-inventory.server";
import type {AuthEnv} from "./auth.server";

export const verificationHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow, noarchive"};
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const randomHex=(length:number)=>hex(crypto.getRandomValues(new Uint8Array(length)));
const digest=async (token:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))));

export async function publicInvoiceTenant(env:AuthEnv){
 if(!await featureEnabled(env,"inventory_public_verify"))return null;
 const tenant=await inventorySetupAccess(env).catch(()=>null);
 return tenant&&await readInventorySetup(env.DB,tenant)?tenant:null;
}

export async function publicTokenActive(db:D1Database,tenant:string,id:number){
 return Boolean(await db.prepare("SELECT 1 FROM inv_public_tokens WHERE tenant_id=? AND document_id=? AND revoked_at IS NULL").bind(tenant,id).first());
}

export async function managePublicToken(db:D1Database,tenant:string,id:number,branches:number[],actor:number,operation:"issue"|"revoke"){
 const scope=JSON.stringify(branches),token=operation==="issue"?randomHex(32):null;
 const authorized=`SELECT id FROM inventory_pos_documents WHERE id=? AND tenant_id=? AND kind='sale'
   AND branch_id IN (SELECT value FROM json_each(?))`;
 const write=token?db.prepare(`INSERT INTO inv_public_tokens(tenant_id,document_id,token_hash,public_ref,issued_by)
    SELECT ?,d.id,?,?,? FROM (${authorized}) d WHERE 1
    ON CONFLICT(tenant_id,document_id) DO UPDATE SET token_hash=excluded.token_hash,public_ref=excluded.public_ref,
      issued_by=excluded.issued_by,created_at=CURRENT_TIMESTAMP,revoked_at=NULL`)
   .bind(tenant,await digest(token),randomHex(16),actor,id,tenant,scope)
  :db.prepare(`UPDATE inv_public_tokens SET revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revoked_at IS NULL AND document_id IN (${authorized})`)
    .bind(tenant,id,tenant,scope);
 const [result]=await db.batch([write,db.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
    SELECT ?,?,?,?,'public_invoice',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor,operation,String(id))]);
 if(result.meta.changes!==1)throw new Response("Invoice verification link unavailable",{status:404,headers:verificationHeaders});
 return token;
}

export async function verifyPublicInvoice(db:D1Database,tenant:string,token:string){
 if(!/^[a-f0-9]{64}$/.test(token))return null;
 // Deliberately do not return counterparty data, product names, MACs, serials,
 // prices or internal invoice IDs from a bearer link.
 return db.prepare(`SELECT t.public_ref,d.issued_at,s.business_name,COUNT(l.line_no) AS line_count
   FROM inv_public_tokens t JOIN inv_settings s ON s.tenant_id=t.tenant_id
   JOIN inventory_pos_documents d ON d.id=t.document_id AND d.tenant_id=t.tenant_id AND d.kind='sale'
   JOIN inventory_pos_lines l ON l.document_id=d.id
   WHERE t.tenant_id=? AND t.token_hash=? AND t.revoked_at IS NULL
   GROUP BY t.public_ref,d.issued_at,s.business_name`).bind(tenant,await digest(token))
  .first<{public_ref:string;issued_at:string;business_name:string;line_count:number}>();
}