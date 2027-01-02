// REVIEW ONLY: typed read-only seam between the existing private broker,
// qualified installer, existing free-grant authority and signed ERP installer.
// No HTTP endpoint, provider calls, DB writes, resource creation or activation.
import {freeRegistrationEnd} from '../../subscription-terms.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const gitSha=/^[a-f0-9]{40}$/;
const slug=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ref=/^[a-z0-9][a-z0-9._-]{0,199}$/;
const id=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const key=/^[A-Za-z0-9_-]{43}$/;
const kinds=['worker','d1','kv','r2','credential_scope'];
const valid=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const exactKeys=(o,fields)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k));
const text=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const originOfHost=h=>typeof h==='string'&&h.length<=253&&h.includes('.')&&h.split('.').every(x=>valid(slug,x))&&!/^\d+(?:\.\d+)+$/.test(h)?'https://'+h:null;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),v=>v.toString(16).padStart(2,'0')).join('');
const hold=(reason,proof)=>Object.freeze({status:'HOLD',reason,reviewOnly:true,activationAvailable:false,...(proof?{registrationProofSha256:proof}:{})});
const canonicalClaimFields=['instanceId','nonce','registrationId','requestKey','accountId','principalDigest','verifiedContactDigest','contactVerifiedAtMs','origin','slotId','tenantId','companyName','issuerTenantId','serviceId','planId','planRevision','state'];
function claimFacts(c,job,suffix,now){
 if(!exactKeys(c,canonicalClaimFields)||c.instanceId!==job.instanceId||c.nonce!==job.nonce||c.state!=='provisioning'||c.registrationId!==c.instanceId||![c.requestKey,c.accountId].every(x=>valid(uuid,x))||!valid(id,c.slotId)||![c.principalDigest,c.verifiedContactDigest].every(x=>valid(sha,x))||c.principalDigest!==c.verifiedContactDigest||!positive(c.contactVerifiedAtMs)||c.contactVerifiedAtMs>now||!valid(slug,c.tenantId)||!text(c.companyName,120)||![c.issuerTenantId,c.serviceId,c.planId].every(x=>valid(id,x))||c.issuerTenantId===c.tenantId||!positive(c.planRevision))return null;
 // An independently authenticated broker claim already verified OTP and
 // reserved this exact tenant and single product slot. Never infer identity
 // from an HTTP body, raw contact, supplied Host or an unverified receipt.
 const h=c.tenantId+'.'+suffix;
 if(c.origin!==originOfHost(h))return null;
 return Object.fromEntries(canonicalClaimFields.map(k=>[k,c[k]]));
}
const proofBinding=(p,c)=>p.instanceId===c.instanceId&&p.nonce===c.nonce&&p.registrationId===c.registrationId&&p.slotId===c.slotId&&p.tenantId===c.tenantId&&p.origin===c.origin&&p.planRevision===c.planRevision;
const validPolicy=(cfg)=>cfg?.mode==='isolated-registration-review-v1'&&cfg.enabled===true&&valid(ref,cfg.commercialAccountRef)&&valid(ref,cfg.primaryAccountRef)&&cfg.commercialAccountRef!==cfg.primaryAccountRef&&originOfHost(cfg.domainSuffix)&&valid(gitSha,cfg.releaseSha)&&valid(sha,cfg.migrationSha256)&&valid(key,cfg.licensePublicKey)&&positive(cfg.maxAllocationAgeMs)&&cfg.maxAllocationAgeMs<=3600000&&Array.isArray(cfg.protectedResources)&&cfg.protectedResources.length>0&&cfg.protectedResources.length<=1000&&cfg.protectedResources.every(x=>valid(ref,x));
const validLimits=l=>exactKeys(l,['clients','routers','pops'])&&Object.values(l).every(v=>v===null||Number.isSafeInteger(v)&&v>=0);
function termsFacts(t,c){
 if(!t||t.tenantId!==c.tenantId||t.issuerTenantId!==c.issuerTenantId||t.serviceId!==c.serviceId||t.planId!==c.planId||t.planRevision!==c.planRevision||![c.tenantId,c.issuerTenantId].includes(t.subjectTenantId)||t.enabled!==true||!positive(t.revision)||!['day','week','month','year'].includes(t.unit)||!positive(t.quantity)||!Array.isArray(t.allowedModules)||!t.allowedModules.length||t.allowedModules.length>64||new Set(t.allowedModules).size!==t.allowedModules.length||t.allowedModules.some(x=>!valid(id,x))||!validLimits(t.limits))return null;
 return {tenantId:t.tenantId,issuerTenantId:t.issuerTenantId,serviceId:t.serviceId,planId:t.planId,planRevision:t.planRevision,subjectTenantId:t.subjectTenantId,enabled:t.enabled,revision:t.revision,unit:t.unit,quantity:t.quantity,allowedModules:[...t.allowedModules].sort(),limits:{clients:t.limits.clients,routers:t.limits.routers,pops:t.limits.pops}};
}
function allocationFacts(a,c,cfg,now){
 if(!a||!proofBinding(a,c)||a.accountRef!==cfg.commercialAccountRef||a.accountRef===cfg.primaryAccountRef||a.releaseSha!==cfg.releaseSha||a.migrationSha256!==cfg.migrationSha256||!valid(sha,a.evidenceSha256)||!valid(uuid,a.allocationId)||!positive(a.verifiedAtMs)||a.verifiedAtMs>now||now-a.verifiedAtMs>cfg.maxAllocationAgeMs||![a.exclusiveReservation,a.dedicatedBindingsVerified,a.schemaMigrated,a.emptyGuardVerified,a.dnsTlsVerified,a.credentialIsolationVerified].every(x=>x===true)||!Array.isArray(a.resources)||a.resources.length!==kinds.length)return null;
 // This is proof comparison, not a cloud verifier. Only an independently
 // qualified typed installer may attest these facts. Never route user JSON
 // here; primary and existing tenant assignment refs remain denied.
 const seen=new Set(),resources=[];
 for(const kind of kinds){const matches=a.resources.filter(r=>r?.kind===kind);if(matches.length!==1)return null;const r=matches[0];
  if(!exactKeys(r,['kind','resourceId','tenantId','accountRef'])||!valid(ref,r.resourceId)||(kind==='d1'&&!valid(uuid,r.resourceId))||r.tenantId!==c.tenantId||r.accountRef!==cfg.commercialAccountRef||cfg.protectedResources.includes(r.resourceId)||seen.has(r.resourceId))return null;
  seen.add(r.resourceId);resources.push({kind,resourceId:r.resourceId,tenantId:r.tenantId,accountRef:r.accountRef});
 }
 return {instanceId:a.instanceId,nonce:a.nonce,registrationId:a.registrationId,slotId:a.slotId,tenantId:a.tenantId,origin:a.origin,planRevision:a.planRevision,allocationId:a.allocationId,accountRef:a.accountRef,releaseSha:a.releaseSha,migrationSha256:a.migrationSha256,evidenceSha256:a.evidenceSha256,resources};
}
function grantFacts(g,c,t,proof,now){
 // Stage1B owns this immutable one-per-tenant/issuer/service grant ledger.
 // Its unconditional HOLD insert trigger is deliberately retained. Current
 // deployment has no authorized row; do not insert, activate or reset it here.
 if(!g||g.tenant_id!==c.tenantId||g.issuer_tenant_id!==c.issuerTenantId||g.service_id!==c.serviceId||g.plan_id!==c.planId||g.subject_tenant_id!==t.subjectTenantId||g.policy_revision!==t.revision||g.registration_id!==c.registrationId||!valid(id,g.subscription_id)||!valid(id,g.grant_id)||g.proof_sha256!==proof||!positive(g.issued_at_ms)||g.issued_at_ms<c.contactVerifiedAtMs||g.issued_at_ms>now||g.valid_until_ms!==freeRegistrationEnd(g.issued_at_ms,t)||g.valid_until_ms<=now)return null;
 return {subscriptionId:g.subscription_id,grantId:g.grant_id,issuedAtMs:g.issued_at_ms,validUntilMs:g.valid_until_ms};
}
/** Only the exact server-owned typed capabilities may be wired to this review.
 * They must independently authenticate broker/installer/issuer identities and
 * inspect current immutable registry facts. The returned evidence is NEVER an
 * install token, grant, authorization, runtime activation or public response.
 */
