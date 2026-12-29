#!/usr/bin/env node
/* Actual route handlers, SQLite authorization/CAS, request streams and PKI.
 * Session lookup, published navigation and outbound network are fixture boundaries. */
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const {execFileSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'..'),modules=new Map(),ORIGIN='https://erp.fixture.invalid',tenant='api-fixture-tenant';
const admin={staffId:1,role:'admin',permissions:['*'],name:'Synthetic admin',email:'admin@fixture.invalid'};
let session=admin,menuVisible=true,sourceAvailable=true,afterIdentity=null,probeHook=null,probeCalls=0;
const noNetwork=()=>{throw Error('Unexpected network in offline API fixture');};
function load(file){let full=path.resolve(ROOT,file);if(fs.existsSync(path.join(full,"index.ts")))full=path.join(full,"index.ts");
 if(!/\.(?:ts|tsx|mjs|json)$/.test(full))full+='.ts';if(modules.has(full))return modules.get(full);
 if(full.endsWith('.json'))return JSON.parse(fs.readFileSync(full,'utf8'));
 if(path.basename(full)==='auth.server.ts')return {getStaffSession:async()=>session,currentStaffPermissions:async(_db,_id,role)=>['admin','super_admin'].includes(role)?['*']:[],
   hasPermission:(actor,key)=>actor.permissions.includes('*')||actor.permissions.includes(key),isSameOrigin:req=>req.headers.get('Origin')===new URL(req.url).origin};
 if(path.basename(full)==='ui-settings.server.ts')return {sidebarPublication:async()=>({revision:1}),staffProjection:async()=>({navigation:{items:menuVisible?[{key:'network',routeKey:null,children:[{key:'vpn',routeKey:'network-vpn-nodes',children:[]}]}]:[]}})};
 if(path.basename(full)==='router-tunnel-bridge.server.ts')return {probeVpnNodeController:async(_env,node)=>({health:{checkedAt:new Date().toISOString(),configurationRevision:node.configurationRevision,configurationSha256:node.configurationSha256,hostId:node.hostId,version:'fixture-v1',signatureVerified:false,tlsVerified:false,hostReady:false,externalIngressVerified:false,ingressEvidenceSha256:null},protocols:['wireguard','l2tp','sstp','openvpn'].map(protocol=>({protocol,ready:false})),code:'controller_unverified'}),canonicalTunnelJson:value=>JSON.stringify(value)};
 if(path.basename(full)==='vpn-node-source.server.ts')return {vpnNodeSourceArtifacts:async()=>{if(!sourceAvailable)throw Error('Missing shipped source');return {};},vpnNodeEnrollmentCommand:async(_origin,id,revision)=>'fixture pinned source '+id+' '+revision};
 const exports={};modules.set(full,exports);
 const code=ts.transpileModule(fs.readFileSync(full,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 vm.runInNewContext(code,{exports,require:name=>name.startsWith('.')?load(path.resolve(path.dirname(full),name)):require(name),crypto:crypto.webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date,URL,Response,Request,Headers,ReadableStream,WritableStream,AbortController,Error,atob,btoa,fetch:noNetwork,setTimeout,clearTimeout,console},{filename:full});
 return exports;
}
const registry=load('app/lib/vpn-nodes.server.ts'),ingress=load('app/lib/vpn-node-ingress.server.ts'),pki=load('app/lib/vpn-node-pki.server.ts');
const actualIdentity=pki.issueVpnNodeIdentity;
pki.issueVpnNodeIdentity=async(...args)=>{const result=await actualIdentity(...args);if(afterIdentity){const change=afterIdentity;afterIdentity=null;change();}return result;};
ingress.probeVpnNodeIngress=async node=>{probeCalls++;if(probeHook){const change=probeHook;probeHook=null;await change(node);}return {schemaVersion:1,nodeId:node.id,configurationRevision:node.configurationRevision,configurationSha256:node.configurationSha256,checkedAt:new Date().toISOString(),challenge:crypto.randomUUID(),source:'worker',externalIngressVerified:false,
 dns:{hostname:node.vpnEndpoint,addresses:[node.publicAddress],matchesPublicAddress:true,reason:'Synthetic pinned DNS'},checks:node.allowedPorts.map(port=>({...port,status:'UNVERIFIED',assurance:'none',latencyMs:null,reason:'Synthetic offline probe',checkedAt:new Date().toISOString()})),templates:ingress.vpnNodeIngressTemplates(node)};};
const api=load('app/routes/api.network.vpn-nodes.ts'),enroll=load('app/routes/api.network.vpn-nodes.enroll.ts'),operations=load('app/lib/vpn-node-operations.server.ts');
const sql=new DatabaseSync(':memory:'),policySql=new DatabaseSync(':memory:');let beforeRun=null;
function adapter(database){return {prepare(query){let values=[];const statement={bind(...args){values=args;return statement;},async first(column){const row=database.prepare(query).get(...values)??null;return column?row?.[column]??null:row;},async all(){return {success:true,results:database.prepare(query).all(...values)};},execute(){const result=database.prepare(query).run(...values);return {success:true,results:[],meta:{changes:Number(result.changes)}};},async run(){if(beforeRun){const change=beforeRun;beforeRun=null;change(query);}return statement.execute();}};return statement;},async batch(statements){database.exec('BEGIN');try{const results=statements.map(statement=>statement.execute());database.exec('COMMIT');return results;}catch(error){database.exec('ROLLBACK');throw error;}}};}
sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER,name TEXT,email TEXT);
 INSERT INTO staff VALUES(1,'admin',1,'Synthetic admin','admin@fixture.invalid'),(2,'staff',1,'Staff','staff@fixture.invalid'),(3,'super_admin',1,'Super admin','super@fixture.invalid');
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);
 CREATE TABLE tenant_installation_state(tenant_id TEXT);INSERT INTO tenant_installation_state VALUES('api-fixture-tenant');
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT,PRIMARY KEY(tenant_id,role));
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER REFERENCES staff(id),action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
for(const file of ['2026-12-03-vpn-node-registry.sql','2026-12-03-vpn-node-authorities.sql'])sql.exec(fs.readFileSync(path.join(ROOT,'migrations',file),'utf8'));
policySql.exec(`CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);INSERT INTO saas_tenants VALUES('api-fixture-tenant','active');
 CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);INSERT INTO saas_licenses VALUES('api-fixture-tenant',0,NULL);
 CREATE TABLE saas_enterprise_controls(tenant_id TEXT,control_key TEXT,policy TEXT,PRIMARY KEY(tenant_id,control_key));`);
