import assert from "node:assert/strict";
import {selectAIProvider,meterAvailable} from "../app/lib/ai-command/orchestrator-policy.ts";
import {releaseReadiness} from "../app/lib/ai-command/release-policy.ts";
const meter={state:"LOCAL_ONLY",localCap:10,localUsed:0,reserved:0,providerLimit:null,providerUsed:null,fresh:true};
const local={id:"local",priority:1,tier:1,enabled:true,verified:true,adapterReady:true,billingMode:"LOCAL_ZERO_EXTERNAL_COST",paidBudgetVerified:false,meters:[meter]};
const free={...local,id:"free",priority:2,tier:2,billingMode:"FREE_ONLY"};
const paid={...local,id:"paid",priority:3,tier:4,billingMode:"PAID_ALLOWED",paidBudgetVerified:true};
const opt={moduleEnabled:true,externalEnabled:true,allowPaid:false,outcomes:new Map()};
assert.equal(meterAvailable(meter),true);
assert.equal(meterAvailable({...meter,localUsed:10}),false);
assert.equal(meterAvailable({...meter,state:"UNKNOWN"}),false);
assert.equal(meterAvailable({...meter,state:"PROVIDER_VERIFIED",providerLimit:10,providerUsed:9,reserved:1}),false);
assert.equal(selectAIProvider([local,free],opt).selected,"local");
assert.equal(selectAIProvider([local,free],{...opt,outcomes:new Map([["local","LOCAL_NO_MATCH"]])}).selected,"free");
assert.equal(selectAIProvider([local,free],{...opt,outcomes:new Map([["local","UNKNOWN"]])}).reason,"unknown_outcome_hold");
assert.equal(selectAIProvider([local,free],{...opt,moduleEnabled:false}).selected,null);
assert.equal(selectAIProvider([paid],opt).selected,null);
assert.equal(selectAIProvider([paid],{...opt,allowPaid:true}).selected,"paid");
assert.equal(selectAIProvider([free],{...opt,externalEnabled:false}).selected,null);
assert.equal(selectAIProvider([{...free,adapterReady:false}],opt).selected,null);
const head="a".repeat(40),plan="b".repeat(64);
const good={repository:"fixture/erp",targetRepository:"fixture/erp",targetBranch:"main",approvedBranch:"main",reviewHead:head,approvedHead:head,buildHead:head,planDigest:plan,approvedPlanDigest:plan,approvalVerified:true,approvalFresh:true,branchProtectionVerified:true,requiredChecks:[{name:"full",head,conclusion:"success"}],requiredCheckNames:["full"],patchPolicyVerified:true,productionMigrationNeeded:false,migrationRecoveryVerified:false,productionMigrationApproved:false,deployIntegrationVerified:true,publisherExclusive:true};
assert.equal(releaseReadiness(good).ready,true);
for(const change of [{approvalFresh:false},{branchProtectionVerified:false},{buildHead:"b".repeat(40)},{requiredChecks:[{name:"full",head,conclusion:"skipped"}]},{requiredChecks:[]},{publisherExclusive:false},{productionMigrationNeeded:true},{targetRepository:"other/erp"},{deployIntegrationVerified:false}]){
 assert.equal(releaseReadiness({...good,...change}).ready,false);
}
console.log("PASS admission/failover and release policy: 22 assertions, no external calls");
