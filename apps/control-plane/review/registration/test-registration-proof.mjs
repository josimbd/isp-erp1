import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {reviewRegistrationProvision} from './registration-proof.mjs';
import {freeRegistrationEnd} from '../../subscription-terms.mjs';
import {signPackage} from '../../isp-licenses.mjs';

// Bundle the actual ERP verifier (extensionless native imports), do not
// replace Ed25519 validation or the current module registry with mocks.
const bundled=await build({entryPoints:[new URL('../../../../app/server/license/verifier.ts',import.meta.url).pathname],bundle:true,write:false,platform:'node',format:'esm'});
const {verifyLicense}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
const pub=Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey)).toString('base64url');
const privateSigningKey=Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64');
const now=Date.UTC(2027,0,31,12),issued=now-60000;
const makeUuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const cfg={mode:'isolated-registration-review-v1',enabled:true,commercialAccountRef:'commercial-fixture',primaryAccountRef:'primary-fixture',domainSuffix:'isp.example.test',releaseSha:'1'.repeat(40),migrationSha256:'2'.repeat(64),licensePublicKey:pub,maxAllocationAgeMs:60000,protectedResources:['primary-worker',makeUuid(900),'primary-kv','primary-r2','primary-credentials']};
const job={instanceId:makeUuid(1),nonce:makeUuid(2)};
function fixture(){
 const claim={...job,registrationId:job.instanceId,requestKey:makeUuid(3),accountId:makeUuid(4),principalDigest:'3'.repeat(64),verifiedContactDigest:'3'.repeat(64),contactVerifiedAtMs:issued-60000,origin:'https://isp-a.isp.example.test',slotId:'slot-a',tenantId:'isp-a',companyName:'Synthetic ISP A',issuerTenantId:'issuer',serviceId:'erp',planId:'free-erp',planRevision:7,state:'provisioning'};
 const terms={tenantId:claim.tenantId,issuerTenantId:claim.issuerTenantId,serviceId:claim.serviceId,planId:claim.planId,planRevision:claim.planRevision,subjectTenantId:'issuer',enabled:true,revision:9,unit:'month',quantity:1,allowedModules:['clients','dashboard'],limits:{clients:100,routers:1,pops:1}};
 const {instanceId,nonce,registrationId,slotId,tenantId,origin,planRevision}=claim;
 const binding={instanceId,nonce,registrationId,slotId,tenantId,origin,planRevision};
 const allocation={...binding,allocationId:makeUuid(5),accountRef:cfg.commercialAccountRef,releaseSha:cfg.releaseSha,migrationSha256:cfg.migrationSha256,evidenceSha256:'5'.repeat(64),verifiedAtMs:now-1000,exclusiveReservation:true,dedicatedBindingsVerified:true,schemaMigrated:true,emptyGuardVerified:true,dnsTlsVerified:true,credentialIsolationVerified:true,resources:[['worker','worker-a'],['d1',makeUuid(6)],['kv','kv-a'],['r2','r2-a'],['credential_scope','credential-a']].map(([kind,resourceId])=>({kind,resourceId,tenantId,accountRef:cfg.commercialAccountRef}))};
 let grant=null,intent=null;
 const authority={qualified:true,readBrokerClaim:async()=>structuredClone(claim),readFreeTerms:async()=>structuredClone(terms),verifyReservedAllocation:async()=>structuredClone(allocation),readRegistrationGrant:async()=>structuredClone(grant),readSignedInstallIntent:async()=>structuredClone(intent)};
 const run=(patch={})=>reviewRegistrationProvision(job,{policy:cfg,authority,verifyLicense,clock:()=>now,...patch});
 async function qualify(){
  const pending=await run();assert.equal(pending.reason,'one_time_grant_not_qualified');
  // Synthetic future owner-approved immutable grant receipt ONLY. Real proposed
  // Stage1B schema below forbids all inserts until independently approved.
  grant={tenant_id:tenantId,subscription_id:'sub-a',issuer_tenant_id:claim.issuerTenantId,service_id:claim.serviceId,plan_id:claim.planId,subject_tenant_id:terms.subjectTenantId,policy_revision:terms.revision,registration_id:registrationId,grant_id:'grant-a',proof_sha256:pending.registrationProofSha256,issued_at_ms:issued,valid_until_ms:freeRegistrationEnd(issued,terms)};
  const claims={version:1,license_id:'lic-a',tenant_id:tenantId,client_name:claim.companyName,allowed_domains:[new URL(origin).hostname],allowed_modules:[...terms.allowedModules],expires_at:new Date(grant.valid_until_ms).toISOString(),issued_at_ms:issued,limits:{...terms.limits}};
  intent={...binding,allocationId:allocation.allocationId,grantId:grant.grant_id,contactDigest:claim.verifiedContactDigest,issuerState:'active',domainVerified:true,setupMode:'isolated-d1-v1',setupSecretDelivery:'server-only-vault',authorizationEvidenceSha256:'6'.repeat(64),expiresAtMs:now+60000,licenseToken:await signPackage(claims,privateSigningKey)};
  return {grant,intent,claims};
 }
 return {claim,terms,allocation,authority,run,qualify};
}

