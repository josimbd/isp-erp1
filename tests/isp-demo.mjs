// Run with Node 24
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import assert from 'node:assert/strict'
registerHooks({resolve(s,c,next){return next(s.endsWith('/auth.server')?s+'.ts':s,c)}})
const {ispDemo}=await import('../workers/isp-demo.ts')
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync('migrations/isp_demo.sql','utf8'))
const db={prepare(q){const s=sql.prepare(q);return {first:()=>s.get(),bind:(...a)=>({first:()=>s.get(...a),run:()=>({meta:s.run(...a)}),all:()=>({results:s.all(...a)})})}}}
const origin='https://example.test'
function call(path='',data,cookie='',source=origin){
 const body=data?new URLSearchParams(data).toString():undefined
 return ispDemo(new Request(origin+'/isp-demo'+path,{method:data?'POST':'GET',body,headers:{origin:source,cookie,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body||''))}}),db)
}
const cookie=r=>{assert.equal(r.status,303);return r.headers.get('set-cookie').split(';')[0]}
const a={company:'Alpha',email:'a@example.test',password:crypto.randomUUID()}
assert.equal((await call('/register')).status,503)
sql.exec('INSERT INTO isp_demo_policy VALUES(1,1,7,60,20,60,10)')
assert.equal((await call('/register',a,'','https://other.test')).status,403)
assert.deepEqual(await (await call('/status')).json(),{signup:true})
const one=cookie(await call('/register',a))
assert.equal((await call('/register',a)).status,409)
const two=cookie(await call('/register',{...a,email:'b@example.test',company:'Beta'}))
const id=crypto.randomUUID()
assert.equal((await call('/add',{id,client:'Private',amount:'300'},one)).status,303)
assert.doesNotMatch(await (await call('',null,two)).text(),/Private/)
await call('/pay',{id},two)
assert.equal(sql.prepare('SELECT paid FROM isp_demo_bills').get().paid,0)
await call('/pay',{id},one)
assert.equal(sql.prepare('SELECT paid FROM isp_demo_bills').get().paid,1)
await call('/logout',{logout:1},one)
assert.equal((await call('',null,one)).status,303)
assert.equal((await call('/login',{...a,password:crypto.randomUUID()})).status,401)
const again=cookie(await call('/login',a))
assert.match(await (await call('',null,again)).text(),/Private/)
sql.exec('UPDATE isp_demo_accounts SET expires=0')
assert.doesNotMatch(await (await call('',null,again)).text(),/Private/)
assert.equal((await call('/add',{id,client:'Blocked',amount:'2'},again)).status,403)
for(let n=0;n<2;n++)assert.equal((await call('/upgrade',{apply:1},again)).status,303)
assert.equal(sql.prepare("SELECT count(*) n FROM isp_demo_upgrades").get().n,1)
sql.exec("UPDATE isp_demo_upgrades SET live_origin='https://live.example.test',activated=1,approved_by=1")
assert.match(await (await call('',null,again)).text(),/live.example.test/)
assert.doesNotMatch(await (await call('',null,two)).text(),/live.example.test/)
sql.exec('UPDATE isp_demo_policy SET signup=0')
assert.equal((await call('/register',a)).status,403)
console.log('PASS')
const {slotInfo,activateSlot}=await import('../app/lib/demo-slots.server.ts')
const {verifyPassword}=await import('../app/lib/auth.server.ts')
sql.exec(`CREATE TABLE tenant_installation_state(tenant_id TEXT);
INSERT INTO tenant_installation_state VALUES ('alpha');
CREATE TABLE auth_bootstrap(id INTEGER PRIMARY KEY,completed_at TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT UNIQUE,phone TEXT,role TEXT,is_active INTEGER);
CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER);
DELETE FROM isp_demo_upgrades; DELETE FROM isp_demo_bills; DELETE FROM isp_demo_accounts;
UPDATE isp_demo_policy SET signup=1;`)
sql.exec(readFileSync('migrations/isp_demo_slot.sql','utf8'))
sql.exec("INSERT INTO isp_demo_slot(id,tenant,origin) VALUES(1,'alpha','https://example.test')")
db.batch=statements=>{
 sql.exec('SAVEPOINT batch')
 try{const out=statements.map(x=>x.run());sql.exec('RELEASE batch');return out}
 catch(e){sql.exec('ROLLBACK TO batch; RELEASE batch');throw e}
}
for(const mode of ['keep','clear']){
 sql.exec('SAVEPOINT demo')
 const session=cookie(await call('/register',a))
 await call('/add',{id,client:'Sample',amount:'150'},session)
 await call('/upgrade',{apply:'yes'},session)
 const slot=await slotInfo(db,'slot')
 assert.equal(await activateSlot(db,{...slot,tenant:'other'},5,mode),false)
 sql.exec("INSERT INTO staff(name) VALUES('existing')")
 await assert.rejects(activateSlot(db,slot,5,mode))
 sql.exec('DELETE FROM staff')
 assert.equal(await activateSlot(db,slot,5,mode),true)
 assert.equal(await activateSlot(db,slot,5,mode),false)
 const user=sql.prepare('SELECT * FROM staff JOIN staff_auth ON staff.id=staff_auth.staff_id').get()
 assert.equal(user.role,'admin')
 assert.equal(user.email,a.email)
 assert.ok(await verifyPassword(a.password,user.password_hash,user.password_salt,user.iterations))
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM isp_demo_bills").get().n,mode==='keep'?1:0)
 assert.equal((await call('',null,session)).status,303)
 sql.exec('ROLLBACK TO demo; RELEASE demo')
}
console.log('PASS demo activation')
