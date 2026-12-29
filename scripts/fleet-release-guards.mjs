/** Offline review gates for a future isolated broker. No provider request or credential issuance. */
import { createPublicKey, verify } from "node:crypto";
const require=(condition,message)=>{if(!condition)throw Error(message)};
const sha=/^[a-f0-9]{40}$/;
const digest=/^[a-f0-9]{64}$/;
const id=/^[a-f0-9]{32}$/;
const issuer="https://token.actions.githubusercontent.com";
const repository="josimbd/isp-erp1";
const repoId="1507480534", ownerId="44270341";
const audience="jupiter-dedicated-fleet-broker-v1";
const parse=s=>JSON.parse(Buffer.from(s,"base64url").toString("utf8"));
export function verifyRunnerJwt(jwt, trustedKeys, expected, now, consumeNonce){
 require(typeof jwt==="string"&&jwt.length<20000&&Array.isArray(trustedKeys)&&trustedKeys.length<20,"Invalid attestation");
 const parts=jwt.split(".");
 require(parts.length===3&&parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)),"Invalid JWT");
 const h=parse(parts[0]),p=parse(parts[1]);
 require(h.alg==="RS256"&&typeof h.kid==="string"&&!h.jku&&!h.jwk&&!h.x5u,"Untrusted signing algorithm/key");
 const matches=trustedKeys.filter(x=>x.kid===h.kid&&x.kty==="RSA"&&(!x.alg||x.alg==="RS256")&&(!x.use||x.use==="sig"));
 require(matches.length===1&&verify("RSA-SHA256",Buffer.from(parts.slice(0,2).join(".")),createPublicKey({key:matches[0],format:"jwk"}),Buffer.from(parts[2],"base64url")),"Invalid attestation signature");
 require(p.iss===issuer&&p.aud===audience&&p.repository===repository&&p.repository_id===repoId&&p.repository_owner_id===ownerId&&p.repository_visibility==="public","Wrong repository identity");
 require(p.ref==="refs/heads/main"&&p.ref_protected==="true"&&p.environment==="dedicated-fleet-broker"&&p.sub==="repo:"+repository+":environment:dedicated-fleet-broker","Wrong protected environment/ref");
 require(sha.test(expected.sha)&&p.sha===expected.sha&&p.workflow_ref===expected.workflowRef&&p.job_workflow_ref===expected.jobWorkflowRef&&p.job_workflow_sha===expected.jobWorkflowSha&&p.run_id===expected.runId&&p.run_attempt===expected.runAttempt,"Wrong reviewed job/revision");
 require(Number.isInteger(p.iat)&&Number.isInteger(p.nbf)&&Number.isInteger(p.exp)&&p.iat<=now&&p.nbf<=now&&now<p.exp&&p.exp-p.iat<=300&&typeof p.jti==="string"&&/^[a-f0-9-]{20,64}$/i.test(p.jti),"Expired or invalid attestation");
 require(consumeNonce(p.jti,p.exp)===true,"Replay denied");
 return Object.freeze({runId:p.run_id,attempt:p.run_attempt,source:p.sha,expiresAt:p.exp});
}
export function qualification(plan,evidence,protectedAccounts,requiredPermissions){
 require(plan&&sha.test(plan.sourceSha)&&sha.test(plan.sourceTree)&&digest.test(plan.manifestSha256)&&id.test(plan.accountId)&&id.test(plan.zoneId),"Invalid pinned plan");
 require(Array.isArray(protectedAccounts)&&protectedAccounts.length>=2&&!protectedAccounts.includes(plan.accountId),"Protected account");
 require(evidence.installId===plan.installId&&evidence.accountId===plan.accountId&&evidence.zoneId===plan.zoneId&&evidence.domain===plan.domain&&evidence.consentRef===plan.consentRef&&evidence.consentVerified===true&&evidence.zoneOwnsExactHostname===true&&evidence.tokenActive===true,"Missing exact customer/account/zone authorization");
 require(Array.isArray(requiredPermissions)&&requiredPermissions.length>0&&JSON.stringify([...new Set(evidence.permissionIds)].sort())===JSON.stringify([...new Set(requiredPermissions)].sort())&&evidence.tokenRestrictedToExactAccountAndZone===true,"Token scope not exact");
 require(evidence.sourceSha===plan.sourceSha&&evidence.sourceTree===plan.sourceTree&&evidence.currentPrimaryMain===plan.sourceSha&&evidence.primaryLiveReleaseHeader===plan.sourceSha&&evidence.primaryTrafficPercent===100&&evidence.fullCiPassed===true&&evidence.exactMandatoryJobsPassed===true&&evidence.manifestSha256===plan.manifestSha256,"Primary/release evidence missing");
 require(evidence.additiveOnly===true&&digest.test(evidence.migrationPlanSha256)&&evidence.rehearsedManifestSha256===plan.manifestSha256&&evidence.recoveryVerified===true&&evidence.recoveryAccountId===plan.accountId&&evidence.oneWriterLease===true,"Migration/recovery/lease missing");
 require(evidence.resourcesExclusive===true&&evidence.bindingParityVerified===true&&evidence.customDomainUnoccupied===true&&evidence.overwriteRoute===false&&evidence.secretsDedicated===true&&evidence.freshInstallQualified===true&&evidence.crossTenantTestsPassed===true&&evidence.uploadOnly===true&&evidence.smokeAndRollbackPlanVerified===true,"Isolated install qualification missing");
 if(plan.kind==="update")require(evidence.currentInstallationActive===true&&evidence.licenseActive===true&&evidence.autoUpdateOptIn===true&&evidence.customerUpdateAuthorized===true,"Installation not update-eligible");
 // Evidence from a mock or human-entered JSON cannot authorize a provider operation.
 return {status:"HOLD_PROVIDER_BROKER_NOT_QUALIFIED",execute:false};
}