test('default OFF and insufficient current native broker claim fail closed without reading grant',async()=>{
 const f=fixture();assert.equal((await f.run({policy:{...cfg,enabled:false}})).reason,'review_not_configured');
 f.authority.readBrokerClaim=async()=>({instance_id:job.instanceId,job_nonce:job.nonce,slot_id:'slot-a',hostname:'isp-a.isp.example.test',plan_id:'free-erp',plan_revision:7});
 f.authority.readRegistrationGrant=()=>{throw Error('Must not reach grant')};
 assert.equal((await f.run()).reason,'broker_claim_unqualified');
});
test('same exact verified claim+free term+reserved assets returns stable review proof, no real activation or secrets',async()=>{
 const f=fixture(),{intent,grant}=await f.qualify(),a=await f.run(),b=await f.run();
 assert.deepEqual(a,b);assert.equal(a.status,'REVIEW_ONLY');assert.equal(a.activationAvailable,false);assert.equal(a.validUntilMs,Date.UTC(2027,1,28,11,59));assert.equal(a.registrationProofSha256,grant.proof_sha256);
 assert.ok(!JSON.stringify(a).includes(intent.licenseToken));assert.ok(!JSON.stringify(a).includes(f.claim.verifiedContactDigest));
});
test('invalid OTP scope, replayed different identity, plan OFF or wrong tenant/host cannot reuse grant',async()=>{
 for(const change of [f=>f.claim.verifiedContactDigest='bad',f=>f.claim.nonce=makeUuid(15),f=>f.claim.registrationId=makeUuid(16),f=>f.claim.origin='https://isp-b.isp.example.test',f=>f.claim.contactVerifiedAtMs=now+1,f=>f.terms.enabled=false,f=>f.terms.subjectTenantId='other',f=>f.terms.planRevision=8]){
  const f=fixture();await f.qualify();change(f);assert.equal((await f.run()).status,'HOLD');
 }
 const f=fixture();await f.qualify();f.claim.verifiedContactDigest='7'.repeat(64);assert.equal((await f.run()).reason,'broker_claim_unqualified');f.claim.principalDigest=f.claim.verifiedContactDigest;assert.equal((await f.run()).reason,'one_time_grant_not_qualified');
});
test('primary/cross-tenant assets, duplicate D1/KV, wrong release or stale/non-empty schema cannot qualify',async()=>{
 for(const change of [f=>f.allocation.accountRef=cfg.primaryAccountRef,f=>f.allocation.resources[0].resourceId='primary-worker',f=>f.allocation.resources[1].resourceId=makeUuid(900),f=>f.allocation.resources[2].resourceId=f.allocation.resources[3].resourceId,f=>f.allocation.resources[3].tenantId='isp-b',f=>f.allocation.resources[2].accountRef='foreign-account',f=>f.allocation.exclusiveReservation=false,f=>f.allocation.emptyGuardVerified=false,f=>f.allocation.dnsTlsVerified=false,f=>f.allocation.releaseSha='a'.repeat(40),f=>f.allocation.migrationSha256='a'.repeat(64),f=>f.allocation.verifiedAtMs=now-cfg.maxAllocationAgeMs-1]){
  const f=fixture();await f.qualify();change(f);assert.equal((await f.run()).reason,'allocation_unqualified');
 }
});
test('one-use grant identity, timer and policy snapshot are immutable; issuer pending or exposed setup secret denied',async()=>{
 for(const change of [({grant})=>grant.registration_id=makeUuid(10),({grant})=>grant.proof_sha256='0'.repeat(64),({grant})=>grant.policy_revision=8,({grant})=>grant.valid_until_ms++,({grant})=>grant.issued_at_ms=now+1]){
  const f=fixture(),q=await f.qualify();change(q);assert.equal((await f.run()).reason,'one_time_grant_not_qualified');
 }
 for(const change of [({intent})=>intent.issuerState='pending',({intent})=>intent.domainVerified=false,({intent})=>intent.setupSecretDelivery='browser',({intent})=>intent.contactDigest='8'.repeat(64),({intent})=>intent.setupToken='must not enter review',({intent})=>intent.expiresAtMs=now]){
  const f=fixture(),q=await f.qualify();change(q);assert.equal((await f.run()).reason,'signed_install_intent_unqualified');
 }
});
test('actual Ed25519 verifier rejects tamper, wrong tenant/domain/expiry/limits/module; no license key exposed',async()=>{
 for(const change of [c=>c.tenant_id='isp-b',c=>c.allowed_domains=['isp-b.isp.example.test'],c=>c.allowed_domains.push('other.example.test'),c=>c.expires_at=new Date(now+60000).toISOString(),c=>c.allowed_modules.push('payments'),c=>c.limits.clients=101,c=>c.client_name='Other ISP']){
  const f=fixture(),q=await f.qualify();change(q.claims);q.intent.licenseToken=await signPackage(q.claims,privateSigningKey);assert.equal((await f.run()).reason,'license_claim_mismatch');
 }
 const f=fixture(),q=await f.qualify();const [raw,sig]=q.intent.licenseToken.split('.');q.intent.licenseToken=raw+'.'+(sig[0]==='A'?'B':'A')+sig.slice(1);assert.equal((await f.run()).reason,'license_claim_mismatch');
});
test('changed broker job or grant while asynchronously verifying is stale; no automatic retry/activation',async()=>{
 const f=fixture();await f.qualify();let n=0;f.authority.readBrokerClaim=async()=>({...f.claim,state:++n===1?'provisioning':'failed'});assert.equal((await f.run()).reason,'stale_review');
 const g=fixture();await g.qualify();g.authority.verifyReservedAllocation=async()=>{throw Error('Unknown provider/registry state')};assert.equal((await g.run()).reason,'authority_unavailable');
 const h=fixture(),q=await h.qualify();let i=0;h.authority.readSignedInstallIntent=async()=>({...q.intent,issuerState:++i===1?'active':'suspended'});assert.equal((await h.run()).reason,'stale_review');
});
test('actual existing registry UNIQUE keys and transaction rollback protect independent allocations; Stage1B HOLD trigger unchanged',()=>{
 const db=new DatabaseSync(':memory:');try{
  db.exec(readFileSync(new URL('../../schema.sql',import.meta.url),'utf8'));
  db.exec(readFileSync(new URL('../subscription-terms-proposed.sql',import.meta.url),'utf8'));
  const reserve=(tenant,host,d1)=>{db.exec('BEGIN IMMEDIATE');try{db.prepare("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES(?,?,'pending')").run(tenant,tenant);db.prepare('INSERT INTO saas_domains(hostname,tenant_id) VALUES(?,?)').run(host,tenant);db.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('worker',?,?)").run(tenant+'-worker',tenant);db.prepare("INSERT INTO saas_resource_assignments(kind,resource_id,tenant_id) VALUES('d1',?,?)").run(d1,tenant);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}};
  reserve('isp-a','isp-a.isp.example.test',makeUuid(6));
  assert.throws(()=>reserve('isp-b','isp-b.isp.example.test',makeUuid(6)),/UNIQUE/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM saas_tenants WHERE tenant_id='isp-b'").get().n,0);assert.equal(db.prepare("SELECT COUNT(*) n FROM saas_resource_assignments WHERE tenant_id='isp-b'").get().n,0);
  assert.throws(()=>reserve('isp-b','isp-a.isp.example.test',makeUuid(7)),/UNIQUE/);
  reserve('isp-b','isp-b.isp.example.test',makeUuid(7));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM saas_tenants').get().n,2);assert.equal(db.prepare("SELECT COUNT(*) n FROM saas_tenants WHERE state='active'").get().n,0);
  assert.throws(()=>db.prepare('INSERT INTO saas_registration_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('isp-a','sub-a','issuer','erp','free-erp','issuer',9,job.instanceId,'grant-a','a'.repeat(64),issued,now+3600000),/not qualified/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM saas_registration_grants').get().n,0);
 }finally{db.close()}
});
