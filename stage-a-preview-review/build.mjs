#!/usr/bin/env node
// Preview-only deployment driver. This file is invoked ONLY by the isolated Stage A Worker Builds root.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,copyFileSync,existsSync,readdirSync} from 'node:fs';
import {dirname,resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
const folder=dirname(fileURLToPath(import.meta.url)),root=resolve(folder,'..');process.chdir(root);
const BASE_COMMIT='9e1680d19b8703652a287a4e91b45f8ca82938a3',BASE_TREE='0cc0ac392ffbdf23ab5d82aaaeeaa767d3e9eb43',FOLDER='stage-a-preview-review',NAME='stage-jupiterbd-pr30-review',ORIGIN='https://stage-jupiterbd-pr30-review.josimbd.workers.dev',ISSUER='https://jupiterbd.cloudflareaccess.com',STAGE_DB='46e82ca2-1691-435d-97a2-2fd1e1f2c022';
const hash=data=>createHash('sha256').update(data).digest('hex');
function run(cmd,args,options={}){const result=spawnSync(cmd,args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024,...options});if(result.status!==0||result.error)throw Error(`Stage A command failed: ${cmd} ${args[0]??''}: ${result.status??result.error?.message}`);return result.stdout;}
function exactSource(){
 const head=run('git',['rev-parse','HEAD']).trim();assert.match(head,/^[a-f0-9]{40}$/);
 assert.equal(run('git',['status','--porcelain','--untracked-files=no']).trim(),'','Tracked preview source was modified');
 const entries=run('git',['ls-tree','-z','HEAD']).split('\0').filter(Boolean),extension=entries.filter(x=>x.endsWith('\t'+FOLDER));assert.equal(extension.length,1,'Preview review directory missing or ambiguous');assert.match(extension[0],/^040000 tree [a-f0-9]{40}\t/);
 const original=entries.filter(x=>!x.endsWith('\t'+FOLDER));const rootTree=run('git',['mktree','-z'],{input:original.join('\0')+'\0'}).trim();assert.equal(rootTree,BASE_TREE,'Native merged tree drift outside reviewed top-level preview folder');
 return {sourceCommit:BASE_COMMIT,sourceTree:rootTree,wrapperCommit:head};
}
function stageConfig(){
 const mode=process.env.STAGE_A_PREVIEW_MODE;assert.ok(['inert','qualified'].includes(mode),'Explicit STAGE_A_PREVIEW_MODE=inert or qualified required');
 const aud=(process.env.STAGE_A_ACCESS_AUDIENCE??'').trim(),owner=(process.env.STAGE_A_OWNER_EMAIL??'').trim();
 if(mode==='inert'){assert.equal(aud,'','Do not supply Access AUD for inert build');assert.equal(owner,'','Do not supply owner email for inert build');}else{assert.match(aud,/^[a-f0-9]{64}$/i,'Verified Access AUD required');assert.match(owner,/^[^\s@]+@[^\s@]+\.[^\s@]+$/,'Verified owner email required');assert.ok(!/\.(?:invalid|test|example|localhost)$/i.test(owner),'Fixture owner address prohibited');}
 const config=JSON.parse(readFileSync(join(folder,'wrangler.jsonc'),'utf8'));config.main='./workers/preview-entry.ts';config.assets.directory='./build/client';config.vars.PREVIEW_ACCESS_AUDIENCE=aud;config.vars.PREVIEW_OWNER_EMAIL=owner;
 assert.equal(config.name,NAME);assert.equal(config.workers_dev,false);assert.equal(config.preview_urls,false);assert.deepEqual(config.d1_databases,[{binding:'DB',database_name:'stage-jupiterbd-isp-a-db',database_id:STAGE_DB}]);
 assert.deepEqual(config.vars,{PREVIEW_ORIGIN:ORIGIN,PREVIEW_ACCESS_ISSUER:ISSUER,PREVIEW_ACCESS_AUDIENCE:aud,PREVIEW_OWNER_EMAIL:owner,PREVIEW_SOURCE_COMMIT:BASE_COMMIT,PREVIEW_SOURCE_TREE:BASE_TREE,ERP_INSTALL_ORIGIN:ORIGIN,STAFF_WEBAUTHN_ORIGIN:ORIGIN,STAFF_SESSION_D1_MODE:'authoritative',PAYMENT_POLICY_MODE:'owner_standalone'});
 for(const key of ['r2_buckets','kv_namespaces','services','routes','triggers','secrets','durable_objects','queues','unsafe'])assert.ok(!config[key],`Forbidden preview configuration: ${key}`);
 return {mode,config};
}
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(item=>{const p=join(dir,item.name);return item.isDirectory()?files(p):[p]});}
function verifyArtifact(identity,{mode,config}){
 const built=JSON.parse(readFileSync('build/server/wrangler.json','utf8'));assert.equal(built.name,NAME);assert.equal(built.main,'index.js');assert.equal(built.workers_dev,false);assert.equal(built.preview_urls,false);assert.equal(built.upload_source_maps,false);assert.equal(built.no_bundle,true);assert.equal(built.assets.directory,'../client');assert.equal(built.d1_databases.length,1);assert.equal(built.d1_databases[0].binding,'DB');assert.equal(built.d1_databases[0].database_id,STAGE_DB);assert.equal(built.d1_databases[0].database_name,'stage-jupiterbd-isp-a-db');assert.deepEqual(built.vars,config.vars);const empty=value=>value===undefined||value===null||Array.isArray(value)&&value.length===0||typeof value==='object'&&!Array.isArray(value)&&Object.values(value).every(empty);for(const key of ['r2_buckets','kv_namespaces','services','routes','triggers','secrets','durable_objects','queues','unsafe','workflows','migrations','exports','cloudchamber','send_email','connect','vectorize','ai','ai_search_namespaces','ai_search','agent_memory','hyperdrive','analytics_engine_datasets','dispatch_namespaces','mtls_certificates','pipelines','k2','secrets_store_secrets','artifacts','unsafe_hello_world','flagship','worker_loaders','ratelimits','vpc_services','vpc_networks','logfwdr','tail_consumers','containers','browser','images'])assert.ok(empty(built[key]),`Unexpected generated binding/route: ${key}`);assert.deepEqual(built.assets,{directory:'../client'});assert.deepEqual(built.compatibility_flags,['nodejs_compat']);assert.equal(built.compatibility_date,'2026-10-23');assert.deepEqual(built.observability,{enabled:false});
 const baseline=JSON.parse(readFileSync(join(folder,'native-assets-baseline.json'),'utf8')),paths=files('build/client').concat(files('build/server')).map(p=>relative(root,resolve(p)).replaceAll('\\','/')).sort();assert.ok(paths.includes('build/server/index.js')&&paths.includes('build/server/wrangler.json'),'Preview entry/config missing');const natives=paths.filter(p=>!['build/server/index.js','build/server/wrangler.json'].includes(p));assert.equal(baseline.algorithm,'sha256-base64url-of-canonical-sorted-path-sha256-map');assert.equal(natives.length,baseline.count,'Native Vite output inventory count differs');const nativeMap=Object.fromEntries(natives.map(path=>[path,hash(readFileSync(path))]));const nativeDigest=createHash('sha256').update(JSON.stringify(nativeMap)).digest('base64url');assert.equal(nativeDigest,baseline.digest,'Native asset path+content parity mismatch');
 const entry=readFileSync('build/server/index.js','utf8');assert.match(entry,/import\(["']\.\/assets\/app-[\w-]+\.js["']\)\.then\([\w$]+=>[\w$]+\.[\w$]+\)/,'Vite native dynamic namespace missing');assert.ok(entry.includes('redirect:"manual"')&&!entry.includes('redirect:"error"'),'Non-fail-closed JWKS redirect');assert.ok(entry.includes('X-Jupiter-Preview-Source-Commit')&&entry.includes('X-Jupiter-Preview-Source-Tree'),'Preview identity header missing');
 const manifest={identity,mode,worker:NAME,database:STAGE_DB,assets:paths.map(path=>({path,sha256:hash(readFileSync(path))}))};return manifest;
}
const arg=process.argv.slice(2);assert.ok(arg.length<=1&&(!arg.length||['--config-check','--artifact-check','--verify-upload-ready'].includes(arg[0])),'Invalid preview build option');assert.equal(Number(process.versions.node.split('.')[0]),22,'Node 22 required');assert.ok(Number(process.versions.node.split('.')[1])>=18,'Node22.18+ required');assert.equal(process.platform,'linux');
const identity=exactSource(),settings=stageConfig();
if(arg[0]==='--config-check'){console.log('PASS exact isolated preview configuration',JSON.stringify({identity,mode:settings.mode,name:NAME,database:STAGE_DB,workersDev:false,versionPreviews:false,assetPath:'./build/client',realOwnerValuesPrinted:false}));process.exit(0);}
if(arg[0]==='--artifact-check'){const actual=verifyArtifact(identity,settings);console.log('PASS exact local artifact parity (no upload manifest materialized)',hash(JSON.stringify(actual)));process.exit(0);}
if(arg[0]==='--verify-upload-ready'){
 const actual=verifyArtifact(identity,settings),saved=JSON.parse(readFileSync('stage-a-preview-build-manifest.json','utf8'));assert.deepEqual(actual,saved,'Build artifact or approved Access configuration changed before upload');console.log('PASS upload-only artifact exact manifest',hash(JSON.stringify(actual)));process.exit(0);
}
// Standard exact source preflight before the untracked preview wrapper overlay. Never relax the native guard.
run('npm',['ci','--include=dev','--include=optional','--no-audit','--no-fund'],{stdio:'inherit'});
run(process.execPath,['scripts/preflight.js','--bail'],{stdio:'inherit'});run(process.execPath,[join(folder,'test-preview-policy.mjs')],{stdio:'inherit'});run(process.execPath,['scripts/copy-ocr-assets.mjs'],{stdio:'inherit'});run('npm',['run','test:payment-logo'],{stdio:'inherit'});
for(const p of ['workers/preview-entry.ts','workers/preview-policy.mjs','wrangler.stage-a.generated.jsonc'])assert.ok(!existsSync(p),`Unexpected pre-existing generated overlay: ${p}`);
for(const p of ['preview-entry.ts','preview-policy.mjs'])copyFileSync(join(folder,p),join(root,'workers',p));writeFileSync('wrangler.stage-a.generated.jsonc',JSON.stringify(settings.config,null,2)+'\n',{flag:'wx'});
run(process.execPath,['node_modules/vite/bin/vite.js','build'],{env:{...process.env,ERP_WRANGLER_CONFIG:join(root,'wrangler.stage-a.generated.jsonc')},stdio:'inherit'});run(process.execPath,['scripts/check-production-output.mjs'],{stdio:'inherit'});
assert.deepEqual(exactSource(),identity);const manifest=verifyArtifact(identity,settings);writeFileSync('stage-a-preview-build-manifest.json',JSON.stringify(manifest,null,2)+'\n');console.log('PASS Stage A exact isolated build; files',manifest.assets.length,'native assets unchanged',manifest.assets.length-2,'manifest SHA256',hash(JSON.stringify(manifest)));
