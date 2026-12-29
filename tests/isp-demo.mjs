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
const a={company:'Alpha',email:'a@example.test',password:'sample-pass-1234'}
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
assert.equal((await call('/login',{...a,password:'wrong-password'})).status,401)
const again=cookie(await call('/login',a))
assert.match(await (await call('',null,again)).text(),/Private/)
sql.exec('UPDATE isp_demo_accounts SET expires=0')
assert.equal((await call('',null,again)).status,303)
sql.exec('UPDATE isp_demo_policy SET signup=0')
assert.equal((await call('/register',a)).status,403)
console.log('PASS')