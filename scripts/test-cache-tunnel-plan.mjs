// Pure fixtures; no Cloudflare account, tunnel, DNS, token, network or provider calls.
import assert from "node:assert/strict";
import {CacheTunnelPolicyError,prepareCacheTunnelIdentity,planPrivateCacheTunnel,planExactCacheDns,planExactCacheTunnelRollback} from "../app/lib/cache-server/tunnel-plan.ts";
const now=1_795_000_000_000,time={observedAtMs:now-1000,validUntilMs:now+60_000};
const id=n=>`12345678-1234-1234-1234-${n.toString(16).padStart(12,"0")}`;
const scope={ispId:"synthetic-tenant-a",nodeId:"synthetic-node-a",ownerStaffId:41,ownerAuthorized:true,nodeBindingVerified:true};
const a={ispId:scope.ispId,nodeId:scope.nodeId,ownerStaffId:scope.ownerStaffId,operationId:id(1),revision:5,intent:"IDENTITY_PROTECTED_DASHBOARD_TUNNEL",approved:true,grantedAtMs:now-2000,validUntilMs:now+120_000,accountId:"a".repeat(32),zoneId:"b".repeat(32),zoneDomain:"tenant.example",approvedDomain:"private-cache.tenant.example",dashboardPort:8443,permittedIdentityEmails:["ops@tenant.example","owner@tenant.example"]};
const b={kind:"VERIFIED_TENANT_ACCOUNT_ZONE_NODE_BINDING",evidenceId:id(2),ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,revision:a.revision,accountId:a.accountId,zoneId:a.zoneId,zoneDomain:a.zoneDomain,approvedDomain:a.approvedDomain,dashboardPort:a.dashboardPort,exactTenantAccountAndZoneVerified:true,dedicatedExistingCredentialScopeVerified:true,nodeOwnerAndLocalDashboardVerified:true,...time};
const identity=await prepareCacheTunnelIdentity(scope,a,b,now);
assert.match(identity.hostname,/^cache-[0-9a-f]{32}\.private-cache\.tenant\.example$/);
assert.ok(!identity.hostname.includes(scope.nodeId)&&!identity.hostname.includes(scope.ispId));
assert.equal(identity.identityCount,2);
assert.ok(!JSON.stringify(identity).includes("owner@"));
assert.equal((await prepareCacheTunnelIdentity(scope,{...a,permittedIdentityEmails:[...a.permittedIdentityEmails].reverse()},b,now)).identityAllowlistDigest,identity.identityAllowlistDigest);
const proof={kind:"VERIFIED_EXACT_IDENTITY_ACCESS",evidenceId:id(3),ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,revision:a.revision,accountId:a.accountId,zoneId:a.zoneId,hostname:identity.hostname,applicationId:id(4),allowPolicyIds:[id(5)],identityAllowlistDigest:identity.identityAllowlistDigest,allEffectivePoliciesInspected:true,exactHostnameOnly:true,defaultDeny:true,noBypassEveryoneWildcardOrServiceAuth:true,accountRequiresAccessProtection:true,originLoopbackOnly:true,originRequiresAccessJwtAndExactHost:true,originPort:a.dashboardPort,positiveAndNegativeLocalOriginTestVerified:true,...time};
const plan=await planPrivateCacheTunnel(scope,a,b,proof,now);
assert.equal(plan.status,"HOLD");assert.equal(plan.runtimeEnabled,false);assert.equal(plan.publicAccessAllowed,false);assert.equal(plan.hostnameIsNotAccessCredential,true);
assert.equal(plan.dns.target,null);assert.equal(plan.dns.createOnly,true);
assert.equal(plan.ingress.service,"http://127.0.0.1:8443");assert.equal(plan.ingress.requireAccessJwt,true);assert.equal(plan.ingress.fallbackService,"http_status:404");
assert.ok(!JSON.stringify(plan).includes("owner@")&&!JSON.stringify(plan).includes("ops@"));
assert.deepEqual(await planPrivateCacheTunnel(scope,a,b,proof,now),plan);
const tunnel={kind:"OWNED_CACHE_TUNNEL_CREATED_AND_BOUND",ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,fingerprint:plan.fingerprint,accountId:a.accountId,zoneId:a.zoneId,hostname:plan.hostname,tunnelName:plan.tunnelName,tunnelId:id(6),createdByExactOperation:true,connectorBoundToApprovedNode:true,exactIngressAndCatchallVerified:true,noOtherRoutesVerified:true,...time};
const dnsPlan=await planExactCacheDns(scope,a,b,proof,tunnel,now);
assert.equal(dnsPlan.status,"HOLD");assert.equal(dnsPlan.dns.target,tunnel.tunnelId+".cfargotunnel.com");assert.equal(dnsPlan.dns.name,plan.hostname);assert.equal(dnsPlan.dns.createOnly,true);
const dns={kind:"OWNED_CACHE_DNS_CREATED",ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,fingerprint:plan.fingerprint,accountId:a.accountId,zoneId:a.zoneId,dnsRecordId:"c".repeat(32),name:plan.hostname,type:"CNAME",target:dnsPlan.dns.target,proxied:true,comment:plan.ownershipTag,createdByExactOperation:true};
const rollbackApproval={kind:"OWNER_APPROVED_EXACT_CACHE_TUNNEL_ROLLBACK",ispId:a.ispId,nodeId:a.nodeId,ownerStaffId:a.ownerStaffId,operationId:a.operationId,fingerprint:plan.fingerprint,accountId:a.accountId,zoneId:a.zoneId,approved:true,grantedAtMs:now-1100,validUntilMs:now+120_000};
const current={kind:"VERIFIED_EXACT_CACHE_RESOURCES",ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,fingerprint:plan.fingerprint,accountId:a.accountId,zoneId:a.zoneId,tunnelId:tunnel.tunnelId,tunnelName:plan.tunnelName,hostname:plan.hostname,noUnexpectedRoutes:true,activeConnectorCount:0,dnsRecordId:dns.dnsRecordId,dnsName:dns.name,dnsTarget:dns.target,dnsType:"CNAME",dnsProxied:true,dnsComment:dns.comment,noOtherDnsRecordsReferToTunnel:true,...time};
const rollback=await planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,dns,current,now);
assert.equal(rollback.status,"HOLD");assert.equal(rollback.runtimeEnabled,false);
assert.equal(rollback.accessApplicationRetained,true);
assert.deepEqual(rollback.actions.map(x=>[x.kind,x.id]),[["DELETE_EXACT_DNS_RECORD",dns.dnsRecordId],["DELETE_EXACT_TUNNEL",tunnel.tunnelId]]);
const active=await planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,dns,{...current,activeConnectorCount:1},now);
assert.equal(active.blockedTunnelDeletion,true);
assert.deepEqual(active.actions.map(x=>x.kind),["DELETE_EXACT_DNS_RECORD"]);
const noDns={...current,dnsRecordId:null,dnsName:null,dnsTarget:null,dnsType:null,dnsProxied:null,dnsComment:null};
assert.deepEqual((await planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,null,noDns,now)).actions.map(x=>x.kind),["DELETE_EXACT_TUNNEL"]);
let denied=0;
const reject=async task=>{await assert.rejects(task,CacheTunnelPolicyError);denied++};
for(const bad of [
 {...scope,ownerAuthorized:false},{...scope,nodeBindingVerified:false},{...scope,ispId:"other"},{...scope,nodeId:"other"},{...scope,ownerStaffId:42},{...scope,token:"x"}
])await reject(planPrivateCacheTunnel(bad,a,b,proof,now));
for(const bad of [
 {...a,approved:false},{...a,accountId:"c".repeat(32)},{...a,zoneId:"d".repeat(32)},{...a,revision:6},{...a,validUntilMs:now},
 {...a,grantedAtMs:now+1},{...a,approvedDomain:"evil.example"},{...a,approvedDomain:"tenant.example"},{...a,approvedDomain:"private.tenant.example.evil.example"},
 {...a,approvedDomain:"private.tenant.example\n"},{...a,approvedDomain:"private\n.tenant.example"},{...a,approvedDomain:"https://private.tenant.example"},
 {...a,approvedDomain:"*.tenant.example"},{...a,approvedDomain:"private.tenant.example/path"},{...a,dashboardPort:0},{...a,dashboardPort:65536},
 {...a,permittedIdentityEmails:[]},{...a,permittedIdentityEmails:["*@tenant.example"]},{...a,permittedIdentityEmails:["ops@example.com\n"]},
 {...a,permittedIdentityEmails:["owner@tenant.example","owner@tenant.example"]},{...a,permittedIdentityEmails:["owner@tenant.example","everyone"]},
 {...a,host:"arbitrary.example"},{...a,cloudflareToken:"fixture-token"}
])await reject(planPrivateCacheTunnel(scope,bad,b,proof,now));
for(const bad of [
 {...b,ispId:"other"},{...b,nodeId:"foreign"},{...b,accountId:"c".repeat(32)},{...b,zoneId:"c".repeat(32)},
 {...b,dedicatedExistingCredentialScopeVerified:false},{...b,exactTenantAccountAndZoneVerified:false},{...b,nodeOwnerAndLocalDashboardVerified:false},
 {...b,validUntilMs:now},{...b,observedAtMs:a.grantedAtMs-1},{...b,rawToken:"fixture"}
])await reject(planPrivateCacheTunnel(scope,a,bad,proof,now));
for(const bad of [
 {...proof,ispId:"other"},{...proof,nodeId:"other"},{...proof,accountId:"c".repeat(32)},{...proof,zoneId:"c".repeat(32)},
 {...proof,hostname:"attacker.example"},{...proof,allowPolicyIds:[]},{...proof,identityAllowlistDigest:"f".repeat(64)},
 {...proof,defaultDeny:false},{...proof,exactHostnameOnly:false},{...proof,allEffectivePoliciesInspected:false},
 {...proof,noBypassEveryoneWildcardOrServiceAuth:false},{...proof,accountRequiresAccessProtection:false},
 {...proof,originLoopbackOnly:false},{...proof,originRequiresAccessJwtAndExactHost:false},{...proof,originPort:1234},
 {...proof,positiveAndNegativeLocalOriginTestVerified:false},{...proof,validUntilMs:now},{...proof,token:"fixture-token"}
])await reject(planPrivateCacheTunnel(scope,a,b,bad,now));
for(const bad of [
 {...tunnel,ispId:"other"},{...tunnel,nodeId:"other"},{...tunnel,operationId:id(7)},{...tunnel,tunnelName:"foreign"},
 {...tunnel,createdByExactOperation:false},{...tunnel,connectorBoundToApprovedNode:false},{...tunnel,noOtherRoutesVerified:false},
 {...tunnel,exactIngressAndCatchallVerified:false},{...tunnel,validUntilMs:now},{...tunnel,tunnelId:"uuid-is-not-ownership"},
 {...tunnel,token:"fixture-token"}
])await reject(planExactCacheDns(scope,a,b,proof,bad,now));
for(const bad of [
 {...rollbackApproval,approved:false},{...rollbackApproval,ispId:"other"},{...rollbackApproval,operationId:id(10)},{...rollbackApproval,fingerprint:"c".repeat(64)}
])await reject(planExactCacheTunnelRollback(scope,plan,bad,tunnel,dns,current,now));
for(const bad of [
 {...dns,createdByExactOperation:false},{...dns,target:id(7)+".cfargotunnel.com"},{...dns,comment:"other-owned"},
 {...dns,name:"someone-else.tenant.example"},{...dns,zoneId:"d".repeat(32)}
])await reject(planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,bad,current,now));
for(const bad of [
 {...current,tunnelId:id(7)},{...current,hostname:"foreign.tenant.example"},{...current,noUnexpectedRoutes:false},
 {...current,noOtherDnsRecordsReferToTunnel:false},{...current,dnsRecordId:"d".repeat(32)},{...current,dnsTarget:id(7)+".cfargotunnel.com"},
 {...current,dnsComment:"owner-mismatch"},{...current,validUntilMs:now},{...current,activeConnectorCount:-1}
])await reject(planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,dns,bad,now));
await reject(planExactCacheTunnelRollback(scope,plan,rollbackApproval,tunnel,null,current,now));
const other={...scope,nodeId:"synthetic-node-b"},aOther={...a,nodeId:other.nodeId},bOther={...b,nodeId:other.nodeId};
assert.notEqual((await prepareCacheTunnelIdentity(other,aOther,bOther,now)).hostname,identity.hostname);
console.log("PASS cache Tunnel pure policy: identity-bound HOLD plan, verified Access prerequisite, no raw credentials/anonymous URL, token/Host injection denial, exact owned DNS/tunnel rollback, no deletion with active connector, "+denied+" negative fixtures; no external calls.");
