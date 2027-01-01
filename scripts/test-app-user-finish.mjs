// Client portal switches, login history details and the HRM wizard form guard.
// Real handlers on the real schema in memory; synthetic accounts, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const text=(await build({stdin:{resolveDir:process.cwd(),contents:`export * as sections from "./app/routes/api.client-portal-sections";export * as history from "./app/routes/api.security-activity";
 export {hiddenPortalSections} from "./app/lib/portal-sections.server";export {noteLoginNetwork} from "./app/lib/login-network.server";`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",external:["react","react/*","react-router"],
 plugins:[{name:"session",setup(b){b.onResolve({filter:/\/(auth|master-settings-access)\.server$/},a=>({path:a.path.split("/").pop(),namespace:"session"}));
  b.onLoad({filter:/.*/,namespace:"session"},a=>({contents:a.path==="auth.server"?`export const getStaffSession=async env=>env.actor;export const hasPermission=()=>true;export const isSameOrigin=r=>r.headers.get("origin")===new URL(r.url).origin;`
   :`export const tenantSettingsAdmin=async(_,s)=>s.role==="super_admin";`}));}}]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",text)(loaded,loaded.exports,createRequire(import.meta.url));
const app=loaded.exports,sql=new DatabaseSync(":memory:");sql.exec(fs.readFileSync("schema.sql","utf8"));
for(const f of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())try{sql.exec(fs.readFileSync("migrations/"+f,"utf8"));}catch(e){if(/login-networks/.test(f))throw e;}
sql.exec("PRAGMA foreign_keys=OFF");
const DB={prepare(q){let args=[];const o={bind(...v){args=v;return o;},first:async()=>sql.prepare(q).get(...args)??null,all:async()=>({results:sql.prepare(q).all(...args)}),run:async()=>{sql.prepare(q).run(...args);return {success:true};}};return o;},async batch(x){for(const i of x)await i.run();}};
const owner={staffId:1,role:"super_admin"},staff={staffId:2,role:"staff"},origin="https://erp.example.invalid";
const call=async(actor,body,from=origin)=>{const r=await app.sections.action({context:{cloudflare:{env:{DB,actor}}},request:new Request(origin+"/api/client-portal/sections",{method:"POST",headers:{origin:from,"content-type":"application/json"},body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};};

// 1. Switches save, survive a second change, and are audited. Payment can never be hidden.
assert.deepEqual(await app.hiddenPortalSections(DB),[]);
assert.deepEqual((await call(owner,{section:"nid",visible:false})).body.hidden,["nid"]);
assert.deepEqual((await call(owner,{section:"usage",visible:false})).body.hidden,["nid","usage"]);
assert.deepEqual((await call(owner,{section:"nid",visible:true})).body.hidden,["usage"]);
assert.deepEqual(await app.hiddenPortalSections(DB),["usage"]);
assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='client_portal.section.toggle'").get().n,3);
for(const bad of [{section:"billing",visible:false},{section:"nid",visible:"no"},{}])assert.equal((await call(owner,bad)).status,400);
assert.equal((await call(staff,{section:"nid",visible:false})).status,403);assert.equal((await call(owner,{section:"nid",visible:false},"https://evil.invalid")).status,403);
sql.exec("UPDATE settings SET value='broken' WHERE key='client_portal_hidden_sections.v1'");assert.deepEqual(await app.hiddenPortalSections(DB),[],"Unreadable settings hide nothing");
// 2. Session length is the gap to the same person's sign-out; the provider comes from the address.
sql.exec("INSERT INTO staff(id,name,email,role) VALUES(1,'A','a@example.invalid','super_admin'),(2,'B','b@example.invalid','staff')");
const log=(id,who,event,time)=>sql.prepare("INSERT INTO staff_login_activity(id,staff_id,event_type,ip_address,created_at) VALUES(?,?,?,'192.0.2.7',?)").run(id,who,event,time);
log(1,1,"login","2026-01-01 10:00:00");log(2,2,"login","2026-01-01 10:10:00");log(3,1,"logout","2026-01-01 11:30:00");log(4,2,"login","2026-01-01 12:00:00");log(5,2,"idle_timeout","2026-01-01 12:05:00");
const seen=new Request(origin,{headers:{"CF-Connecting-IP":"192.0.2.7"}});Object.defineProperty(seen,"cf",{value:{asOrganization:"Fixture Net",asn:64500}});await app.noteLoginNetwork(DB,seen);await app.noteLoginNetwork(DB,seen);
const rows=(await (await app.history.loader({context:{cloudflare:{env:{DB,actor:owner}}},request:new Request(origin)})).json()).events,by=Object.fromEntries(rows.map(r=>[r.id,r]));
assert.ok(Math.abs(by[1].duration_seconds-5400)<2);assert.ok(Math.abs(by[4].duration_seconds-300)<2);assert.equal(by[2].duration_seconds,null,"A login followed by another login has no known end");assert.equal(by[3].duration_seconds,null);
assert.ok(rows.every(r=>r.provider==="Fixture Net"));
// Recording the provider can never break a login.
await app.noteLoginNetwork({prepare(){throw Error("down");}},seen);
// 3. In HRM the wizard opens from inside the profile form, so its submit must stop there.
assert.match(fs.readFileSync("app/components/AppUserWizard.tsx","utf8"),/function next\(e:React\.FormEvent\)\{e\.preventDefault\(\);e\.stopPropagation\(\);/);
assert.match(fs.readFileSync("app/components/AppUserLauncher.tsx","utf8"),/createPortal\(/);
console.log("PASS app user finish: portal switches, login session length and provider, wizard form guard");
