import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const load=(file,imports={})=>{const mod={exports:{}};new Function("exports","module","require",ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(mod.exports,mod,name=>{if(!Object.hasOwn(imports,name))throw Error("Unexpected import "+name);return imports[name]});return mod.exports;};
const config=load("app/lib/commercial-license-config.server.ts",{"../config/license-authority.json":{__esModule:true,default:JSON.parse(readFileSync("app/config/license-authority.json","utf8"))}});
const price=load("app/lib/isp-packages/price.ts"),link=load("app/lib/isp-packages/link.server.ts");
const registry=load("app/lib/isp-packages/registry.server.ts",{"../commercial-license-config.server":config,"./link.server":link,"./price":price,"../isp-nodes/link.server":load("app/lib/isp-nodes/link.server.ts")});

// Prices and dates
const at=v=>Date.parse(v+"T12:00:00+06:00");
assert.equal(price.addMonths(at("2027-01-31"),1),at("2027-02-28"));
assert.equal(price.addMonths(at("2028-02-29"),12),at("2029-02-28"));
assert.equal(price.freeEnd(at("2027-01-01"),2,"week"),at("2027-01-15"));
assert.equal(price.freeEnd(at("2027-01-01"),1,"year"),at("2028-01-01"));
const slabs=[{limit:600,priceMinor:75000},{limit:300,priceMinor:50000}];
assert.equal(price.slabFor(slabs,300).priceMinor,50000);assert.equal(price.slabFor(slabs,301).priceMinor,75000);assert.equal(price.slabFor(slabs,601),null);
assert.equal(price.termTotal(50000,12,1000),540000);

// The central database: base schema, then the JOSLink file, both safe to repeat.
const sqlite=new DatabaseSync(":memory:");sqlite.exec("PRAGMA foreign_keys=ON");
for(const file of ["schema.sql","migrations/joslink-packages/0001_packages.sql","migrations/joslink-packages/0002_signup.sql","migrations/joslink-packages/0003_nodes.sql","migrations/joslink-packages/0004_software_payments.sql","migrations/joslink-packages/0005_portal_texts.sql","schema.sql","migrations/joslink-packages/0001_packages.sql","migrations/joslink-packages/0002_signup.sql"])sqlite.exec(readFileSync("apps/control-plane/"+file,"utf8"));
const stmt=(sql,args=[])=>({bind:(...values)=>stmt(sql,values),async first(column){const row=sqlite.prepare(sql).get(...args)??null;return column?row?.[column]??null:row;},async all(){return {results:sqlite.prepare(sql).all(...args)};},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};}});
const D1={prepare:stmt,async batch(list){sqlite.exec("BEGIN");try{const out=[];for(const s of list)out.push(await s.run());sqlite.exec("COMMIT");return out;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
const one=(sql,...args)=>sqlite.prepare(sql).get(...args);
const grant=(id,key)=>one("SELECT enabled FROM saas_module_grants WHERE tenant_id=? AND module_key=?",id,key)?.enabled;
assert.equal(one("SELECT count(*) n FROM saas_service_plans WHERE tenant_id='joslink'").n,24);
assert.equal(one("SELECT price_minor p FROM saas_service_plans WHERE service_id='premium' AND plan_id='slab-8'").p,1000000);

// The signed link
const secret="synthetic-"+crypto.randomUUID()+crypto.randomUUID();
const {publicKey}=await link.controlKey(secret);
const origin="https://joslink.example.invalid";
const env={DB:{},SAAS_COMMERCE_DB:D1,SAAS_CATALOG_TENANT_ID:"joslink",JOSLINK_CONTROL_MODE:"signed-v1",JOSLINK_CONTROL_PUBLIC_KEY:publicKey};
const now=at("2027-03-10");
async function raw(body,{signature,headers={},environment=env,time=now}={}){
 return registry.handleControl(new Request(origin+link.controlPath,{method:"POST",headers:{"Content-Type":"application/json",[link.signatureHeader]:signature??await link.signControl(secret,body),...headers},body}),environment,time);
}
const message=(op,data={},over={})=>JSON.stringify({v:1,aud:origin,at:now,nonce:crypto.randomUUID(),actor:"staff:1",op,data,...over});
const call=async(op,data,options={})=>{const response=await raw(message(op,data,options.over),options);return {status:response.status,...await response.json()};};
for(const off of [{JOSLINK_CONTROL_MODE:undefined},{JOSLINK_CONTROL_PUBLIC_KEY:undefined},{SAAS_COMMERCE_DB:undefined},{SAAS_COMMERCE_DB:env.DB}])
 assert.equal((await raw(message("state"),{environment:{...env,...off}})).status,404);
const other=await link.signControl("another-"+secret,message("state"));
assert.equal((await raw(message("state"),{signature:other})).status,403);
const signed=message("state");
assert.equal((await raw(signed.replace('"state"','"audit"'),{signature:await link.signControl(secret,signed)})).status,403,"changed body");
assert.equal((await raw(signed,{headers:{Origin:origin}})).status,405,"no browser calls");
assert.equal((await call("state",{}, {over:{aud:"https://other.invalid"}})).status,403);
assert.equal((await call("state",{}, {over:{at:now-61000}})).status,403);
assert.equal((await raw("x".repeat(20000))).status,403);
assert.equal((await raw(signed)).status,200);assert.equal((await raw(signed)).status,409,"one use");

let state=(await call("state")).data;
assert.deepEqual(state.packages.map(p=>p.serviceId),["basic","standard","premium"]);
assert.deepEqual(state.packages.map(p=>p.branchLimit),[1,3,null]);
assert.deepEqual(state.free,{count:30,unit:"day",revision:1});assert.equal(state.packages[0].slabs.length,8);
assert.deepEqual(state.discounts.map(d=>d.months),[1,3,6,12,24,36]);

// Add an ISP: registered only, modules from the package, no client cap.
assert.equal((await call("isp.create",{tenantId:"alpha-net",name:"Alpha Net",domain:"Alpha.example.invalid",serviceId:"basic"})).status,200);
assert.equal((await call("isp.create",{tenantId:"alpha-net",name:"Again",serviceId:"basic"})).error,"id_taken");
assert.equal((await call("isp.create",{tenantId:"beta-net",name:"Beta",domain:"alpha.example.invalid",serviceId:"basic"})).error,"domain_taken");
assert.equal((await call("isp.create",{tenantId:"joslink",name:"Me",serviceId:"basic"})).error,"id_taken");
assert.equal(one("SELECT count(*) n FROM saas_licenses").n,0);
assert.equal(grant("alpha-net","dashboard"),1);assert.equal(grant("alpha-net","clients"),1);assert.equal(grant("alpha-net","olt_onu"),0);assert.equal(grant("alpha-net","ai_support"),0);
assert.equal(one("SELECT max_count m FROM saas_limits WHERE tenant_id='alpha-net'").m,null);
const list=async(data={})=>(await call("isps",data)).data.isps;
let [alpha]=await list();
assert.equal(alpha.status,"pending");assert.equal(alpha.domain,"alpha.example.invalid");assert.equal(alpha.monthlyMinor,null);
assert.equal((await list({search:"example"})).length,1);assert.equal((await list({search:"%"})).length,0);assert.equal((await list({status:"active"})).length,0);
const act=async(op,data={})=>{const [row]=await list();return call(op,{tenantId:row.tenantId,revision:row.revision,...data});};

// Licence ON starts the free period once; OFF and ON keep the date.
assert.equal((await act("isp.license",{on:true})).status,200);
[alpha]=await list();assert.equal(alpha.status,"free");assert.equal(alpha.expiresAt,now+30*86400000);
assert.equal((await list({status:"free"})).length,1);
assert.equal((await act("isp.license",{on:false})).status,200);assert.equal((await list())[0].status,"suspended");
assert.equal((await act("isp.license",{on:true})).status,200);assert.equal((await list())[0].expiresAt,now+30*86400000);
assert.equal((await act("isp.free",{count:2,unit:"week",note:"trial help"})).status,200);assert.equal((await list())[0].expiresAt,now+44*86400000);
assert.equal((await act("isp.renew",{months:1,note:"cash 1"})).status,200);
[alpha]=await list();assert.equal(alpha.status,"active");assert.equal(alpha.term,"monthly");assert.equal(alpha.expiresAt,price.addMonths(now+44*86400000,1));
assert.equal((await act("isp.free",{count:1,unit:"day",note:"x"})).error,"not_in_free_period");
assert.equal((await act("isp.renew",{months:1})).status,400,"a note is required");
assert.equal((await act("isp.renew",{count:3,unit:"day",note:"grace 3 days"})).status,200,"any length, days");
assert.equal((await act("isp.renew",{count:1,unit:"hour",note:"x"})).status,400,"unknown unit refused");
assert.equal((await call("isp.license",{tenantId:"alpha-net",revision:1,on:false})).error,"changed_elsewhere");

// Count and prices
sqlite.exec("UPDATE saas_isp_plans SET active_clients=450 WHERE tenant_id='alpha-net'");
assert.equal((await list())[0].monthlyMinor,75000);
assert.equal((await act("isp.plan",{serviceId:"standard",customPriceMinor:66600})).status,200);
assert.equal((await list())[0].monthlyMinor,66600);assert.equal(grant("alpha-net","olt_onu"),1);assert.equal(grant("alpha-net","hrm"),0);
state=(await call("state")).data;
const standard=state.packages[1];
assert.equal((await call("prices.save",{serviceId:"standard",revision:standard.revision,slabs:[{limit:600,priceMinor:1},{limit:300,priceMinor:1}]})).error,"slab_order");
assert.equal((await call("prices.save",{serviceId:"standard",revision:standard.revision,slabs:[{limit:500,priceMinor:90000},{limit:1000,priceMinor:120000}]})).status,200);
assert.equal((await call("prices.save",{serviceId:"standard",revision:standard.revision,slabs:[{limit:500,priceMinor:1}]})).error,"changed_elsewhere");
assert.equal((await call("state")).data.packages[1].slabs.length,2);
assert.equal(one("SELECT count(*) n FROM saas_service_plans WHERE service_id='standard'").n,8,"old slabs are disabled, not deleted");

// Package modules flow to ISPs that follow the package, not to overrides.
const save=async modules=>{const pack=(await call("state")).data.packages[1];return call("package.save",{...pack,modules});};
assert.equal((await save(["clients","hrm"])).status,200);
assert.equal(grant("alpha-net","hrm"),1);assert.equal(grant("alpha-net","billing"),0);assert.equal(grant("alpha-net","dashboard"),1);
assert.equal((await act("isp.modules",{modules:["billing"]})).status,200);
assert.equal((await save(["clients","vas"])).status,200);
assert.equal(grant("alpha-net","billing"),1);assert.equal(grant("alpha-net","vas"),0);
assert.equal((await act("isp.modules",{modules:null})).status,200);assert.equal(grant("alpha-net","vas"),1);
assert.equal((await act("isp.modules",{modules:["not_a_module"]})).status,400);

assert.equal((await call("terms.save",{revision:1,freeCount:2,freeUnit:"month",discounts:[{months:12,discountBp:1500,enabled:true}]})).status,200);
state=(await call("state")).data;
assert.deepEqual(state.free,{count:2,unit:"month",revision:2});assert.deepEqual(state.discounts.filter(d=>d.enabled),[{months:12,discountBp:1500,enabled:true}]);

const history=(await call("audit")).data.audit;
assert.equal(history[0].action,"terms.save");assert.ok(history.some(row=>row.action==="isp.renew"&&row.after.includes("cash 1")));
assert.equal(history.length,one("SELECT count(*) n FROM saas_control_audit").n);
assert.throws(()=>sqlite.exec("UPDATE saas_control_audit_details SET after_json='{}'"));

// Hub side: unlocked owner on the licence authority, PIN for every change.
let unlocked=true,pins=[];
const hubAccess={hubHeaders:{"Cache-Control":"private, no-store"},hubStatus:async()=>({c:{actor:{staffId:7}},status:{unlocked}}),
 verifyHubActionPin:async(_c,_r,pin)=>{pins.push(pin);if(pin!=="31415926")throw new Response(null,{status:403});}};
// Other Cloudflare accounts: added, chosen per ISP before first use, key shown only on request.
const vault={environment:{...env,SMS_VAULT_ROOT_KEY:"synthetic-vault-"+"k".repeat(32)}};
const account={nodeId:"second",revision:0,name:"Second account",origin:"https://node.second.invalid",enabled:true,isDefault:false};
assert.equal((await call("node.save",{...account,origin:"http://node.second.invalid"},vault)).error,"invalid_origin");
assert.equal((await call("node.save",{...account,origin:"https://node.second.invalid/path"},vault)).error,"invalid_origin");
assert.equal((await call("node.save",account,vault)).status,200);
assert.equal((await call("node.save",{...account,nodeId:"third"},vault)).error,"origin_taken");
const keyShown=await call("node.key",{nodeId:"second"},vault);assert.match(keyShown.data.key,/^[0-9a-f]{64}$/);
assert.equal((await call("node.key",{nodeId:"second"})).error,"no_vault_key");
assert.ok(!sqlite.prepare("SELECT before_json,after_json FROM saas_control_audit_details").all().some(r=>JSON.stringify(r).includes(keyShown.data.key)),"the key is never stored");
const placed=id=>one("SELECT node_id FROM saas_tenant_nodes WHERE tenant_id=?",id)?.node_id??null;
const add=(tenantId,more)=>call("isp.create",{tenantId,name:tenantId,serviceId:"basic",...more},vault);
assert.equal((await add("stays-home",{})).status,200);assert.equal(placed("stays-home"),null);
assert.equal((await add("goes-there",{nodeId:"second"})).status,200);assert.equal(placed("goes-there"),"second");
assert.equal((await add("no-such",{nodeId:"nowhere"})).error,"no_node");
assert.equal((await call("node.save",{...account,revision:1,isDefault:true},vault)).status,200);
assert.equal((await add("by-default",{})).status,200);assert.equal(placed("by-default"),"second");
assert.equal((await add("said-home",{nodeId:""})).status,200);assert.equal(placed("said-home"),null);
assert.equal((await call("isp.node",{tenantId:"said-home",revision:1,nodeId:"second"},vault)).status,200);
assert.equal((await call("isp.node",{tenantId:"said-home",revision:2,nodeId:null},vault)).status,200);assert.equal(placed("said-home"),null);
assert.equal((await call("isp.license",{tenantId:"said-home",revision:3,on:true},vault)).status,200);
assert.equal((await call("isp.node",{tenantId:"said-home",revision:4,nodeId:"second"},vault)).error,"database_already_placed");
// The Hub may name the ISP's first admin.
const person={owner:"Synthetic Owner",mobile:["0170","0000","977"].join(""),email:"hub-owner@example.invalid"};
assert.equal((await add("with-admin",{contact:{...person,mobile:"123"}})).error,"invalid_mobile");
assert.equal((await add("with-admin",{contact:person})).status,200);
assert.equal(one("SELECT owner_name n FROM saas_isp_contacts WHERE tenant_id='with-admin'").n,"Synthetic Owner");
assert.equal((await add("same-admin",{contact:person})).error,"contact_taken");
assert.equal(placed("with-admin"),"second");
state=(await call("state",{},vault)).data;
assert.deepEqual(state.nodes.map(n=>[n.nodeId,n.isps,n.isDefault]),[["second",3,true]]);

const stateShape=load("app/lib/isp-packages/state-shape.ts");
const hub=load("app/lib/isp-packages/hub.server.ts",{"../commercial-license-config.server":config,"../system-hub-access.server":hubAccess,"../auth.server":{isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin},"./link.server":link,"./registry.server":registry,"./state-shape":stateShape});
const hubLog=[];
const hubEnv={MASTER_INSTALLATION:"true",STAFF_WEBAUTHN_ORIGIN:config.authority,LICENSE_SIGNING_SECRET:secret,JOSLINK_CONTROL_ORIGIN:origin,DB:{prepare:sql=>({bind:(...args)=>({run:async()=>{hubLog.push(args);}})})}};
const transport=(url,init)=>registry.handleControl(new Request(url,init),env);
const get=(query,e=hubEnv)=>hub.ispPackagesRead(e,new Request(config.authority+"/api/system-hub/isp-packages"+query),transport);
const post=(body,e=hubEnv,from=config.authority)=>hub.ispPackagesWrite(e,new Request(config.authority+"/api/system-hub/isp-packages",{method:"POST",headers:{"Content-Type":"application/json",Origin:from},body:JSON.stringify(body)}),transport);
const status=promise=>promise.then(r=>r.status,e=>e.status);
assert.deepEqual(await (await get("",{...hubEnv,JOSLINK_CONTROL_ORIGIN:undefined})).json(),{ok:true,connected:false,publicKey});
assert.equal((await (await get("?view=isps&search=alpha")).json()).data.isps.length,1);
unlocked=false;assert.equal(await status(get("")),403);unlocked=true;
assert.equal(await status(get("",{...hubEnv,MASTER_INSTALLATION:undefined})),403);
const off={op:"isp.license",data:{tenantId:"alpha-net",revision:(await list())[0].revision,on:false}};
assert.equal(await status(post(off,hubEnv,"https://other.invalid")),403);
assert.equal(await status(post({...off,pin:"00000000"})),403);assert.equal(hubLog.length,0);
assert.equal(await status(post({...off,pin:"31415926"},{...hubEnv,JOSLINK_CONTROL_ORIGIN:"http://plain.invalid"})),409);
assert.equal(await status(post({...off,pin:"31415926"})),200);
assert.equal(grant("alpha-net","dashboard"),1);assert.equal(one("SELECT state s FROM saas_tenants WHERE tenant_id='alpha-net'").s,"suspended");
assert.equal(one("SELECT actor_subject a FROM saas_control_audit ORDER BY audit_id DESC").a,"staff:7");
assert.deepEqual(hubLog,[[7,"system_hub.isp_packages.isp.license","isp.license"]]);
assert.equal(await status(hub.ispPackagesRead(hubEnv,new Request(config.authority+"/x"),async()=>Response.json({ok:true,nonce:"other"}))),502,"an unrelated answer is refused");
const unset=await (await hub.ispPackagesRead(hubEnv,new Request(config.authority+"/x"),async()=>Response.json({ok:false},{status:404}))).json();
assert.equal(unset.connected,false,"a JOSLink without this key shows as not connected");
assert.match(unset.publicKey,/^[\w-]{43}$/);
const stateRead=(network,environment=hubEnv,query="",host=config.authority)=>hub.ispPackagesRead(environment,new Request(host+"/x"+query),network);
for(const network of [
 async()=>{throw new Error("timeout");},
 async()=>Response.json({ok:false},{status:403}),
 async()=>Response.json({ok:true,nonce:"other",publicKey:"not-the-key"}),
 async(_url,init)=>Response.json({ok:true,nonce:JSON.parse(init.body).nonce,data:{}}),
 async()=>new Response("<html>unavailable</html>",{status:200}),
]){
 const result=await stateRead(network),body=await result.json();
 assert.equal(result.status,502);assert.deepEqual(body,{ok:false,connected:false,error:"unreachable",publicKey});
 assert.ok(!JSON.stringify(body).includes(secret),"only the public key is returned");
}
const operationalError=await stateRead(async(_url,init)=>Response.json({ok:false,nonce:JSON.parse(init.body).nonce,error:"unavailable"},{status:503}));
assert.equal(operationalError.status,503);assert.deepEqual(await operationalError.json(),{ok:false,connected:false,error:"unavailable",publicKey});
const forbiddenState=await stateRead(async(_url,init)=>Response.json({ok:false,nonce:JSON.parse(init.body).nonce,error:"locked"},{status:403}));
assert.equal(forbiddenState.status,403);assert.equal((await forbiddenState.json()).publicKey,undefined);
const listFailure=await stateRead(async()=>{throw Error("timeout");},hubEnv,"?view=isps");
assert.equal(listFailure.status,502);assert.deepEqual(await listFailure.json(),{ok:false,error:"unreachable"});
const refusedNetwork=async()=>{assert.fail("unauthorised request must not reach remote");};
unlocked=false;
const deniedLocked=await stateRead(refusedNetwork).catch(e=>e);
assert.equal(deniedLocked.status,403);assert.equal((await deniedLocked.json()).publicKey,undefined);
unlocked=true;
const deniedAuthority=await stateRead(refusedNetwork,{...hubEnv,MASTER_INSTALLATION:undefined}).catch(e=>e);
assert.equal(deniedAuthority.status,403);assert.equal((await deniedAuthority.json()).publicKey,undefined);
const deniedHost=await stateRead(refusedNetwork,hubEnv,"","https://other.invalid").catch(e=>e);
assert.equal(deniedHost.status,403);assert.equal((await deniedHost.json()).publicKey,undefined);
const failedWrite=await hub.ispPackagesWrite(hubEnv,new Request(config.authority+"/x",{method:"POST",headers:{"Content-Type":"application/json",Origin:config.authority},body:JSON.stringify({...off,pin:"31415926"})}),async()=>{throw Error("timeout");});
assert.equal(failedWrite.status,502);assert.deepEqual(await failedWrite.json(),{ok:false,error:"unreachable"});

// Public registration: off by default; a sent code confirms it and starts the free period.
const codes=load("app/lib/send-code.server.ts",{});
const signup=load("app/lib/isp-packages/signup.server.ts",{"../auth.server":load("app/lib/auth.server.ts"),"../commercial-license-config.server":config,"./registry.server":registry,"../send-code.server":codes});
const open={DB:{},SAAS_COMMERCE_DB:D1,SAAS_CATALOG_TENANT_ID:"joslink",JOSLINK_SIGNUP_MODE:"open",JOSLINK_TURNSTILE_SITE_KEY:"synthetic-site",JOSLINK_TURNSTILE_SECRET:"synthetic-secret",JOSLINK_BASE_DOMAIN:"joslink.example.invalid",
 RESEND_API_KEY:"synthetic-mail",EMAIL_FROM:"no-reply@example.invalid",SMS_GATEWAY_URL:"https://sms.example.invalid/send",SMS_GATEWAY_TOKEN:"synthetic-sms"};
for(const off of ["SAAS_COMMERCE_DB","SAAS_CATALOG_TENANT_ID","JOSLINK_SIGNUP_MODE","JOSLINK_TURNSTILE_SITE_KEY","JOSLINK_TURNSTILE_SECRET","JOSLINK_BASE_DOMAIN"])assert.throws(()=>signup.signupSettings({...open,[off]:undefined}),e=>e.status===404);
assert.throws(()=>signup.signupSettings({...open,RESEND_API_KEY:undefined,SMS_GATEWAY_URL:undefined}),e=>e.status===404,"no way to send a code");
assert.throws(()=>signup.signupSettings({...open,SAAS_COMMERCE_DB:open.DB}),e=>e.status===404);
const shown=await signup.signupPage(open);
assert.equal(shown.packages.length,3);assert.equal(shown.packages[0].fromMinor,50000);assert.ok(!JSON.stringify(shown).includes("synthetic-secret"));
const good={company:"Gamma Net",owner:"Synthetic Owner",mobile:["0170","0000","002"].join(""),email:"gamma@example.invalid",subdomain:"gamma-net",serviceId:"basic","cf-turnstile-response":"token"};
let human=true,mailDown=false,sent=[];
const net=async(url,options)=>{
 if(url.includes("turnstile"))return Response.json({success:human,hostname:"erp.joslink.example.invalid"});
 if(url.includes("resend")&&mailDown)return new Response(null,{status:500});
 const code=String(options.body).match(/is (\d{6})/)[1];sent.push({url,code});return new Response(null,{status:200});
};
let visitor=0;
const submit=(fields,{from="https://erp.joslink.example.invalid",ip="192.0.2."+(++visitor),env=open}={})=>signup.signupSubmit(env,new Request("https://erp.joslink.example.invalid/signup",{method:"POST",headers:{Origin:from,"CF-Connecting-IP":ip},body:new URLSearchParams(fields)}),net);
const register=(over={},options)=>submit({...good,...over},options);
const confirm=(id,code)=>submit({step:"code",id,code});
assert.equal((await register({},{from:"https://other.invalid"})).status,403);
for(const [over,error] of [[{mobile:"12345"},"mobile"],[{email:""},"email"],[{subdomain:"www"},"subdomain"],[{serviceId:"gold"},"package"],[{"cf-turnstile-response":""},"robot"]])
 assert.equal((await register(over)).body.error,error);
human=false;assert.equal((await register()).body.error,"robot");human=true;
assert.equal(sent.length,0,"nothing is sent for a refused request");
const started=await register({mobile:["০১৭০","০০০০","০০২"].join("")});
assert.equal(started.body.stage,"code");assert.equal(started.body.channel,"email","the free channel goes first");
assert.equal(one("SELECT count(*) n FROM saas_tenants WHERE tenant_id='gamma-net'").n,0,"nothing is created before the code");
assert.equal((await confirm(started.body.id,"000000"===sent[0].code?"111111":"000000")).body.error,"wrong_code");
const next=await submit({step:"again",id:started.body.id});
assert.equal(next.body.channel,"sms","another way on request");
assert.equal((await confirm(started.body.id,sent[0].code===sent[1].code?"x":sent[0].code)).body.error,"wrong_code","the older code stops working");
const made=await confirm(started.body.id,sent[1].code);
assert.deepEqual(made.body,{ok:true,stage:"done",domain:"gamma-net.joslink.example.invalid",active:true});
assert.equal(one("SELECT state s FROM saas_tenants WHERE tenant_id='gamma-net'").s,"active");
assert.equal(one("SELECT term t FROM saas_licenses WHERE tenant_id='gamma-net'").t,"trial");
assert.equal((await confirm(started.body.id,sent[1].code)).body.error,"code_expired","a code works once");
assert.equal((await list({search:"gamma"}))[0].contact.mobile,good.mobile);
assert.equal((await register({subdomain:"delta-net"})).body.error,"registered");
assert.equal((await register({mobile:["0170","0000","003"].join(""),email:"delta@example.invalid"})).body.error,"taken");
const second={subdomain:"delta-net",mobile:["0170","0000","003"].join(""),email:"delta@example.invalid"};
mailDown=true;
const viaSms=await register(second);assert.equal(viaSms.body.channel,"sms","a failed channel falls through");
for(let i=0;i<5;i++)assert.equal((await confirm(viaSms.body.id,"x")).body.error,"wrong_code");
assert.equal((await confirm(viaSms.body.id,sent.at(-1).code)).body.error,"code_expired","five tries only");
const again=await register(second);
for(let i=0;i<2;i++)assert.equal((await submit({step:"again",id:again.body.id})).status,200);
assert.equal((await submit({step:"again",id:again.body.id})).body.error,"no_more_codes");
assert.equal((await register(second,{env:{...open,SMS_GATEWAY_URL:undefined}})).body.error,"send_failed");
mailDown=false;
for(let i=0;i<5;i++)await register({subdomain:"www"},{ip:"198.51.100.7"});
human=false;for(let i=0;i<5;i++)await register(second,{ip:"198.51.100.8"});human=true;
assert.equal((await register(second,{ip:"198.51.100.8"})).status,429);
console.log("PASS ISP packages: prices, central tables, signed link, licences, modules, audit and Hub guards");

// Synthetic hook/render test for the actual ISP Packages panel: a failed read
// is terminal (never endless loading), retry issues only a read, and stale
// edit rows do not survive a failed refresh.
const slots=[],effects=[];let slot=0,effect=0,pending=[],rendered,reads=[],responses=[];
const react={
 useState(initial){const i=slot++;if(!(i in slots))slots[i]=typeof initial==="function"?initial():initial;return [slots[i],value=>{slots[i]=typeof value==="function"?value(slots[i]):value;}];},
 useEffect(fn,deps){const i=effect++,old=effects[i];if(!old||deps.some((d,n)=>!Object.is(d,old.deps[n]))){pending.push(()=>{old?.cleanup?.();effects[i]={deps,cleanup:fn()};});}}
};
const jsx=(type,props)=>({type,props});
const panelFile="app/components/IspPackages.tsx",mod={exports:{}};
const panelImports={"react":react,"react/jsx-runtime":{jsx,jsxs:jsx,Fragment:"fragment"},"../config/module-names":{moduleNames:{}},"../lib/display-format":{displayCalendarDate:()=>""},"../lib/isp-packages/price":price,"../lib/isp-packages/state-shape":stateShape};
const fakeFetch=async(url,options)=>{
 assert.equal(options.method,undefined,"retry is GET only");assert.equal(options.credentials,"same-origin");
 assert.ok(options.signal instanceof AbortSignal);
 reads.push(new URL(url,"https://erp.example.invalid").searchParams.get("view"));
 const response=responses.shift();assert.ok(response,"unexpected read");return response();
};
new Function("exports","module","require","fetch",ts.transpileModule(readFileSync(panelFile,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText)(mod.exports,mod,name=>{assert.ok(Object.hasOwn(panelImports,name),name);return panelImports[name];},fakeFetch);
function renderPanel(){
 slot=effect=0;pending=[];rendered=mod.exports.IspPackages({bn:false});for(const run of pending)run();return rendered;
}
function elements(node){
 if(Array.isArray(node))return node.flatMap(elements);
 if(!node||typeof node!=="object")return [];
 if(typeof node.type==="function"&&node.type.name==="ReadFailure")return elements(node.type(node.props));
 return [node,...elements(node.props?.children)];
}
function content(node){
 if(Array.isArray(node))return node.map(content).join(" ");
 if(typeof node==="string")return node;
 if(!node||typeof node!=="object")return "";
 if(typeof node.type==="function"&&node.type.name==="ReadFailure")return content(node.type(node.props));
 return content(node.props?.children);
}
const click=label=>{const button=elements(rendered).find(n=>n.type==="button"&&content(n)===label);assert.ok(button,label);button.props.onClick();};
const flush=async()=>{await new Promise(resolve=>setImmediate(resolve));renderPanel();};
responses.push(()=>Response.json({ok:false,error:"unreachable",publicKey},{status:502}));
renderPanel();assert.match(content(rendered),/Loading/);await flush();
assert.doesNotMatch(content(rendered),/Loading|Add ISP/);assert.match(content(rendered),/Could not load JOSLink data/);assert.ok(content(rendered).includes(publicKey));assert.ok(!content(rendered).includes(secret));
responses.push(()=>Response.json({ok:true,connected:true,data:state}),()=>Response.json({ok:false,error:"unreachable"},{status:502}));
click("Retry loading");renderPanel();await flush();await flush();
assert.doesNotMatch(content(rendered),/Loading|Add ISP/);assert.match(content(rendered),/Could not load JOSLink data/);
responses.push(()=>Response.json({ok:true,connected:true,data:state}),()=>Response.json({ok:true,data:{isps:[],next:"synthetic-page"}}));
click("Retry loading");renderPanel();await flush();await flush();
assert.match(content(rendered),/No ISP found/);assert.doesNotMatch(content(rendered),/Could not load/);
responses.push(()=>Response.json({ok:true,data:null}));
click("Next page");renderPanel();assert.doesNotMatch(content(rendered),/Add ISP/);await flush();
assert.match(content(rendered),/Could not load JOSLink data/);assert.doesNotMatch(content(rendered),/Loading|Add ISP/);
responses.push(()=>Response.json({ok:true,connected:true,data:state}),()=>Response.json({ok:true,data:{isps:[],next:null}}));
click("Retry loading");renderPanel();await flush();await flush();
responses.push(()=>Promise.reject(new Error("network failure")));
click("History");renderPanel();await flush();
assert.doesNotMatch(content(rendered),/Loading/);assert.match(content(rendered),/Could not load JOSLink data/);
responses.push(()=>Response.json({ok:false,error:"locked",publicKey},{status:403}));
click("Retry loading");renderPanel();await flush();assert.match(content(rendered),/Unlock System Hub again/);
assert.doesNotMatch(content(rendered),/Loading|Retry loading|Add ISP/);assert.ok(!content(rendered).includes(publicKey));
assert.deepEqual(reads,["state","state","isps","state","isps","isps","state","isps","audit","state"]);
assert.equal(responses.length,0);
for(const item of effects)item?.cleanup?.();
console.log("PASS ISP packages panel: initial, list and history failure; explicit read-only retry; locked and successful states");