export async function reviewRegistrationProvision(job,{policy,authority,verifyLicense,clock=Date.now}={}){
 if(!validPolicy(policy)||!exactKeys(job,['instanceId','nonce'])||!valid(uuid,job.instanceId)||!valid(uuid,job.nonce)||typeof verifyLicense!=='function'||typeof clock!=='function'||authority?.qualified!==true||!['readBrokerClaim','readFreeTerms','verifyReservedAllocation','readRegistrationGrant','readSignedInstallIntent'].every(k=>typeof authority[k]==='function'))return hold('review_not_configured');
 try{
  const now=clock();if(!positive(now))return hold('invalid_clock');
  const claim=claimFacts(await authority.readBrokerClaim(job),job,policy.domainSuffix,now);if(!claim)return hold('broker_claim_unqualified');
  const terms=termsFacts(await authority.readFreeTerms(claim),claim);if(!terms)return hold('free_terms_unqualified');
  const allocation=allocationFacts(await authority.verifyReservedAllocation(claim),claim,policy,now);if(!allocation)return hold('allocation_unqualified');
  // Deterministic immutable registration evidence. Retry with same facts
  // yields the same digest; a changed contact/nonce/origin/slot/plan/resource
  // cannot reuse a previous grant. No raw email/mobile or setup secret stored.
  const proof=await digest(JSON.stringify(['registration-proof-v1',claim,terms,allocation]));
  const grant=grantFacts(await authority.readRegistrationGrant({tenantId:claim.tenantId,issuerTenantId:claim.issuerTenantId,serviceId:claim.serviceId}),claim,terms,proof,now);
  if(!grant)return hold('one_time_grant_not_qualified',proof);
  const intent=await authority.readSignedInstallIntent({instanceId:claim.instanceId,nonce:claim.nonce,allocationId:allocation.allocationId,grantId:grant.grantId});
  // The native Ed25519 issuer requires active registered tenant and verified
  // domain. Never forge an active state to break that circular prerequisite.
  // Any approved pre-install issuance sequence must be proved independently.
  if(!exactKeys(intent,['instanceId','nonce','registrationId','slotId','tenantId','origin','planRevision','allocationId','grantId','contactDigest','issuerState','domainVerified','setupMode','setupSecretDelivery','authorizationEvidenceSha256','expiresAtMs','licenseToken'])||!proofBinding(intent,claim)||intent.allocationId!==allocation.allocationId||intent.grantId!==grant.grantId||intent.contactDigest!==claim.verifiedContactDigest||intent.issuerState!=='active'||intent.domainVerified!==true||intent.setupMode!=='isolated-d1-v1'||intent.setupSecretDelivery!=='server-only-vault'||!valid(sha,intent.authorizationEvidenceSha256)||!positive(intent.expiresAtMs)||intent.expiresAtMs<=now||intent.expiresAtMs>grant.validUntilMs||!text(intent.licenseToken,24000))return hold('signed_install_intent_unqualified',proof);
  const license=await verifyLicense(intent.licenseToken,policy.licensePublicKey,{tenantId:claim.tenantId,origin:claim.origin},now),lc=license?.claims;
  if(license?.status!=='active'||!lc||lc.tenant_id!==claim.tenantId||lc.client_name!==claim.companyName||!same(lc.allowed_domains,[new URL(claim.origin).hostname])||!same([...lc.allowed_modules].sort(),terms.allowedModules)||!validLimits(lc.limits)||!same({clients:lc.limits.clients,routers:lc.limits.routers,pops:lc.limits.pops},terms.limits)||!positive(lc.issued_at_ms)||lc.issued_at_ms<grant.issuedAtMs||lc.issued_at_ms>now||lc.expires_at!==new Date(grant.validUntilMs).toISOString())return hold('license_claim_mismatch',proof);
  // Re-read all authoritative snapshots after asynchronous signature check.
  // Future actual commit must still recheck these in the existing broker CAS.
  const end=clock();if(!positive(end)||end<now||end>=grant.validUntilMs||end>=intent.expiresAtMs)return hold('stale_review',proof);
  const latest=claimFacts(await authority.readBrokerClaim(job),job,policy.domainSuffix,end);
  const latestTerms=latest&&termsFacts(await authority.readFreeTerms(latest),latest);
  const latestAllocation=latest&&allocationFacts(await authority.verifyReservedAllocation(latest),latest,policy,end);
  const latestGrant=latest&&latestTerms&&grantFacts(await authority.readRegistrationGrant({tenantId:latest.tenantId,issuerTenantId:latest.issuerTenantId,serviceId:latest.serviceId}),latest,latestTerms,proof,end);
  if(!same(latest,claim)||!same(latestTerms,terms)||!same(latestAllocation,allocation)||!same(latestGrant,grant))return hold('stale_review',proof);
  const latestIntent=await authority.readSignedInstallIntent({instanceId:claim.instanceId,nonce:claim.nonce,allocationId:allocation.allocationId,grantId:grant.grantId});
  if(!same(latestIntent,intent))return hold('stale_review',proof);
  return Object.freeze({status:'REVIEW_ONLY',qualification:'signed_install_intent_validated',activationAvailable:false,registrationProofSha256:proof,registrationId:claim.registrationId,tenantId:claim.tenantId,allocationId:allocation.allocationId,grantId:grant.grantId,validUntilMs:grant.validUntilMs,licenseId:lc.license_id});
 }catch{return hold('authority_unavailable');}
}