const env={DB:adapter(sql),CACHE:{},PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_DB:adapter(policySql),PAYMENT_POLICY_TENANT_ID:tenant,NID_ENCRYPTION_KEY:'31'.repeat(32),ERP_INSTALL_ORIGIN:ORIGIN};
const context={cloudflare:{env}};let expectations=0;
const fixture=(index=1)=>({name:'Synthetic node '+index,vpnEndpoint:`vpn-${index}.fixture.invalid`,publicAddress:`8.8.4.${index}`,controlOrigin:`https://control-${index}.fixture.invalid:8443`,controlPort:8443,hostId:'fixture-'+index,namespace:'jrt-fixture-'+index,subnetCidr:'10.80.1.0/24',gateway:'10.80.1.1',allowedPorts:[{protocol:'wireguard',transport:'udp',port:51820},{protocol:'l2tp_ike',transport:'udp',port:500},{protocol:'l2tp_nat_t',transport:'udp',port:4500},{protocol:'sstp',transport:'tcp',port:443},{protocol:'openvpn',transport:'tcp',port:1194},{protocol:'controller',transport:'tcp',port:8443}]});
const draft=node=>Object.fromEntries(Object.keys(fixture()).map(key=>[key,node[key]]));
function request(body,{url='/api/network/vpn-nodes',method='POST',headers={},cf=false}={}){const result=new Request(ORIGIN+url,{method,headers:{Origin:ORIGIN,'Content-Type':'application/json',...headers},...(method==='GET'?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});if(cf)Object.defineProperty(result,'cf',{value:{colo:'fixture'}});return result;}
async function call(body,options={}){const req=request(body,options),handler=options.method==='GET'?api.loader:api.action;const response=await handler({request:req,context});assert.match(response.headers.get('Cache-Control'),/^private, no-store(?:, max-age=0)?$/);const data=await response.json();return {response,data};}
async function enrollCall(body,options={}){const response=await enroll.action({request:request(body,{url:'/api/network/vpn-nodes/enroll',...options}),context});return {response,data:await response.json()};}
async function expect(call,status){const result=await call;assert.equal(result.response.status,status,JSON.stringify(result.data));if(status>=400){assert.equal(typeof result.data.error,'string');assert(!JSON.stringify(result.data).includes(env.NID_ENCRYPTION_KEY));}expectations++;return result.data;}
const setHidden=(keys,role='admin')=>sql.prepare('INSERT INTO network_workspace_visibility VALUES(?,?,?) ON CONFLICT(tenant_id,role) DO UPDATE SET disabled_json=excluded.disabled_json').run(tenant,role,JSON.stringify(keys));
const setFeature=value=>sql.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('enterprise.'+tenant+'.network_device_workspace',value);
const count=table=>Number(sql.prepare('SELECT COUNT(*) count FROM '+table).get().count);
const latest=id=>registry.loadVpnNodePublic(env,admin,id);
const grantBody=grant=>({nodeId:grant.node.id,revision:grant.node.revision,token:grant.enrollmentCommand.token,phase:'prepare'});
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'vpn-node-api-fixture-'));fs.chmodSync(temporary,0o700);
const openssl=(...args)=>execFileSync('openssl',args,{cwd:temporary,stdio:['ignore','pipe','pipe']});
async function main(){
 session=null;await expect(call(null,{method:'GET'}),401);session={...admin,role:'staff',staffId:2};await expect(call(null,{method:'GET'}),403);session={...admin,permissions:[]};await expect(call(null,{method:'GET'}),403);session=admin;
 for(const table of ['enterprise_staff_scopes','staff_branch_scopes']){sql.exec('INSERT INTO '+table+' VALUES(1)');await expect(call(null,{method:'GET'}),403);sql.exec('DELETE FROM '+table);}
 sql.exec('UPDATE staff SET is_active=0 WHERE id=1');await expect(call(null,{method:'GET'}),403);sql.exec('UPDATE staff SET is_active=1 WHERE id=1');
 setFeature('off');await expect(call(null,{method:'GET'}),404);setFeature('on');menuVisible=false;await expect(call(null,{method:'GET'}),404);menuVisible=true;
 setHidden(['vpn.workspace']);await expect(call(null,{method:'GET'}),404);setHidden([]);
 for(const hidden of ['vpn.workspace','feature.network_device_workspace']){policySql.prepare('INSERT INTO saas_enterprise_controls VALUES(?,?,?)').run(tenant,hidden,'locked');await expect(call(null,{method:'GET'}),404);policySql.exec('DELETE FROM saas_enterprise_controls');}
 await expect(call({operation:'save',draft:fixture()},{headers:{Origin:'https://foreign.fixture.invalid'}}),403);
 await expect(call({operation:'save',draft:fixture()},{method:'PUT'}),403);
 await expect(call({operation:'save',draft:fixture()},{headers:{'Content-Type':'text/plain'}}),415);
 await expect(call('{invalid'),400);await expect(call('"'+('বাংলা'.repeat(40000))+'"',{headers:{'Content-Length':'2'}}),400);
 await expect(call({operation:'save',tenantId:'foreign',draft:fixture()}),400);assert.equal(count('vpn_nodes'),0);
 for(const disabled of ['vpn.action.add','action.add','vpn.section.details']){setHidden([disabled]);await expect(call({operation:'save',draft:fixture()}),403);}setHidden([]);
 let node=(await expect(call({operation:'save',draft:fixture()}),200)).node;assert.equal(node.lifecycle,'draft');
 const foreignId=crypto.randomUUID();sql.prepare('INSERT INTO vpn_nodes SELECT ?,?,config_json,host_id,public_address,lifecycle,revision,configuration_revision,configuration_sha256,enrollment_json,health_json,secrets_ciphertext,change_id,created_at_ms,updated_at_ms,updated_by FROM vpn_nodes WHERE id=?').run('foreign-tenant',foreignId,node.id);
 await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+foreignId}),404);
 setHidden(['vpn.action.refresh']);await expect(call(null,{method:'GET'}),403);await expect(call(null,{method:'GET',url:'/network/vpn-nodes'}),200);setHidden([]);
 for(const [disabled,change] of [['vpn.field.publicAddress',{publicAddress:'8.8.8.8'}],['vpn.protocol.wireguard',{allowedPorts:node.allowedPorts.map(p=>p.protocol==='wireguard'?{...p,port:51821}:p)}],['vpn.field.port.sstp',{allowedPorts:node.allowedPorts.map(p=>p.protocol==='sstp'?{...p,port:444}:p)}],['vpn.section.protocols',{allowedPorts:node.allowedPorts.filter(p=>p.protocol!=='openvpn')}],['vpn.protocol.controller',{controlPort:9443,controlOrigin:'https://control-1.fixture.invalid:9443',allowedPorts:node.allowedPorts.map(p=>p.protocol==='controller'?{...p,port:9443}:p)}]]){setHidden([disabled]);await expect(call({operation:'save',id:node.id,revision:node.revision,draft:{...draft(node),...change}}),403);}
 setHidden(['vpn.field.publicAddress','vpn.field.allowedPorts','vpn.protocol.wireguard']);
 const reordered={...draft(node),name:'Preserve hidden values',allowedPorts:[...node.allowedPorts].reverse().map(p=>({port:p.port,transport:p.transport,protocol:p.protocol}))};delete reordered.publicAddress;
 node=(await expect(call({operation:'save',id:node.id,revision:node.revision,draft:reordered}),200)).node;assert.equal(node.publicAddress,fixture().publicAddress);
 setHidden([]);await expect(call({operation:'save',id:node.id,revision:node.revision-1,draft:draft(node)}),409);
 for(const disabled of ['vpn.section.ingress','vpn.action.check_ingress']){setHidden([disabled]);await expect(call({operation:'check_ingress',id:node.id,revision:node.revision}),403);}assert.equal(probeCalls,0);setHidden([]);
 let checked=await expect(call({operation:'check_ingress',id:node.id,revision:node.revision}),200);assert.equal(checked.ingress.checks.length,6);assert.equal(checked.node.health,null);
 await expect(call({operation:'check_ingress',id:node.id,revision:node.revision}),429);
 const imported={schemaVersion:1,nodeId:node.id,configurationRevision:node.configurationRevision,configurationSha256:node.configurationSha256,publicAddress:node.publicAddress,vpnEndpoint:node.vpnEndpoint,observedAt:new Date().toISOString(),document:{ingressSecurityRules:[]}};
 for(const disabled of ['vpn.section.import','vpn.section.ingress','vpn.action.import_diagnostic']){setHidden([disabled]);await expect(call({operation:'import_diagnostic',id:node.id,revision:node.revision,diagnosticKind:'oci',diagnostic:imported}),403);}setHidden([]);
 await expect(call({operation:'import_diagnostic',id:node.id,revision:node.revision,diagnosticKind:'oci',diagnostic:{...imported,configurationSha256:'0'.repeat(64)}}),400);
 const importedResult=await expect(call({operation:'import_diagnostic',id:node.id,revision:node.revision,diagnosticKind:'oci',diagnostic:imported}),200);assert.equal(importedResult.node.health,null);assert.equal(importedResult.ingress.externalIngressVerified,false);
 setHidden(['vpn.protocol.wireguard','vpn.field.port.sstp','vpn.section.import']);const hiddenReport=await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+node.id}),200);
 assert(!hiddenReport.ingress.checks.some(p=>['wireguard','sstp'].includes(p.protocol)));assert(!hiddenReport.ingress.templates.ufw.includes('51820'));assert(!hiddenReport.ingress.templates.ufw.includes('allow 443/tcp'));assert(!hiddenReport.ingress.importedCloudRules);
 assert(!hiddenReport.controller.protocols.some(p=>['wireguard','sstp'].includes(p.protocol)));
 setHidden(['vpn.section.firewall']);const noFirewall=await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+node.id}),200);assert.equal(noFirewall.ingress.templates.ufw,'');
 setHidden(['vpn.section.ingress']);const noIngress=await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+node.id}),200);assert(!noIngress.ingress&&!noIngress.controller&&!noIngress.probePlan);setHidden([]);
 beforeRun=query=>{if(query.startsWith('UPDATE vpn_node_diagnostics SET report_json'))sql.prepare('UPDATE vpn_node_diagnostics SET report_json=? WHERE node_id=?').run(JSON.stringify({...checked.ingress,syntheticConcurrentResult:true}),node.id);};
 await expect(call({operation:'import_diagnostic',id:node.id,revision:node.revision,diagnosticKind:'oci',diagnostic:imported}),409);
 sql.prepare('UPDATE vpn_node_diagnostics SET started_at_ms=0 WHERE node_id=?').run(node.id);await expect(call({operation:'import_diagnostic',id:node.id,revision:node.revision,diagnosticKind:'oci',diagnostic:imported}),409);
 probeHook=async old=>{node=await registry.saveVpnNode(env,admin,{...draft(old),name:'Changed during probe',id:old.id,revision:old.revision});};
 await expect(call({operation:'check_ingress',id:node.id,revision:node.revision}),409);assert.equal(sql.prepare('SELECT report_json FROM vpn_node_diagnostics WHERE node_id=?').get(node.id).report_json,null);
 sourceAvailable=false;const grantsBefore=count('vpn_node_enrollment_grants');await expect(call({operation:'enrollment',id:node.id,revision:node.revision}),503);assert.equal(count('vpn_node_enrollment_grants'),grantsBefore);sourceAvailable=true;
 setHidden(['vpn.section.enrollment']);await expect(call({operation:'enrollment',id:node.id,revision:node.revision}),403);setHidden([]);
 const grant=await expect(call({operation:'enrollment',id:node.id,revision:node.revision}),200);node=grant.node;assert(!grant.enrollmentCommand.command.includes(grant.enrollmentCommand.token));assert.equal(grant.enrollmentCommand.token.length,43);
 session=null;let prepared=await expect(enrollCall(grantBody(grant),{headers:{'CF-Connecting-IP':'1.1.1.1'}}),200);assert.equal(prepared.observedPublicAddress,null,'Untrusted portable header is not an observation');
 prepared=await expect(enrollCall(grantBody(grant),{cf:true,headers:{'CF-Connecting-IP':'1.1.1.1'}}),200);assert.equal(prepared.observedPublicAddress,'1.1.1.1');assert.notEqual(prepared.observedPublicAddress,node.publicAddress);assert.equal(prepared.externalIngressVerified,false);
 for(const hidden of ['vpn.workspace','vpn.section.enrollment','vpn.action.enrollment','action.edit']){setHidden([hidden]);await expect(enrollCall(grantBody(grant)),hidden==='vpn.workspace'?404:403);}setHidden([]);
 setFeature('off');await expect(enrollCall(grantBody(grant)),404);setFeature('on');menuVisible=false;await expect(enrollCall(grantBody(grant)),404);menuVisible=true;
 setHidden(['vpn.section.enrollment'],'super_admin');sql.exec("UPDATE staff SET role='super_admin' WHERE id=1");await expect(enrollCall(grantBody(grant)),403);sql.exec("UPDATE staff SET role='admin' WHERE id=1");setHidden([],'super_admin');
 for(const mutation of ['UPDATE staff SET is_active=0 WHERE id=1',"UPDATE staff SET role='staff' WHERE id=1",'INSERT INTO enterprise_staff_scopes VALUES(1)','INSERT INTO staff_branch_scopes VALUES(1)']){sql.exec(mutation);await expect(enrollCall(grantBody(grant)),409);sql.exec("UPDATE staff SET is_active=1,role='admin' WHERE id=1;DELETE FROM enterprise_staff_scopes;DELETE FROM staff_branch_scopes");}
 await expect(enrollCall({...grantBody(grant),revision:node.revision-1}),409);await expect(enrollCall({...grantBody(grant),token:crypto.randomBytes(32).toString('base64url')}),409);
 await expect(enrollCall({...grantBody(grant),tenantId:'foreign'}),400);await expect(enrollCall('"'+('x'.repeat(24576))+'"',{headers:{'Content-Length':'2'}}),400);await expect(enrollCall(grantBody(grant),{headers:{'Content-Type':'text/plain'}}),415);
 openssl('req','-new','-newkey','rsa:3072','-nodes','-sha256','-subj','/CN=controller fixture','-addext','subjectAltName=DNS:control-1.fixture.invalid','-keyout','controller.key','-out','controller.csr.pem');
 const csrPem=fs.readFileSync(path.join(temporary,'controller.csr.pem'),'utf8'),responseKeys=await crypto.webcrypto.subtle.generateKey({name:'Ed25519'},true,['sign','verify']);
 const redemption={nodeId:node.id,revision:node.revision,token:grant.enrollmentCommand.token,csrPem,responseKeyId:'fixture-response',responsePublicKey:Buffer.from(await crypto.webcrypto.subtle.exportKey('raw',responseKeys.publicKey)).toString('base64url'),wireguardPublicKey:crypto.randomBytes(32).toString('base64')};
 await expect(enrollCall({...redemption,csrPem:'not a CSR'}),400);assert.equal(sql.prepare('SELECT consumed_at_ms FROM vpn_node_enrollment_grants WHERE node_id=? ORDER BY created_at_ms DESC LIMIT 1').get(node.id).consumed_at_ms,null);
 afterIdentity=()=>setHidden(['vpn.section.enrollment']);await expect(enrollCall(redemption),403);setHidden([]);assert.equal((await latest(node.id)).enrollment,null,'OFF after PKI generation leaves grant and node unconsumed');
 const race=await Promise.all([enrollCall(redemption,{cf:true,headers:{'CF-Connecting-IP':'1.1.1.1'}}),enrollCall(redemption)]);assert.equal(race.filter(r=>r.response.status===200).length,1);assert.equal(race.filter(r=>r.response.status===409).length,1);expectations+=2;
 const enrolled=race.find(r=>r.response.status===200).data;node=enrolled.node;assert(node.enrollment);assert.equal(node.lifecycle,'enrolling');assert(!JSON.stringify(enrolled).includes(grant.enrollmentCommand.token));assert(!JSON.stringify(enrolled).includes('PRIVATE KEY'));
 const privateNode=await registry.loadVpnNodePrivate(env,tenant,node.id);assert(privateNode.secrets.requestPrivateKeyPkcs8);assert(!JSON.stringify(enrolled).includes(privateNode.secrets.requestPrivateKeyPkcs8));assert(!sql.prepare('SELECT secrets_ciphertext FROM vpn_nodes WHERE id=?').get(node.id).secrets_ciphertext.includes(privateNode.secrets.requestPrivateKeyPkcs8));
 const issued=new crypto.X509Certificate(node.enrollment.certificatePem),issuer=new crypto.X509Certificate(node.enrollment.caPem);assert(issued.verify(issuer.publicKey));assert.equal(issued.checkHost('control-1.fixture.invalid'),'control-1.fixture.invalid');
 assert(issued.publicKey.export({type:'spki',format:'der'}).equals(crypto.createPublicKey(fs.readFileSync(path.join(temporary,'controller.key'))).export({type:'spki',format:'der'})));
 await expect(enrollCall(redemption),409);session=admin;
 await expect(call({operation:'activate',id:node.id,revision:node.revision,health:{signatureVerified:true,tlsVerified:true,hostReady:true,externalIngressVerified:true}}),409);
 for(const op of ['activate','disable','set_default']){setHidden(['vpn.section.activation']);await expect(call({operation:op,id:node.id,revision:node.revision}),403);}setHidden([]);
 const report={kind:'vpn-node-host-preparation',state:'incomplete',code:'dependency_review_required',directory:'/var/lib/erp-vpn-nodes/fixture',dependencyPlanSha256:null,packages:[],applyCommand:null,stages:[],activated:false,productionTunnelsVerified:false};
 sql.prepare('INSERT INTO vpn_node_host_reports VALUES(?,?,?,?,?,?,?)').run(tenant,node.id,node.configurationSha256,node.enrollment.responseKeyId,Date.now(),'fixture-public-nonce',JSON.stringify(report));
 assert((await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+node.id}),200)).hostReport);
 setHidden(['vpn.section.enrollment']);assert(!(await expect(call(null,{method:'GET',url:'/api/network/vpn-nodes?id='+node.id}),200)).hostReport);setHidden([]);
 console.log(`VPN node API tests passed: ${expectations} actual-handler responses; SQLite RBAC/tenant/OFF/CAS, bounded bodies, current grant policy, real CSR enrollment and single-use races.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{sql.close();policySql.close();fs.rmSync(temporary,{recursive:true,force:true});});
