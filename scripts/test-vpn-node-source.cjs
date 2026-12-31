#!/usr/bin/env node
/* Actual shipped-source bytes and Worker fetch boundary. The Python companion
 * exercises source staging and the generated shell using local command doubles. */
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),ts=require('typescript');
const {execFileSync}=require('node:child_process'),ROOT=path.resolve(__dirname,'..'),ORIGIN='https://erp.fixture.invalid',ID='11111111-2222-4333-8444-555555555555';
const subject=fs.readFileSync(path.join(ROOT,'app/lib/vpn-node-source.server.ts'),'utf8'),imports=Object.fromEntries(fs.readdirSync(path.join(ROOT,'tools/router-tunnel-host')).filter(name=>name.endsWith('.py')).map(name=>['../../tools/router-tunnel-host/'+name,fs.readFileSync(path.join(ROOT,'tools/router-tunnel-host',name),'utf8')]));
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function compile(file,source,require,globals={}){
 const exports={};vm.runInNewContext(ts.transpileModule(source,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,
  {exports,require,crypto:crypto.webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,URL,Request,Response,Headers,Error,Date,atob,btoa,console,setTimeout,clearTimeout,...globals},{filename:file});return exports;
}
function loadSource(shipped=imports){return compile('vpn-node-source.server.ts',subject.replace(/import\.meta\.glob\([^;\n]+\)/,'__fixtureShipped'),()=>{throw Error('Unexpected source import');},{__fixtureShipped:shipped});}
const source=loadSource(),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'vpn-node-source-test-'));fs.chmodSync(temporary,0o700);
let boundaries=0;
async function main(){
 const artifacts=await source.vpnNodeSourceArtifacts(),bundle=JSON.parse(artifacts.bundle);
 assert.equal(bundle.schemaVersion,1);assert.equal(bundle.files.length,11);assert.equal(sha(artifacts.bootstrap),artifacts.bootstrapSha256);assert.equal(sha(artifacts.bundle),artifacts.bundleSha256);
 assert.equal(bundle.files.find(file=>file.path==='onboard.py').content,artifacts.bootstrap);
 for(const file of bundle.files){assert.equal(sha(file.content),file.sha256);assert.equal(file.content,imports['../../tools/router-tunnel-host/'+file.path]);}
 const withUnrelated=loadSource({...imports,'../../tools/router-tunnel-host/unrelated.py':'raise RuntimeError("unrelated helper")'});
 assert.equal((await withUnrelated.vpnNodeSourceArtifacts()).bundle,artifacts.bundle,'Unlisted helpers cannot enter the privileged bundle');
 for(const name of ['onboard.py','control.py','ingress.py']){const incomplete={...imports};delete incomplete['../../tools/router-tunnel-host/'+name];await assert.rejects(loadSource(incomplete).vpnNodeSourceArtifacts(),/source is unavailable/);}
 for(const kind of ['bootstrap','bundle']){
  const hash=artifacts[kind+'Sha256'],url=ORIGIN+'/downloads/vpn-node-'+(kind==='bootstrap'?'bootstrap.py':'bundle.json');
  const get=await source.serveVpnNodeSource(new Request(url+'?sha256='+hash),kind);
  assert.equal(get.status,200);assert.equal(await get.text(),artifacts[kind]);assert.equal(get.headers.get('X-Content-SHA256'),hash);assert.match(get.headers.get('Cache-Control'),/public, max-age=31536000, immutable/);assert.equal(get.headers.get('X-Content-Type-Options'),'nosniff');
  const head=await source.serveVpnNodeSource(new Request(url+'?sha256='+hash,{method:'HEAD'}),kind);assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal(head.headers.get('X-Content-SHA256'),hash);
  for(const query of ['', '?sha256='+'f'.repeat(64),'?sha256='+hash+'&sha256='+hash,'?sha256='+hash+'&next=https://untrusted.invalid']){
   const stale=await source.serveVpnNodeSource(new Request(url+query),kind);assert.equal(stale.status,409);assert.equal(stale.headers.get('Cache-Control'),'no-store');assert(!(await stale.text()).includes(artifacts.bootstrap));boundaries++;
  }
  for(const method of ['POST','PUT','DELETE']){assert.equal((await source.serveVpnNodeSource(new Request(url+'?sha256='+hash,{method}),kind)).status,405);boundaries++;}
 }
 const command=await source.vpnNodeEnrollmentCommand(ORIGIN,ID,2);execFileSync('bash',['-n'],{input:command});
 assert(command.indexOf('set +x')<command.indexOf('vpn_node_grant'));assert(command.includes('--grant-stdin'));assert(!command.includes('--grant-token'));
 for(const [origin,id,revision] of [[ORIGIN+'/',ID,2],['http://erp.fixture.invalid',ID,2],['https://name:secret@erp.fixture.invalid',ID,2],[ORIGIN,'-'.repeat(36),2],[ORIGIN,ID,0],[ORIGIN,ID,1.5]]){await assert.rejects(source.vpnNodeEnrollmentCommand(origin,id,revision));boundaries++;}
 fs.writeFileSync(path.join(temporary,'bundle.json'),artifacts.bundle,{mode:0o600});fs.writeFileSync(path.join(temporary,'bootstrap.py'),artifacts.bootstrap,{mode:0o600});
 fs.writeFileSync(path.join(temporary,'fixture.json'),JSON.stringify({root:ROOT,origin:ORIGIN,id:ID,revision:2,command,bootstrapSha256:artifacts.bootstrapSha256,bundleSha256:artifacts.bundleSha256}),{mode:0o600});
 const result=execFileSync('python3',['-I','-B',path.join(ROOT,'scripts/fixtures/vpn-node-source-driver.py'),temporary],{stdio:['ignore','pipe','pipe'],timeout:20000}).toString();assert.match(result,/cross-language staging and masked shell passed/);
 // Run the actual Worker boundary with an unauthenticated session. Framework
 // dispatch is a marker; these independently authenticated route handlers have
 // their own API/PKI/signature tests.
 const workerFile=path.join(ROOT,'workers/app.ts'),workerText=fs.readFileSync(workerFile,'utf8'),workerImports={};let dispatched=0;
 for(const item of ts.createSourceFile(workerFile,workerText,ts.ScriptTarget.Latest,true).statements){if(ts.isImportDeclaration(item)){const name=item.moduleSpecifier.text;workerImports[name]=new Proxy({},{get(_target,key){return()=>{throw Error('Unexpected Worker dependency '+name+':'+String(key));};}});}}
 const access=require('./fixtures/cascade-route-fixture.cjs');
 workerImports['../app/lib/module-access.server']=access.moduleAccess;
 workerImports['../app/lib/transfer-access.server']=access.transferAccess;
 workerImports['../app/lib/commercial-license.server']={commercialGate:async()=>null};
workerImports['../app/lib/installation-guard.server']={installationGate:async()=>null};
 workerImports['../app/lib/auth.server']={...access.auth,getStaffSession:async()=>null,beginStaffVerification(){},shareStaffVerification(){},SessionReadUnavailable:class extends Error{}};
 workerImports['../app/lib/hardware-permissions']=compile('hardware-permissions.ts',fs.readFileSync(path.join(ROOT,'app/lib/hardware-permissions.ts'),'utf8'),()=>{throw Error('Unexpected hardware import');});
 workerImports['react-router']={createRequestHandler:()=>async()=>{dispatched++;return new Response('independently authenticated route dispatcher',{status:218});}};
 const worker=compile(workerFile,workerText.replaceAll('import.meta.env','({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})'),name=>{assert(Object.hasOwn(workerImports,name),'Unexpected Worker import '+name);return workerImports[name];}).default;
 const fetch=(route,method='GET')=>worker.fetch(new Request(ORIGIN+route,{method}),{},{}),publicPosts=['/api/network/vpn-nodes/enroll','/api/network/vpn-nodes/host-report'];
 for(const route of publicPosts){
  assert.equal((await fetch(route,'POST')).status,218);boundaries++;
  for(const candidate of [route,route+'.data',route+'/',route+'/extra']){
   for(const method of ['GET','HEAD','POST','PUT']){if(candidate===route&&method==='POST')continue;const before=dispatched;assert.equal((await fetch(candidate,method)).status,401,candidate+' '+method);assert.equal(dispatched,before);boundaries++;}
  }
 }
 for(const route of ['/downloads/vpn-node-bootstrap.py','/downloads/vpn-node-bundle.json']){
  for(const method of ['GET','HEAD']){assert.equal((await fetch(route,method)).status,218);boundaries++;}
  for(const [candidate,method] of [[route,'POST'],[route+'.data','GET'],[route+'/extra','GET']]){const before=dispatched;assert.notEqual((await fetch(candidate,method)).status,218);assert.equal(dispatched,before);boundaries++;}
 }
 for(const route of ['/api/network/vpn-nodes','/api/network/vpn-nodes/activate']){for(const method of ['GET','POST']){const before=dispatched;assert.equal((await fetch(route,method)).status,401);assert.equal(dispatched,before);boundaries++;}}
 console.log('VPN source delivery tests passed: '+boundaries+' source/Worker boundaries; exact TS-to-Python bundle, immutable hashes, root staging, stale/duplicate pins and masked stdin grant under inherited xtrace.');
}
main().catch(error=>{console.error(error);if(error.stderr)console.error(error.stderr.toString());process.exitCode=1;}).finally(()=>fs.rmSync(temporary,{recursive:true,force:true}));
