import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateEnrollmentBundle,scopedDeviceHint,enrollCacheNode,loadPrivateGrantBundle} from './enroll.mjs';

const origin='https://erp.example.com';
const grant='enroll_'+'a'.repeat(64),stage='cache_'+'b'.repeat(64);
const makeBundle=(patch={})=>({schema_version:1,os:process.platform==='win32'?'windows':'ubuntu',enrollment_endpoint:'/api/cache/enroll',erp_origin:origin,enrollment_grant:grant,intent_id:'intent-test',node_id:'node-test',expires_at:new Date(Date.now()+10*60*1000).toISOString(),...patch});
const future=()=>new Date(Date.now()+3600000).toISOString();
const mockSuccess=()=>new Response(JSON.stringify({success:true,stage_key:stage,node_id:'node-test',license_expires_at:future()}));
const temp=()=>mkdtemp(join(tmpdir(),'cache-enroll-fixture-'));
const code=c=>e=>e?.code===c;
const nofile=path=>assert.rejects(lstat(path),e=>e.code==='ENOENT');

test('owner-bound HTTPS bundle validates origin, expiry, field shape and grant',()=>{
 const b=makeBundle();assert.equal(validateEnrollmentBundle(b,origin).node_id,'node-test');
 assert.throws(()=>validateEnrollmentBundle({...b,erp_origin:'https://attacker.example'},origin),code('ORIGIN_MISMATCH'));
 assert.throws(()=>validateEnrollmentBundle(b,'http://erp.example.com'),code('INVALID_TRUSTED_ORIGIN'));
 assert.throws(()=>validateEnrollmentBundle({...b,erp_origin:origin+'/?secret=bad'},origin),code('INVALID_TRUSTED_ORIGIN'));
 assert.throws(()=>validateEnrollmentBundle({...b,expires_at:new Date(0).toISOString()},origin),code('GRANT_EXPIRED_OR_INVALID'));
 assert.throws(()=>validateEnrollmentBundle({...b,expires_at:new Date(Date.now()+3600000).toISOString()},origin),code('GRANT_EXPIRED_OR_INVALID'));
 assert.throws(()=>validateEnrollmentBundle({...b,stage_key:stage},origin),code('INVALID_GRANT_BUNDLE'));
 assert.throws(()=>validateEnrollmentBundle({...b,enrollment_endpoint:'https://attacker.example/enroll'},origin),code('UNSUPPORTED_GRANT_DESCRIPTOR'));
 assert.throws(()=>validateEnrollmentBundle({...b,os:'not-this-os'},origin),code('UNSUPPORTED_GRANT_DESCRIPTOR'));
});
test('device hint is scoped pseudonymous UUID, not raw hardware or cross-grant ID',()=>{
 const raw='synthetic-hardware-serial-ABC';
 const a=validateEnrollmentBundle(makeBundle(),origin),b=validateEnrollmentBundle(makeBundle({enrollment_grant:'enroll_'+'c'.repeat(64)}),origin);
 const x=scopedDeviceHint(a,raw),y=scopedDeviceHint(b,raw);
 assert.match(x,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);assert.notEqual(x,y);assert.ok(!x.includes(raw));assert.equal(scopedDeviceHint(a,raw),x);
});
test('one owner-authorized grant POST, no raw device ID, stage/password staged private, no duplicate submission',async()=>{
 const dir=await temp(),calls=[],raw='synthetic-private-hardware-value';
 const fetcher=async(url,opts)=>{calls.push({url,opts});return mockSuccess();};
 const result=await enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:dir,localHardwareHint:raw,fetcher});
 assert.deepEqual(Object.keys(result).sort(),['installed','license_expires_at','node_id','success','traffic_mode']);assert.equal(result.installed,false);assert.equal(result.traffic_mode,'BYPASS');
 assert.equal(calls.length,1);assert.equal(calls[0].url.href,origin+'/api/cache/enroll');assert.equal(calls[0].opts.redirect,'error');assert.equal(calls[0].opts.headers.Authorization,'Bearer '+grant);
 const body=JSON.parse(calls[0].opts.body);assert.deepEqual(Object.keys(body),['device_id']);assert.ok(!calls[0].opts.body.includes(raw));
 const secretPath=join(dir,'erp-token.secret');assert.equal(await readFile(secretPath,'utf8'),stage);
 const password=await readFile(join(dir,'dashboard-password.secret'),'utf8');assert.ok(password.length>=32);assert.notEqual(password,stage);
 if(process.platform!=='win32')assert.equal((await lstat(secretPath)).mode&0o777,0o600);
 const marker=JSON.parse(await readFile(join(dir,'enrollment-state.json'),'utf8'));assert.equal(marker.status,'ENROLLED');
 const metadata=await readFile(join(dir,'enrollment-config.json'),'utf8');assert.ok(!metadata.includes(stage));assert.ok(!metadata.includes(grant));assert.ok(!JSON.stringify(result).includes(stage));
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:dir,localHardwareHint:raw,fetcher}),code('EXISTING_ENROLLMENT_HELD'));assert.equal(calls.length,1);
});
test('ambiguous network response and spent grant hold; no automatic recovery by UUID',async()=>{
 const a=await temp();let calls=0;
 const transport=async()=>{calls++;throw Error('fixture response dropped');};
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:a,fetcher:transport}),code('ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED'));
 assert.equal(JSON.parse(await readFile(join(a,'enrollment-state.json'),'utf8')).status,'UNKNOWN');await nofile(join(a,'erp-token.secret'));
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:a,fetcher:transport}),code('EXISTING_ENROLLMENT_HELD'));assert.equal(calls,1);
 const b=await temp();
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:b,fetcher:async()=>new Response('already consumed',{status:409})}),code('ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED'));await nofile(join(b,'erp-token.secret'));
 const c=await temp();
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:c,fetcher:async()=>new Response('invalid',{status:401})}),code('GRANT_REJECTED_OWNER_REISSUE_REQUIRED'));await nofile(join(c,'erp-token.secret'));
});
test('wrong origin, tampered response or insecure grant file never silently provisions',async()=>{
 const a=await temp();let calls=0;const fetcher=async()=>{calls++;return mockSuccess();};
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle({erp_origin:'https://attacker.example'}),dataDir:a,fetcher}),code('ORIGIN_MISMATCH'));assert.equal(calls,0);
 await assert.rejects(enrollCacheNode({trustedOrigin:origin,bundle:makeBundle(),dataDir:a,fetcher:async()=>new Response(JSON.stringify({success:true,stage_key:stage,node_id:'other-node',license_expires_at:future()}))}),code('ENROLLMENT_UNKNOWN_OWNER_RECOVERY_REQUIRED'));await nofile(join(a,'erp-token.secret'));
 const b=await temp(),file=join(b,'grant.json');await writeFile(file,JSON.stringify(makeBundle()),{mode:0o600,flag:'wx'});
 const loaded=await loadPrivateGrantBundle(file,origin);assert.equal(loaded.intent_id,'intent-test');
 if(process.platform!=='win32'){const insecure=join(b,'world.json');await writeFile(insecure,JSON.stringify(makeBundle()),{mode:0o644,flag:'wx'});await assert.rejects(loadPrivateGrantBundle(insecure,origin),code('PRIVATE_MODE_REQUIRED'));}
});
