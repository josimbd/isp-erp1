// Run the profile and appearance handlers against local SQLite, including the
// account credential checks. Only session identity, KV and delivery are fixtures.
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync,existsSync} from "node:fs";
import path from "node:path";
import ts from "typescript";
const cache=new Map(),kv=new Map();let session={staffId:1,role:"staff",permissions:[]},delivered="";
function load(file){
  const abs=path.resolve(file);
  if(cache.has(abs))return cache.get(abs);
  const mod={exports:{}};
  const source=ts.transpileModule(readFileSync(abs,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const mockSend=async(url,init)=>{assert.equal(url,"https://api.resend.com/emails");delivered=JSON.parse(init.body).text.match(/\b\d{6}\b/)[0];return new Response(null,{status:200});};
  new Function("exports","module","require","fetch",source)(mod.exports,mod,spec=>{const base=path.resolve(path.dirname(abs),spec);return load(existsSync(base+".ts")?base+".ts":base+".tsx");},mockSend);
  if(abs.endsWith("auth.server.ts"))mod.exports.getStaffSession=async()=>session;
  cache.set(abs,mod.exports);return mod.exports;
}
const auth=load("app/lib/auth.server.ts"),profile=load("app/routes/api.my-profile.tsx"),colors=load("app/routes/api.erp-appearance.tsx");
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT UNIQUE,phone TEXT,role TEXT,is_active INTEGER,hire_date TEXT); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT);CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);");
db.exec("ALTER TABLE permissions ADD COLUMN id INTEGER;");
for(const name of ["0001_staff_auth.sql","0022_staff_password_recovery.sql","0023_staff_login_activity.sql","2026-11-12-hrm-staff-account-controls.sql","0147_staff_self_profile.sql"])db.exec(readFileSync("migrations/"+name,"utf8"));
db.exec("ALTER TABLE staff_login_activity ADD COLUMN actor_type TEXT DEFAULT 'staff'; CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP); INSERT INTO staff VALUES(1,'First Staff','one@example.test','01700000001','staff',1,'2024-01-01'),(2,'Other Staff','two@example.test','01700000002','staff',1,'2024-01-01'); INSERT INTO staff_login_activity(staff_id,event_type,ip_address) VALUES(1,'login','127.0.0.1'),(2,'login','192.0.2.2');");
function prepare(sql,args=[]){return {bind(...v){return prepare(sql,v)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}};}
const env={DB:{prepare,async batch(stmts){db.exec("BEGIN");try{const rows=[];for(const q of stmts)rows.push(await q.run());db.exec("COMMIT");return rows;}catch(e){db.exec("ROLLBACK");throw e;}}},CACHE:{get:async k=>kv.get(k),put:async(k,v)=>kv.set(k,v),delete:async k=>kv.delete(k)},EMAIL_FROM:"noreply@example.test",RESEND_API_KEY:"fixture"};
const context={cloudflare:{env}};
const password="fixture password number one",next="fixture password number two",hashed=await auth.hashPassword(password);
db.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) VALUES(1,?,?,?)").run(hashed.passwordHash,hashed.passwordSalt,hashed.iterations);
async function post(handler,fields,json=false){const body=json?JSON.stringify(fields):new FormData();if(!json)for(const [key,v] of Object.entries(fields))body.set(key,v);
 const r=await handler.action({context,request:new Request("https://example.test/api",{method:"POST",headers:{Origin:"https://example.test",...(json?{"Content-Type":"application/json"}:{})},body})});return {status:r.status,...await r.json()};}
const read=async q=>{const r=await profile.loader({context,request:new Request("https://example.test/api"+q)});return r.json();};
assert.equal((await read("?staff_id=2")).profile.id,1);
assert.equal((await read("?history=login&staff_id=2")).rows.length,1);
assert.equal((await post(profile,{intent:"personal",staff_id:"2",first_name:"Test",last_name:"User",birth_date:"1998-02-10",address:"Demo road"})).success,true);
assert.equal((await read("")).profile.name,"Test User");assert.equal(db.prepare("SELECT name FROM staff WHERE id=2").get().name,"Other Staff");
assert.equal((await post(profile,{intent:"send",channel:"email",destination:"two@example.test",current_password:password})).status,409);
const request={intent:"send",channel:"email",destination:"new@example.test",current_password:password};
assert.ok((await post(profile,request)).sent);assert.equal((await post(profile,request)).status,429);
assert.equal((await post(profile,{...request,intent:"confirm",code:"invalid"})).status,400);
assert.ok((await post(profile,{...request,intent:"confirm",code:delivered})).success);
assert.equal((await read("")).profile.email,"new@example.test");
assert.equal((await post(profile,{...request,intent:"confirm",code:delivered})).status,400);
const pw={intent:"password",current_password:password,new_password:next,confirm_password:next};
assert.equal((await post(profile,{...pw,current_password:"invalid"})).status,403);assert.ok((await post(profile,pw)).signIn);
const changed=db.prepare("SELECT * FROM staff_auth WHERE staff_id=1").get();assert.ok(await auth.verifyPassword(next,changed.password_hash,changed.password_salt,changed.iterations));assert.ok(db.prepare("SELECT revoked_after_ms FROM hrm_staff_account_controls WHERE staff_id=1").get().revoked_after_ms>0);
assert.ok((await read("?history=activity")).rows.some(x=>x.event==="profile.password.change"));
const palette={revision:"",light:{menu:{background:"#112233"}},dark:{fields:{text:"#eeeeee"}}};
assert.equal((await post(colors,palette,true)).status,403);session.permissions=["settings.appearance.manage"];
assert.ok((await post(colors,palette,true)).appearance);assert.equal((await post(colors,palette,true)).status,409);assert.equal((await post(colors,{...palette,dark:{fields:{text:"red"}}},true)).status,400);
// Own Login ID: administrators only, with the current password.
db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,portal_username TEXT); INSERT INTO customers VALUES(1,'taken.client')");
const rename={intent:"login_id",login_id:"first.admin",current_password:next};
assert.equal((await post(profile,rename)).status,403);
session={staffId:1,role:"super_admin",permissions:["*"]};
assert.equal((await post(profile,{...rename,current_password:"invalid"})).status,403);
assert.equal((await post(profile,{...rename,login_id:"taken.client"})).status,409);
assert.equal((await post(profile,{...rename,login_id:"a b"})).status,400);
assert.ok((await post(profile,rename)).signIn);
assert.equal(db.prepare("SELECT login_id FROM hrm_staff_account_controls WHERE staff_id=1").get().login_id,"first.admin");
session=null;assert.equal((await post(profile,pw)).status,401);
console.log("PASS: scoped self profile, own history, verified contact update, password rotation and permission-checked shared appearance.");
