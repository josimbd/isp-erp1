/*
 * Pure Cloudflare Tunnel review policy. No fetch(), connector calls, tokens,
 * key storage, credentials or routing changes. Callers of this module MUST
 * resolve scope, owner approval and evidence from authenticated server-side
 * persistence/readback. These types are not an authentication mechanism or
 * accepted request-body assertion. The runtime is intentionally NOT wired.
 */
export class CacheTunnelPolicyError extends Error { readonly code:string; constructor(code:string){super(code);this.code=code;} }
const deny=(code:string):never=>{throw new CacheTunnelPolicyError(code)};
export type TunnelOwnerScope={ispId:string;nodeId:string;ownerStaffId:number;ownerAuthorized:true;nodeBindingVerified:true};
export type TunnelApproval={
 ispId:string;nodeId:string;ownerStaffId:number;operationId:string;revision:number;
 intent:"IDENTITY_PROTECTED_DASHBOARD_TUNNEL";approved:true;grantedAtMs:number;validUntilMs:number;
 accountId:string;zoneId:string;zoneDomain:string;approvedDomain:string;dashboardPort:number;
 permittedIdentityEmails:readonly string[];
};
export type TunnelZoneEvidence={
 kind:"VERIFIED_TENANT_ACCOUNT_ZONE_NODE_BINDING";evidenceId:string;ispId:string;nodeId:string;
 operationId:string;revision:number;accountId:string;zoneId:string;zoneDomain:string;approvedDomain:string;dashboardPort:number;
 exactTenantAccountAndZoneVerified:true;dedicatedExistingCredentialScopeVerified:true;nodeOwnerAndLocalDashboardVerified:true;
 observedAtMs:number;validUntilMs:number;
};
export type TunnelAccessEvidence={
 kind:"VERIFIED_EXACT_IDENTITY_ACCESS";evidenceId:string;ispId:string;nodeId:string;operationId:string;revision:number;
 accountId:string;zoneId:string;hostname:string;applicationId:string;allowPolicyIds:readonly string[];
 identityAllowlistDigest:string;allEffectivePoliciesInspected:true;exactHostnameOnly:true;
 defaultDeny:true;noBypassEveryoneWildcardOrServiceAuth:true;accountRequiresAccessProtection:true;
 originLoopbackOnly:true;originRequiresAccessJwtAndExactHost:true;originPort:number;
 positiveAndNegativeLocalOriginTestVerified:true;observedAtMs:number;validUntilMs:number;
};
export type TunnelPlanIdentity={
 ispId:string;nodeId:string;operationId:string;revision:number;ownerStaffId:number;
 accountId:string;zoneId:string;hostname:string;tunnelName:string;ownershipTag:string;
 dashboardPort:number;identityAllowlistDigest:string;identityCount:number;
};
export type PrivateCacheTunnelPlan=TunnelPlanIdentity&{
 status:"HOLD";runtimeEnabled:false;hostnameIsNotAccessCredential:true;publicAccessAllowed:false;
 accessApplicationId:string;accessPolicyIds:string[];
 fingerprint:string;
 ingress:{hostname:string;service:string;requireAccessJwt:true;fallbackService:"http_status:404"};
 dns:{type:"CNAME";name:string;target:null;proxied:true;comment:string;createOnly:true};
 prerequisites:string[];steps:string[];
};
export type TunnelCreatedResourceReceipt={
 kind:"OWNED_CACHE_TUNNEL_CREATED_AND_BOUND";ispId:string;nodeId:string;operationId:string;fingerprint:string;
 accountId:string;zoneId:string;hostname:string;tunnelName:string;tunnelId:string;
 createdByExactOperation:true;connectorBoundToApprovedNode:true;exactIngressAndCatchallVerified:true;noOtherRoutesVerified:true;
 observedAtMs:number;validUntilMs:number;
};
export type TunnelDnsCreatedResourceReceipt={
 kind:"OWNED_CACHE_DNS_CREATED";ispId:string;nodeId:string;operationId:string;fingerprint:string;accountId:string;zoneId:string;
 dnsRecordId:string;name:string;type:"CNAME";target:string;proxied:true;comment:string;createdByExactOperation:true;
};
export type TunnelRollbackApproval={
 kind:"OWNER_APPROVED_EXACT_CACHE_TUNNEL_ROLLBACK";ispId:string;nodeId:string;ownerStaffId:number;operationId:string;fingerprint:string;accountId:string;zoneId:string;
 approved:true;grantedAtMs:number;validUntilMs:number;
};
export type TunnelRollbackReadback={
 kind:"VERIFIED_EXACT_CACHE_RESOURCES";ispId:string;nodeId:string;operationId:string;fingerprint:string;
 accountId:string;zoneId:string;tunnelId:string;tunnelName:string;hostname:string;
 noUnexpectedRoutes:true;activeConnectorCount:number;dnsRecordId:string|null;dnsName:string|null;
 dnsTarget:string|null;dnsType:"CNAME"|null;dnsProxied:boolean|null;dnsComment:string|null;
 noOtherDnsRecordsReferToTunnel:true;observedAtMs:number;validUntilMs:number;
};
const hasKeys=(value:unknown,keys:string[])=>{
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(value,k)))deny("TUNNEL_INVALID_RECORD");
};
function identifiers(value:unknown){return typeof value==="string"&&value.length>=1&&value.length<=128&&value===value.trim()&&/^[A-Za-z0-9_.:-]+$/.test(value)}
function uuid(value:unknown){return typeof value==="string"&&value.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)}
function hex(value:unknown,length:number){return typeof value==="string"&&value.length===length&&/^[0-9a-f]+$/.test(value)}
function positive(value:unknown){return typeof value==="number"&&Number.isSafeInteger(value)&&value>0}
function port(value:unknown){return positive(value)&&Number(value)<=65535}
function dnsDomain(value:unknown):value is string {
 if(typeof value!=="string"||value.length>253||value.length<3||value!==value.trim()||value!==value.toLowerCase())return false;
 const labels=value.split(".");
 return labels.length>=2&&labels.every(label=>label.length>=1&&label.length<=63&&label===label.trim()&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))&&/^[a-z]{2,63}$/.test(labels[labels.length-1]);
}
function explicitEmail(value:unknown):value is string {
 if(typeof value!=="string"||value.length>254||value!==value.trim()||value!==value.toLowerCase())return false;
 const parts=value.split("@");
 return parts.length===2&&parts[0].length<=64&&/^[a-z0-9][a-z0-9_.+-]*[a-z0-9]$|^[a-z0-9]$/.test(parts[0])&&!parts[0].includes("..")&&dnsDomain(parts[1]);
}
function fresh(observed:number,expires:number,now:number){
 return positive(observed)&&positive(expires)&&positive(now)&&observed<=now&&expires>now&&expires>observed;
}
async function digest(value:unknown){
 return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,"0")).join("");
}
function verifiedScope(scope:TunnelOwnerScope){
 hasKeys(scope,["ispId","nodeId","ownerStaffId","ownerAuthorized","nodeBindingVerified"]);
 if(!identifiers(scope.ispId)||!identifiers(scope.nodeId)||!positive(scope.ownerStaffId)||scope.ownerAuthorized!==true||scope.nodeBindingVerified!==true)deny("TUNNEL_OWNER_NODE_AUTH_REQUIRED");
}
function validateApproval(scope:TunnelOwnerScope,a:TunnelApproval,now:number){
 verifiedScope(scope);
 hasKeys(a,["ispId","nodeId","ownerStaffId","operationId","revision","intent","approved","grantedAtMs","validUntilMs","accountId","zoneId","zoneDomain","approvedDomain","dashboardPort","permittedIdentityEmails"]);
 if(a.ispId!==scope.ispId||a.nodeId!==scope.nodeId||a.ownerStaffId!==scope.ownerStaffId||a.intent!=="IDENTITY_PROTECTED_DASHBOARD_TUNNEL"||a.approved!==true||!uuid(a.operationId)||!positive(a.revision)||!fresh(a.grantedAtMs,a.validUntilMs,now))deny("TUNNEL_OWNER_APPROVAL_REQUIRED");
 if(!hex(a.accountId,32)||!hex(a.zoneId,32)||!dnsDomain(a.zoneDomain)||!dnsDomain(a.approvedDomain)||a.approvedDomain===a.zoneDomain||!a.approvedDomain.endsWith("."+a.zoneDomain)||!port(a.dashboardPort))deny("TUNNEL_AUTHORIZED_ZONE_DOMAIN_REQUIRED");
 if(!Array.isArray(a.permittedIdentityEmails)||!a.permittedIdentityEmails.length||a.permittedIdentityEmails.length>64||!a.permittedIdentityEmails.every(explicitEmail)||new Set(a.permittedIdentityEmails).size!==a.permittedIdentityEmails.length)deny("TUNNEL_EXACT_IDENTITY_ALLOWLIST_REQUIRED");
}
function validateBinding(a:TunnelApproval,b:TunnelZoneEvidence,now:number){
 hasKeys(b,["kind","evidenceId","ispId","nodeId","operationId","revision","accountId","zoneId","zoneDomain","approvedDomain","dashboardPort","exactTenantAccountAndZoneVerified","dedicatedExistingCredentialScopeVerified","nodeOwnerAndLocalDashboardVerified","observedAtMs","validUntilMs"]);
 if(b.kind!=="VERIFIED_TENANT_ACCOUNT_ZONE_NODE_BINDING"||!uuid(b.evidenceId)||b.ispId!==a.ispId||b.nodeId!==a.nodeId||b.operationId!==a.operationId||b.revision!==a.revision||b.accountId!==a.accountId||b.zoneId!==a.zoneId||b.zoneDomain!==a.zoneDomain||b.approvedDomain!==a.approvedDomain||b.dashboardPort!==a.dashboardPort||b.exactTenantAccountAndZoneVerified!==true||b.dedicatedExistingCredentialScopeVerified!==true||b.nodeOwnerAndLocalDashboardVerified!==true||!fresh(b.observedAtMs,b.validUntilMs,now)||b.observedAtMs<a.grantedAtMs||b.validUntilMs>a.validUntilMs)deny("TUNNEL_VERIFIED_BINDING_REQUIRED");
}
// Prepare only the intended hostname identity before an Access application is
// configured. No DNS or tunnel creation plan is available from this helper.
export async function prepareCacheTunnelIdentity(scope:TunnelOwnerScope,a:TunnelApproval,b:TunnelZoneEvidence,now=Date.now()):Promise<TunnelPlanIdentity>{
 validateApproval(scope,a,now);validateBinding(a,b,now);
 const namespace=(await digest(["jupiter-cache-tunnel-v1",a.ispId,a.nodeId,a.accountId,a.zoneId,a.approvedDomain])).slice(0,32);
 const hostname="cache-"+namespace+"."+a.approvedDomain;
 if(!dnsDomain(hostname))deny("TUNNEL_AUTHORIZED_ZONE_DOMAIN_REQUIRED");
 return {ispId:a.ispId,nodeId:a.nodeId,operationId:a.operationId,revision:a.revision,ownerStaffId:a.ownerStaffId,accountId:a.accountId,zoneId:a.zoneId,
  hostname,tunnelName:"jbc-cache-"+namespace,ownershipTag:"jbc-cache-"+namespace+"-"+a.operationId,dashboardPort:a.dashboardPort,
  identityAllowlistDigest:await digest([...a.permittedIdentityEmails].sort()),identityCount:a.permittedIdentityEmails.length};
}
function validateAccess(a:TunnelApproval,id:TunnelPlanIdentity,e:TunnelAccessEvidence,now:number){
 hasKeys(e,["kind","evidenceId","ispId","nodeId","operationId","revision","accountId","zoneId","hostname","applicationId","allowPolicyIds","identityAllowlistDigest","allEffectivePoliciesInspected","exactHostnameOnly","defaultDeny","noBypassEveryoneWildcardOrServiceAuth","accountRequiresAccessProtection","originLoopbackOnly","originRequiresAccessJwtAndExactHost","originPort","positiveAndNegativeLocalOriginTestVerified","observedAtMs","validUntilMs"]);
 if(e.kind!=="VERIFIED_EXACT_IDENTITY_ACCESS"||!uuid(e.evidenceId)||e.ispId!==id.ispId||e.nodeId!==id.nodeId||e.operationId!==id.operationId||e.revision!==id.revision||e.accountId!==id.accountId||e.zoneId!==id.zoneId||e.hostname!==id.hostname||!uuid(e.applicationId)||!Array.isArray(e.allowPolicyIds)||e.allowPolicyIds.length<1||e.allowPolicyIds.length>64||!e.allowPolicyIds.every(uuid)||new Set(e.allowPolicyIds).size!==e.allowPolicyIds.length||e.identityAllowlistDigest!==id.identityAllowlistDigest||e.allEffectivePoliciesInspected!==true||e.exactHostnameOnly!==true||e.defaultDeny!==true||e.noBypassEveryoneWildcardOrServiceAuth!==true||e.accountRequiresAccessProtection!==true||e.originLoopbackOnly!==true||e.originRequiresAccessJwtAndExactHost!==true||e.originPort!==id.dashboardPort||e.positiveAndNegativeLocalOriginTestVerified!==true||!fresh(e.observedAtMs,e.validUntilMs,now)||e.observedAtMs<a.grantedAtMs||e.validUntilMs>a.validUntilMs)deny("TUNNEL_VERIFIED_PRIVATE_ACCESS_REQUIRED");
}
async function fingerprint(id:TunnelPlanIdentity,appId:string,policyIds:readonly string[]){
 return digest(["jupiter-cache-tunnel-plan-v1",id.ispId,id.nodeId,id.operationId,id.revision,id.ownerStaffId,id.accountId,id.zoneId,id.hostname,id.tunnelName,id.ownershipTag,id.dashboardPort,id.identityAllowlistDigest,id.identityCount,appId,[...policyIds].sort()]);
}
export async function planPrivateCacheTunnel(scope:TunnelOwnerScope,a:TunnelApproval,b:TunnelZoneEvidence,e:TunnelAccessEvidence,now=Date.now()):Promise<PrivateCacheTunnelPlan>{
 const id=await prepareCacheTunnelIdentity(scope,a,b,now);
 validateAccess(a,id,e,now);
 const accessPolicyIds=[...e.allowPolicyIds].sort();
 return {...id,status:"HOLD",runtimeEnabled:false,hostnameIsNotAccessCredential:true,publicAccessAllowed:false,accessApplicationId:e.applicationId,accessPolicyIds,
  fingerprint:await fingerprint(id,e.applicationId,accessPolicyIds),
  ingress:{hostname:id.hostname,service:"http://127.0.0.1:"+id.dashboardPort,requireAccessJwt:true,fallbackService:"http_status:404"},
  dns:{type:"CNAME",name:id.hostname,target:null,proxied:true,comment:id.ownershipTag,createOnly:true},
  prerequisites:[
   "This is a plan, not an operation. No Cloudflare calls, account selection, tunnel allocation, DNS changes, Access changes or credential retrieval.",
   "Use only a separate existing tenant-authorized least-privilege account/zone binding. The ERP operator or connected Cloudflare account is not automatically the ISP's authorized credential scope.",
   "Dedicated exact-host Access application and identity allowlist, default-deny, no bypass or overlapping wildcard. Account require-Access protection must already be verified; this code never enables or changes account-wide policy.",
   "Origin loopback listener, exact Host enforcement, independent Access JWT signature/issuer/audience/expiry enforcement, no public origin port. Outbound tunnel is not itself authentication.",
   "Provider token is private one-time node credential handoff only. Never log, store in D1, include in URLs, echo in responses, or pass to a different node. Token or UUID alone never authorizes ownership or dashboard access.",
   "A public DNS hostname can only be published with verified identity gate; never offer an anonymous dashboard, Quick Tunnel or raw IP fallback."
  ],
  steps:[
   "Revalidate owner approval, exact account/zone/domain, current node binding and Access policy before every external action.",
   "Create-only: verify no conflicting existing hostname/tunnel; if present, HOLD for ownership reconciliation. Create a dedicated remotely-managed tunnel with exact name and persist only safe created-resource receipt.",
   "Bind exact ingress to local loopback dashboard with required identity validation and unmatched fallback 404. Keep origin inaccessible until all controls and node binding are independently verified.",
   "Verify exact owned tunnel UUID and connector-to-node binding. Only then form the proxied CNAME target; do not overwrite customer DNS or expose fallback host.",
   "Re-read DNS, tunnel ingress and Access on exact hostname; independently test unauthorized/authorized identity and cross-tenant denial. Until these pass and owner authorizes the staged release, no usable endpoint is presented."
  ]};
}
function tunnelIdMatchesPlan(plan:PrivateCacheTunnelPlan,r:TunnelCreatedResourceReceipt){
 if(r.kind!=="OWNED_CACHE_TUNNEL_CREATED_AND_BOUND"||r.ispId!==plan.ispId||r.nodeId!==plan.nodeId||r.operationId!==plan.operationId||r.fingerprint!==plan.fingerprint||r.accountId!==plan.accountId||r.zoneId!==plan.zoneId||r.hostname!==plan.hostname||r.tunnelName!==plan.tunnelName||!uuid(r.tunnelId)||r.createdByExactOperation!==true||r.connectorBoundToApprovedNode!==true||r.exactIngressAndCatchallVerified!==true||r.noOtherRoutesVerified!==true)deny("TUNNEL_EXACT_CREATED_RESOURCE_REQUIRED");
}
function assertReceiptKeys(r:TunnelCreatedResourceReceipt){hasKeys(r,["kind","ispId","nodeId","operationId","fingerprint","accountId","zoneId","hostname","tunnelName","tunnelId","createdByExactOperation","connectorBoundToApprovedNode","exactIngressAndCatchallVerified","noOtherRoutesVerified","observedAtMs","validUntilMs"])}
// Still plan-only, and requires a fresh verified created-resource receipt from a
// future adapter. It cannot be called with an arbitrary user-provided UUID.
export async function planExactCacheDns(scope:TunnelOwnerScope,a:TunnelApproval,b:TunnelZoneEvidence,e:TunnelAccessEvidence,r:TunnelCreatedResourceReceipt,now=Date.now()){
 const plan=await planPrivateCacheTunnel(scope,a,b,e,now);
 assertReceiptKeys(r);tunnelIdMatchesPlan(plan,r);
 if(!fresh(r.observedAtMs,r.validUntilMs,now)||r.observedAtMs<a.grantedAtMs||r.validUntilMs>a.validUntilMs)deny("TUNNEL_FRESH_RESOURCE_READBACK_REQUIRED");
 return {status:"HOLD" as const,runtimeEnabled:false as const,accountId:plan.accountId,zoneId:plan.zoneId,operationId:plan.operationId,fingerprint:plan.fingerprint,
  dns:{...plan.dns,target:r.tunnelId+".cfargotunnel.com"}};
}
// Rollback verification is independent of the original Access evidence expiry:
// a misconfigured/expired Access policy must not prevent safe cleanup. Require
// a new exact owner cleanup approval, the original persisted plan, original
// created-resource receipts and current provider readback. No Access deletion.
export async function planExactCacheTunnelRollback(scope:TunnelOwnerScope,plan:PrivateCacheTunnelPlan,a:TunnelRollbackApproval,tunnel:TunnelCreatedResourceReceipt,dns:TunnelDnsCreatedResourceReceipt|null,current:TunnelRollbackReadback,now=Date.now()){
 verifiedScope(scope);
 hasKeys(a,["kind","ispId","nodeId","ownerStaffId","operationId","fingerprint","accountId","zoneId","approved","grantedAtMs","validUntilMs"]);
 if(a.kind!=="OWNER_APPROVED_EXACT_CACHE_TUNNEL_ROLLBACK"||a.approved!==true||a.ispId!==scope.ispId||a.nodeId!==scope.nodeId||a.ownerStaffId!==scope.ownerStaffId||a.operationId!==plan.operationId||a.fingerprint!==plan.fingerprint||a.accountId!==plan.accountId||a.zoneId!==plan.zoneId||plan.ispId!==scope.ispId||plan.nodeId!==scope.nodeId||!fresh(a.grantedAtMs,a.validUntilMs,now))deny("TUNNEL_EXACT_ROLLBACK_APPROVAL_REQUIRED");
 if(!hex(plan.accountId,32)||!hex(plan.zoneId,32)||!uuid(plan.operationId)||!uuid(plan.accessApplicationId)||!Array.isArray(plan.accessPolicyIds)||!plan.accessPolicyIds.every(uuid)||!dnsDomain(plan.hostname)||!hex(plan.identityAllowlistDigest,64)||plan.status!=="HOLD"||plan.runtimeEnabled!==false||plan.hostnameIsNotAccessCredential!==true||plan.publicAccessAllowed!==false||plan.fingerprint!==await fingerprint(plan,plan.accessApplicationId,plan.accessPolicyIds))deny("TUNNEL_INVALID_STORED_PLAN");
 const namespace=plan.tunnelName.startsWith("jbc-cache-")?plan.tunnelName.slice("jbc-cache-".length):"";
 if(!hex(namespace,32)||!plan.hostname.startsWith("cache-"+namespace+".")||plan.ownershipTag!==plan.tunnelName+"-"+plan.operationId)deny("TUNNEL_INVALID_STORED_PLAN");
 assertReceiptKeys(tunnel);tunnelIdMatchesPlan(plan,tunnel);
 // The original receipt is historical, not permission to delete: fresh
 // readback below must independently confirm the exact owned resources.
 if(!positive(tunnel.observedAtMs)||tunnel.observedAtMs>now)deny("TUNNEL_INVALID_STORED_RECEIPT");
 const target=tunnel.tunnelId+".cfargotunnel.com";
 if(dns!==null){
  hasKeys(dns,["kind","ispId","nodeId","operationId","fingerprint","accountId","zoneId","dnsRecordId","name","type","target","proxied","comment","createdByExactOperation"]);
  if(dns.kind!=="OWNED_CACHE_DNS_CREATED"||dns.ispId!==plan.ispId||dns.nodeId!==plan.nodeId||dns.operationId!==plan.operationId||dns.fingerprint!==plan.fingerprint||dns.accountId!==plan.accountId||dns.zoneId!==plan.zoneId||!hex(dns.dnsRecordId,32)||dns.name!==plan.hostname||dns.type!=="CNAME"||dns.target!==target||dns.proxied!==true||dns.comment!==plan.ownershipTag||dns.createdByExactOperation!==true)deny("TUNNEL_EXACT_CREATED_DNS_REQUIRED");
 }
 hasKeys(current,["kind","ispId","nodeId","operationId","fingerprint","accountId","zoneId","tunnelId","tunnelName","hostname","noUnexpectedRoutes","activeConnectorCount","dnsRecordId","dnsName","dnsTarget","dnsType","dnsProxied","dnsComment","noOtherDnsRecordsReferToTunnel","observedAtMs","validUntilMs"]);
 if(current.kind!=="VERIFIED_EXACT_CACHE_RESOURCES"||current.ispId!==plan.ispId||current.nodeId!==plan.nodeId||current.operationId!==plan.operationId||current.fingerprint!==plan.fingerprint||current.accountId!==plan.accountId||current.zoneId!==plan.zoneId||current.tunnelId!==tunnel.tunnelId||current.tunnelName!==plan.tunnelName||current.hostname!==plan.hostname||current.noUnexpectedRoutes!==true||current.noOtherDnsRecordsReferToTunnel!==true||!Number.isSafeInteger(current.activeConnectorCount)||current.activeConnectorCount<0||!fresh(current.observedAtMs,current.validUntilMs,now)||current.observedAtMs<a.grantedAtMs||current.validUntilMs>a.validUntilMs)deny("TUNNEL_FRESH_EXACT_ROLLBACK_READBACK_REQUIRED");
 if(dns!==null){
  if(current.dnsRecordId!==dns.dnsRecordId||current.dnsName!==dns.name||current.dnsTarget!==dns.target||current.dnsType!==dns.type||current.dnsProxied!==true||current.dnsComment!==dns.comment)deny("TUNNEL_DNS_CHANGED_ROLLBACK_DENIED");
 }else if([current.dnsRecordId,current.dnsName,current.dnsTarget,current.dnsType,current.dnsProxied,current.dnsComment].some(value=>value!==null))deny("TUNNEL_UNOWNED_DNS_ROLLBACK_DENIED");
 const actions:Array<{kind:"DELETE_EXACT_DNS_RECORD"|"DELETE_EXACT_TUNNEL";accountId:string;zoneId:string;id:string;expectedName:string;expectedTarget?:string}>=[];
 if(dns)actions.push({kind:"DELETE_EXACT_DNS_RECORD",accountId:plan.accountId,zoneId:plan.zoneId,id:dns.dnsRecordId,expectedName:plan.hostname,expectedTarget:target});
 const blocked=current.activeConnectorCount>0;
 if(!blocked)actions.push({kind:"DELETE_EXACT_TUNNEL",accountId:plan.accountId,zoneId:plan.zoneId,id:tunnel.tunnelId,expectedName:plan.tunnelName});
 return {status:"HOLD" as const,runtimeEnabled:false as const,actions,blockedTunnelDeletion:blocked,accessApplicationRetained:true as const,
  warning:"Plan only. Re-read exact resource IDs, ownership marker, target, current references and connector count before each future action. Delete DNS first; verify removal. If an approved connector remains active, stop that node separately and revalidate. Never delete Access, other tunnels, shared DNS or tenant services."};
}
