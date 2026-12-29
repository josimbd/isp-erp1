import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {verifyRunnerJwt,qualification} from "./fleet-release-guards.mjs";
const now=1700000000,{privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const key={...publicKey.export({format:"jwk"}),kid:"test-only",alg:"RS256",use:"sig"};
const source="a".repeat(40),expected={sha:source,workflowRef:"reviewed",jobWorkflowRef:"approved-reusable",jobWorkflowSha:source,runId:"42",runAttempt:"1"};
const claims={iss:"https://token.actions.githubusercontent.com",aud:"jupiter-dedicated-fleet-broker-v1",repository:"josimbd/isp-erp1",repository_id:"1507480534",repository_owner_id:"44270341",repository_visibility:"public",ref:"refs/heads/main",ref_protected:"true",environment:"dedicated-fleet-broker",sub:"repo:josimbd/isp-erp1:environment:dedicated-fleet-broker",sha:source,workflow_ref:expected.workflowRef,job_workflow_ref:expected.jobWorkflowRef,job_workflow_sha:source,run_id:"42",run_attempt:"1",iat:now-5,nbf:now-5,exp:now+60,jti:"ab".repeat(16)};
const encode=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
function jwt(p=claims,h={alg:"RS256",kid:key.kid}){const data=encode(h)+"."+encode(p);return data+"."+sign("RSA-SHA256",Buffer.from(data),privateKey).toString("base64url");}
const seen=new Set(),consume=jti=>seen.has(jti)?false:(seen.add(jti),true);
assert.equal(verifyRunnerJwt(jwt(),[key],expected,now,consume).source,source);
assert.throws(()=>verifyRunnerJwt(jwt(),[key],expected,now,consume),/Replay/);
for(const patch of [{aud:"wrong"},{repository_id:"3"},{repository_visibility:"private"},{ref_protected:"false"},{environment:"wrong"},{sha:"c".repeat(40)},{run_id:"3"},{exp:now+1000}]){
 assert.throws(()=>verifyRunnerJwt(jwt({...claims,...patch}),[key],expected,now,()=>true));
}
assert.throws(()=>verifyRunnerJwt(jwt(claims,{alg:"none",kid:key.kid}),[key],expected,now,()=>true));
assert.throws(()=>verifyRunnerJwt(jwt().slice(0,-5)+"AAAAA",[key],expected,now,()=>true));
const plan={installId:"install-1",accountId:"a".repeat(32),zoneId:"b".repeat(32),domain:"isp.example.invalid",consentRef:"case-1",sourceSha:source,sourceTree:"b".repeat(40),manifestSha256:"c".repeat(64),kind:"update"};
const evidence={...plan,consentVerified:true,zoneOwnsExactHostname:true,tokenActive:true,permissionIds:["permission-a","permission-b"],tokenRestrictedToExactAccountAndZone:true,currentPrimaryMain:source,primaryLiveReleaseHeader:source,primaryTrafficPercent:100,fullCiPassed:true,exactMandatoryJobsPassed:true,additiveOnly:true,migrationPlanSha256:"d".repeat(64),rehearsedManifestSha256:plan.manifestSha256,recoveryVerified:true,recoveryAccountId:plan.accountId,oneWriterLease:true,resourcesExclusive:true,bindingParityVerified:true,customDomainUnoccupied:true,overwriteRoute:false,secretsDedicated:true,freshInstallQualified:true,crossTenantTestsPassed:true,uploadOnly:true,smokeAndRollbackPlanVerified:true,currentInstallationActive:true,licenseActive:true,autoUpdateOptIn:true,customerUpdateAuthorized:true};
const protectedAccounts=["e".repeat(32),"f".repeat(32)],permissions=["permission-a","permission-b"];
assert.deepEqual(qualification(plan,evidence,protectedAccounts,permissions),{status:"HOLD_PROVIDER_BROKER_NOT_QUALIFIED",execute:false});
for(const bad of [{zoneId:"c".repeat(32)},{domain:"wrong.invalid"},{consentVerified:false},{tokenActive:false},{permissionIds:[...permissions,"extra"]},{primaryTrafficPercent:50},{exactMandatoryJobsPassed:false},{recoveryVerified:false},{overwriteRoute:true},{oneWriterLease:false},{autoUpdateOptIn:false},{freshInstallQualified:false},{bindingParityVerified:false},{sourceTree:"f".repeat(40)}])assert.throws(()=>qualification(plan,{...evidence,...bad},protectedAccounts,permissions));
assert.throws(()=>qualification(plan,evidence,[plan.accountId,...protectedAccounts],permissions));
console.log("PASS fleet signed OIDC fixture, exact evidence and unconditional HOLD (28 assertions)");
