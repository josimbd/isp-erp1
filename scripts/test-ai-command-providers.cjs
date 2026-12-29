const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const ts=require('typescript');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const src=path.join(root,'app/lib');
const sha=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
const stub={
 [path.join(src,'auth.server.ts')]:{digestHex:sha,isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin,getStaffSession:async(e)=>e.actor,hasPermission:(a,p)=>a.permissions.includes(p)},
 [path.join(src,'installation-identity.server.ts')]:{installationTenant:async(e)=>e.tenant},
 [path.join(src,'enterprise-controls.server.ts')]:{centralControls:async(e)=>e.policy},
 [path.join(src,'module-access.server.ts')]:{moduleAccess:async(e)=>({has:()=>e.entitled})},
 [path.join(src,'cascade.server.ts')]:{cascade:async(e)=>({pathLevel:()=>e.level,permission:p=>!e.denied?.includes(p)})},
 [path.join(src,'master-settings-access.server.ts')]:{tenantSettingsAdmin:async(e)=>e.owner},
};
const old=Module._extensions['.ts'];
Module._extensions['.ts']=function(m,file){
 if(stub[file]){m.exports=stub[file];return;}
 const r=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true,fileName:file});
 assert.equal(r.diagnostics.length,0,file);m._compile(r.outputText,file);
};
const i=require(path.join(src,'ai-command/identity.server.ts'));
const p=require(path.join(src,'ai-command/providers.server.ts'));
const vault=require(path.join(src,'payment-merchant-vault.server.ts'));
const db=new DatabaseSync(':memory:');
db.exec(fs.readFileSync(path.join(root,'migrations/2026-12-27-ai-command-center.sql'),'utf8'));
const adapter={prepare(sql){return {bind(...v){return {async run(){return {success:true,meta:{changes:Number(db.prepare(sql).run(...v).changes)}}},async all(){return {results:db.prepare(sql).all(...v)}},async first(){return db.prepare(sql).get(...v)||null}}}}},async batch(statements){db.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={DB:adapter,tenant:'tenant-a',entitled:true,owner:true,level:3,actor:{staffId:7,permissions:['ai.command.view','ai.command.configure','ai.command.operate','ai.command.approve','ai.command.release','ai.command.history']},PAYMENT_POLICY_MODE:'central_managed',policy:{'feature.ai_command_center':'allow'}};
const request=new Request('https://synthetic.invalid/settings/ai-command-center');
(async()=>{
 let passed=0;
 const check=async(name,fn)=>{await fn();console.log('PASS '+name);passed++};
 const denied=async(fn,status)=>assert.rejects(fn,e=>e instanceof Response&&e.status===status);
 const scope=()=>i.aiCommandScope(env,request,'configure');
 await check('default OFF and config discoverability, operations OFF',async()=>{let s=await scope();assert.equal(s.settings.enabled,0);assert(s.canConfigure);await denied(()=>i.aiCommandScope(env,request,'operate'),403)});
 await check('central grant missing / locked and role denial',async()=>{for(const policy of [{},{'feature.ai_command_center':'locked'}])await denied(()=>i.aiCommandScope({...env,policy},request,'configure'),403);await denied(()=>i.aiCommandScope({...env,owner:false},request,'configure'),403);await denied(()=>i.aiCommandScope({...env,level:1},request,'configure'),403)});
 await check('CSRF and bounded JSON',async()=>{await denied(()=>i.aiCommandInput(new Request(request.url,{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}})),403);await denied(()=>i.aiCommandInput(new Request(request.url,{method:'POST',body:'{"x":"123"}',headers:{'Content-Type':'application/json','Origin':new URL(request.url).origin}}),3),413)});
 await check('local create verified and external create disabled',async()=>{await p.applyAiProviderOperation(await scope(),{operation:'create',display_name:'Local',adapter_kind:'LOCAL_RULES',enabled:true});await p.applyAiProviderOperation(await scope(),{operation:'create',display_name:'External',adapter_kind:'OPENAI',billing_mode:'FREE_ONLY',model_ref:'model-ref'});let rows=await p.aiCommandProviders(await scope());assert.equal(rows.length,2);assert.equal(rows[0].verification_state,'VERIFIED');assert.equal(rows[0].enabled,1);assert.equal(rows[1].enabled,0);assert.equal(rows[1].verification_state,'UNVERIFIED')});
 const local=()=>p.aiCommandProviders(scopeSync).then(x=>x.find(r=>r.adapter_kind==='LOCAL_RULES'));
 const scopeSync=await scope();
 const external=()=>p.aiCommandProviders(scopeSync).then(x=>x.find(r=>r.adapter_kind==='OPENAI'));
 await check('external enable, arbitrary URL blocked',async()=>{let r=await external();await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'update',provider_id:r.provider_id,revision:r.revision,enabled:true}),409);await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'create',display_name:'X',adapter_kind:'CUSTOM_HTTPS',approved_endpoint_ref:'https://synthetic.invalid'}),400)});
 await check('tenant cannot enumerate or edit another provider',async()=>{let r=await external(),other=await i.aiCommandScope({...env,tenant:'tenant-b'},request,'configure');assert.deepEqual(await p.aiCommandProviders(other),[]);await denied(()=>p.applyAiProviderOperation(other,{operation:'update',provider_id:r.provider_id,revision:r.revision,display_name:'changed'}),404)});
 await check('dedicated vault unavailable -> closed',async()=>{let r=await external();await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'credential',provider_id:r.provider_id,revision:r.revision,credentials:{api_key:'fixture'}}),503)});
 await check('fixture encryption AAD, disabled credential, no reveal and wrong tenant fails',async()=>{let r=await external(),key='ab'.repeat(32),s={...scopeSync,env:{...env,AI_VAULT_ROOT_KEY:key}};await p.applyAiProviderOperation(s,{operation:'credential',provider_id:r.provider_id,revision:r.revision,credentials:{api_key:'fixture-secret'}});let envelope=db.prepare('SELECT * FROM ai_provider_credentials').get();assert(!JSON.stringify(envelope).includes('fixture-secret'));assert.equal(envelope.enabled,0);r=await external();assert.equal(r.credential_configured,1);assert(!JSON.stringify(r).includes('encrypted_credentials'));const rev=await sha(JSON.stringify([r.adapter_kind,r.approved_endpoint_ref,r.endpoint_url,r.model_ref,r.billing_mode]));const aad=['ai-command-v1',env.tenant,r.provider_id,r.adapter_kind,rev,1];assert.equal((await vault.decryptMerchantScoped(envelope,key,aad)).api_key,'fixture-secret');await assert.rejects(vault.decryptMerchantScoped(envelope,key,[...aad.slice(0,1),'tenant-b',...aad.slice(2)]))});
 await check('reorder unique atomically, stale and cross-scope IDs reject',async()=>{let a=await local(),b=await external();await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'reorder',revision:1,provider_ids:[a.provider_id,'other']}),409);await p.applyAiProviderOperation(scopeSync,{operation:'reorder',revision:1,provider_ids:[b.provider_id,a.provider_id]});const rows=await p.aiCommandProviders(scopeSync);assert.equal(rows[0].provider_id,b.provider_id);assert.equal(rows[1].provider_id,a.provider_id);await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'update',provider_id:a.provider_id,revision:a.revision,display_name:'changed'}),409)});
 await check('endpoint/model edit revokes stored envelope; retirement keeps history',async()=>{let r=await external();await p.applyAiProviderOperation(scopeSync,{operation:'update',provider_id:r.provider_id,revision:r.revision,model_ref:'replacement'});assert(db.prepare('SELECT revoked_at FROM ai_provider_credentials').get().revoked_at);r=await external();await p.applyAiProviderOperation(scopeSync,{operation:'retire',provider_id:r.provider_id,revision:r.revision});assert.equal((await p.aiCommandProviders(scopeSync)).length,1);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ai_provider_configs').get().n,2)});
 await check('local quota configuration, metadata audit and endpoint capability CRUD',async()=>{const a=await local(),now=Date.now();await p.applyAiProviderOperation(await scope(),{operation:'quota',provider_id:a.provider_id,revision:a.revision,metric:'LOCAL_REQUEST',local_cap:100,window_start_ms:now-1000,window_end_ms:now+100000});assert.equal((await local()).quotas[0].local_cap,100);assert(db.prepare("SELECT COUNT(*) AS n FROM ai_config_events WHERE tenant_id='tenant-a' AND actor_ref='staff:7' AND event_type='QUOTA_CAP_CONFIGURED'").get().n);await p.applyAiProviderOperation(await scope(),{operation:'create',display_name:'Custom candidate',adapter_kind:'CUSTOM_HTTPS',endpoint_url:'https://api.example.com/v1',model_ref:'configured-model',allowed_capabilities:['READ_DIAGNOSTIC'],billing_mode:'FREE_ONLY'});const custom=(await p.aiCommandProviders(await scope())).find(r=>r.adapter_kind==='CUSTOM_HTTPS');assert.equal(custom.enabled,0);assert.deepEqual(custom.allowed_capabilities,['READ_DIAGNOSTIC']);await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'create',display_name:'Unsafe',adapter_kind:'CUSTOM_HTTPS',endpoint_url:'https://127.0.0.1/'}),400)});
 await check('release repository metadata, encrypted token and execution refusal',async()=>{
  const release=require(path.join(root,'app/routes/api.ai-command.release.ts'));
  const req=body=>new Request('https://synthetic.invalid/api/ai-command/release',{method:'POST',headers:{Origin:'https://synthetic.invalid','Content-Type':'application/json'},body:JSON.stringify(body)});
  const invoke=async (body,envValue=env)=>release.action({request:req(body),context:{cloudflare:{env:envValue}}}).catch(e=>e);
  let result=await invoke({operation:'configure',repository:'fixture/repo',base_branch:'main',request_id:'fixture-config',expected_revision:0});assert.equal(result.status,200);let j=await result.json();assert.equal(j.available,false);assert.equal(j.connection.enabled,0);
  result=await invoke({operation:'credential',token:'fixture-token-only',request_id:'fixture-key',expected_revision:1});assert.equal(result.status,503);
  result=await invoke({operation:'credential',token:'fixture-token-only',request_id:'fixture-key2',expected_revision:1},{...env,AI_VAULT_ROOT_KEY:'ab'.repeat(32)});assert.equal(result.status,200);j=await result.json();assert.equal(j.connection.credential_stored,true);assert(!JSON.stringify(j).includes('fixture-token-only'));assert.equal(db.prepare('SELECT enabled FROM ai_release_credentials').get().enabled,0);
  result=await invoke({operation:'merge',request_id:'fixture-merge',expected_revision:1});assert.equal(result.status,409);
  result=await invoke({operation:'configure',repository:'fixture/repo',base_branch:'main',request_id:'fixture-stale',expected_revision:0});assert.equal(result.status,409);
 });
 await check('settings real action enable local only; external dispatch locked',async()=>{
  const settings=require(path.join(root,'app/routes/api.ai-command.settings.ts'));
  const post=body=>new Request('https://synthetic.invalid/api/ai-command/settings',{method:'POST',headers:{Origin:'https://synthetic.invalid','Content-Type':'application/json'},body:JSON.stringify(body)});
  const current=await scope();let result=await settings.action({request:post({revision:current.settings.revision,enabled:1}),context:{cloudflare:{env}}});assert.equal(result.status,200);assert.equal((await result.json()).settings.enabled,1);
  result=await settings.action({request:post({revision:(await scope()).settings.revision,provider_dispatch_enabled:1}),context:{cloudflare:{env}}});assert.equal(result.status,409);
 });
 await check('all named provider presets and Antigravity metadata-only',async()=>{
  const policy=require(path.join(src,'ai-command/compatible-connector-policy.ts'));
  assert.equal(policy.aiProviderPresets.length,12);
  for(const kind of ['GEMINI','GROQ','OPENROUTER','DEEPSEEK','OPENAI_COMPATIBLE','GOOGLE_ANTIGRAVITY']){
   const body={operation:'create',display_name:kind,adapter_kind:kind};
   if(kind==='OPENAI_COMPATIBLE')body.endpoint_url='https://provider.fixture.net/v1/chat/completions';
   await p.applyAiProviderOperation(await scope(),body);
  }
  const rows=await p.aiCommandProviders(await scope());
  const anti=rows.find(r=>r.adapter_kind==='GOOGLE_ANTIGRAVITY');
  assert.equal(anti.preset.connector,'UNSUPPORTED_INTERFACE');assert.equal(anti.enabled,0);
  await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'credential',provider_id:anti.provider_id,revision:anti.revision,credentials:{api_key:'fixture'}}),400);
  await denied(()=>p.applyAiProviderOperation(scopeSync,{operation:'update',provider_id:anti.provider_id,revision:anti.revision,endpoint_url:'https://provider.fixture.net/v1'}),400);
  for(const kind of ['GROQ','OPENROUTER','DEEPSEEK','OPENAI_COMPATIBLE']){
   const r=rows.find(p=>p.adapter_kind===kind);assert.equal(r.enabled,0);assert.equal(r.verification_state,'UNVERIFIED');
  }
 });
 await check('compatible request preparation rejects raw PII/credentials and requires exact approved endpoint',async()=>{
  const policy=require(path.join(src,'ai-command/compatible-connector-policy.ts'));
  const safe={category:'OPTICAL_SIGNAL',condition:'CRITICAL',purpose:'READ_DIAGNOSTIC',language:'BN_EN'};
  const endpoint='https://provider.fixture.net/v1/chat/completions';
  const input={adapter:'GROQ',configuredEndpoint:endpoint,platformApprovedEndpoint:endpoint,modelRef:'model-ref',summary:safe};
  const out=policy.prepareCompatibleRequest(input);assert.equal(out.status,'PREPARED_NOT_DISPATCHABLE');assert.equal(out.request.redirect,'error');assert.equal(out.request.credentials,'omit');assert(!out.request.headers.Authorization);
  for(const payload of [{...safe,customer_name:'raw person'},{...safe,api_key:'raw password'},{...safe,condition:'raw email@example.org'},{...safe,purpose:'DRAFT_RELEASE'}])assert.throws(()=>policy.prepareCompatibleRequest({...input,summary:payload}));
  assert.throws(()=>policy.prepareCompatibleRequest({...input,configuredEndpoint:'https://other.fixture.net/v1/chat/completions'}));
  assert.throws(()=>policy.prepareCompatibleRequest({...input,adapter:'GOOGLE_ANTIGRAVITY'}));
  for(const endpoint of ['http://provider.fixture.net','https://127.0.0.1/','https://[::1]/','https://localhost/','https://private.internal/','https://host.local/','https://user:pass'+'@'+'provider.fixture.net/','https://provider.fixture.net/?token=fixture','https://provider.fixture.net/#fragment','https://provider.fixture.net:8443/','https://provider.fixture.net/%2e%2e/private','https://provider.fixture.net/../private'])assert.throws(()=>policy.canonicalPublicHttps(endpoint),endpoint);
 });
 console.log(passed+' synthetic tests PASS; isolated in-memory SQLite and fixture vault only.');
})().catch(e=>{console.error(e);process.exitCode=1});
