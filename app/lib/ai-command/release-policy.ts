// Pure review policy. This module does not execute GitHub or Cloudflare actions.
// A server adapter must obtain authoritative evidence, not accept this shape
// from a request or from a language model.
export type ReleaseEvidence={
 repository:string;targetRepository:string;targetBranch:string;approvedBranch:string;
 reviewHead:string;approvedHead:string;buildHead:string;
 planDigest:string;approvedPlanDigest:string;
 approvalVerified:boolean;approvalFresh:boolean;branchProtectionVerified:boolean;
 requiredChecks:readonly {name:string;head:string;conclusion:string}[];
 requiredCheckNames:readonly string[];
 patchPolicyVerified:boolean;productionMigrationNeeded:boolean;migrationRecoveryVerified:boolean;
 productionMigrationApproved:boolean;deployIntegrationVerified:boolean;publisherExclusive:boolean;
};
const sha=(v:string)=>/^[0-9a-f]{40}$/.test(v);
const digest=(v:string)=>/^[0-9a-f]{64}$/.test(v);
export function releaseReadiness(e:ReleaseEvidence){
 const blocks:string[]=[];
 if(!e.repository||e.repository!==e.targetRepository||!e.targetBranch||e.targetBranch!==e.approvedBranch)blocks.push("repository_or_branch_mismatch");
 if(!sha(e.reviewHead)||e.reviewHead!==e.approvedHead||e.reviewHead!==e.buildHead)blocks.push("exact_head_required");
 if(!digest(e.planDigest)||e.planDigest!==e.approvedPlanDigest||!e.approvalVerified||!e.approvalFresh)blocks.push("owner_approval_required");
 if(!e.patchPolicyVerified||!e.branchProtectionVerified)blocks.push("protected_policy_unverified");
 if(!e.requiredCheckNames.length||new Set(e.requiredCheckNames).size!==e.requiredCheckNames.length||e.requiredCheckNames.some(name=>!e.requiredChecks.some(c=>c.name===name&&c.head===e.reviewHead)||e.requiredChecks.some(c=>c.name===name&&(c.head!==e.reviewHead||c.conclusion!=="success"))))blocks.push("required_qa_incomplete");
 if(e.productionMigrationNeeded&&(!e.migrationRecoveryVerified||!e.productionMigrationApproved))blocks.push("migration_recovery_or_approval_missing");
 if(!e.deployIntegrationVerified||!e.publisherExclusive)blocks.push("single_publisher_unverified");
 return {ready:blocks.length===0,blocks};
}
