// Read-only cache engine review planner. No subprocess, fetch, installation, DNS,
// firewall, container, router, service, or filesystem mutations. Input evidence
// is an untrusted operator snapshot, never attestation or authorization to apply.
const digest=/^sha256:[a-f0-9]{64}$/;
const commit=/^[a-f0-9]{40}$/;
const domain=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const services=[{transport:"udp",port:53},{transport:"tcp",port:53},{transport:"tcp",port:80},{transport:"tcp",port:443}];
function ip(value){
 if(typeof value!=="string"||!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(value))return null;
 const parts=value.split(".").map(Number);if(parts.some(v=>v>255))return null;
 return parts.reduce((sum,v)=>sum*256+v,0)>>>0;
}
function cidr(value){
 if(typeof value!=="string")return null;
 const parts=value.split("/");if(parts.length!==2||!/^([0-9]|[12][0-9]|3[0-2])$/.test(parts[1]))return null;
 const n=ip(parts[0]),prefix=Number(parts[1]);if(n===null)return null;
 const size=2**(32-prefix),start=Math.floor(n/size)*size;
 return n===start?{value,start,end:start+size-1,prefix}:null;
}
const privateRanges=["10.0.0.0/8","172.16.0.0/12","192.168.0.0/16","100.64.0.0/10"].map(cidr);
const member=(range,n)=>n!==null&&n>=range.start&&n<=range.end;
const privateCidr=r=>!!r&&privateRanges.some(p=>r.start>=p.start&&r.end<=p.end);
const privateAddress=n=>privateRanges.some(r=>member(r,n));
const forbiddenResolvers=["0.0.0.0/8","127.0.0.0/8","169.254.0.0/16","192.0.0.0/24","192.0.2.0/24","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/4","240.0.0.0/4"].map(cidr);
function list(value,max){return Array.isArray(value)&&value.length>0&&value.length<=max?value:[]}
function storageRoot(path){
 // Plan supports a dedicated Linux path only. No relative/traversal/shell syntax,
 // system directory or arbitrary existing-service roots; host validation remains.
 return typeof path==="string"&&/^\/(?:srv|mnt|var\/lib)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path)&&path.length<=240
}
function listenerConflict(listener,lan){
 if(!listener||!Number.isInteger(listener.port)||!["tcp","udp"].includes(listener.transport))return false;
 return services.some(s=>s.port===listener.port&&s.transport===listener.transport)&&
 (listener.address===lan||listener.address==="0.0.0.0"||listener.address==="::"||listener.address==="*"||listener.address==="::ffff:"+lan||typeof listener.address!=="string"||
 (ip(listener.address)===null&&listener.address!=="::1"));
}
export function buildCacheEngineReviewPlan(config={}){
 const c=config&&typeof config==="object"&&!Array.isArray(config)?config:{},blockers=[];
 const fail=(condition,code)=>{if(!condition)blockers.push(code)};
 const host=c.hostEvidence&&typeof c.hostEvidence==="object"?c.hostEvidence:{};
 const lan=ip(c.lanAddress),lanRange=cidr(c.lanNetwork);
 const subscribers=list(c.subscriberNetworks,64).map(cidr);
 const resolvers=list(c.upstreamResolvers,4).map(v=>({address:v,n:ip(v)}));
 const selectedDomains=list(c.authorizedDomains,100);
 const allowDomains=selectedDomains.length>0&&selectedDomains.every(v=>typeof v==="string"&&domain.test(v)&&!v.endsWith(".local")&&!v.endsWith(".localhost")&&!v.endsWith(".internal")&&!v.endsWith(".test"))&&new Set(selectedDomains).size===selectedDomains.length;
 fail(c.platform==="ubuntu_linux"||c.platform==="linux_vm_on_windows","USE_LINUX_HOST_OR_DEDICATED_LINUX_VM");
 fail(privateAddress(lan)&&privateCidr(lanRange)&&member(lanRange,lan)&&(lanRange.prefix>=31||lan!==lanRange.start&&lan!==lanRange.end),"PRIVATE_LAN_ADDRESS_REQUIRED");
 fail(Array.isArray(host.observedAddresses)&&host.observedAddresses.includes(c.lanAddress)&&host.lanAddressVerified===true,"VERIFY_LAN_ADDRESS_ON_TARGET");
 fail(subscribers.length>0&&subscribers.every(privateCidr)&&new Set(subscribers.map(x=>x?.value)).size===subscribers.length,"EXPLICIT_PRIVATE_SUBSCRIBER_CIDRS_REQUIRED");
 fail(host.subscriberIsolationVerified===true&&host.dockerForwardingAclVerified===true&&host.ipv6ExposureDenied===true,"VERIFY_PRIVATE_INGRESS_ACL_INCLUDING_CONTAINER_FORWARDING_AND_IPV6");
 fail(resolvers.length>0&&resolvers.every(r=>r.n!==null&&r.n!==lan&&!forbiddenResolvers.some(f=>member(f,r.n)))&&new Set(resolvers.map(r=>r.address)).size===resolvers.length&&host.upstreamResolverApproved===true&&host.dnsLoopTestPassed===true,"APPROVE_UPSTREAM_RESOLVERS_AND_VERIFY_NO_DNS_LOOP");
 const validListeners=Array.isArray(host.listeners)&&host.listenerScanComplete===true&&host.listeners.every(l=>l&&Number.isInteger(l.port)&&l.port>=1&&l.port<=65535&&["tcp","udp"].includes(l.transport)&&typeof l.address==="string");
 fail(validListeners,"SCAN_ALL_TCP_UDP_LISTENERS_BEFORE_INSTALL");
 fail(validListeners&&!host.listeners.some(l=>listenerConflict(l,c.lanAddress)),"LISTENER_CONFLICT_DO_NOT_STOP_EXISTING_SERVICE");
 fail(storageRoot(c.storageRoot)&&host.storageRootVacant===true&&host.storageSymlinkFree===true&&host.storageFilesystemVerified===true,"VERIFY_DEDICATED_VACANT_STORAGE_ROOT_WITHOUT_SYMLINKS");
 fail(Number.isSafeInteger(c.cacheBytes)&&c.cacheBytes>0&&Number.isSafeInteger(host.freeDiskBytes)&&Number.isSafeInteger(c.reserveBytes)&&c.reserveBytes>0&&c.cacheBytes<=host.freeDiskBytes-c.reserveBytes,"VERIFY_DISK_BUDGET_AND_RESERVE");
 fail(digest.test(c.monolithicDigest??"")&&digest.test(c.dnsDigest??"")&&commit.test(c.domainCatalogCommit??"")&&digest.test(c.domainPolicyArtifactDigest??"")&&host.artifactProvenanceVerified===true&&host.catalogImmutableVerified===true,"PIN_AND_VERIFY_OFFICIAL_IMAGES_AND_DOMAIN_POLICY_ARTIFACT");
 fail(allowDomains&&host.domainPolicyReviewPassed===true&&host.domainPolicyMatchesDnsAndProxy===true,"REVIEW_AUTHORITATIVE_EXACT_DOMAIN_ALLOWLIST");
 fail(host.strictHttpHostAllowlistVerified===true&&host.strictSniAllowlistVerified===true&&host.resolvedDestinationPolicyVerified===true&&host.noUserSpecificCachingVerified===true,"VERIFY_NO_OPEN_PROXY_NO_PRIVATE_OR_RESERVED_DESTINATIONS_AND_NO_PRIVATE_CONTENT");
 fail(host.nginxVersionModulesVerified===true&&host.nginxConfigTestPassed===true,"VERIFY_NGINX_VERSION_MODULES_AND_NGINX_T");
 fail(host.rollbackEvidenceVerified===true,"REQUIRE_ROLLBACK_AND_SUBSCRIBER_DNS_RESTORE_EVIDENCE");
 // Never render an executable Compose file or copy unvalidated arbitrary strings.
 // Even a complete supplied snapshot remains HOLD until independent host UAT.
 const validPlan=blockers.length===0;
 return {status:"HOLD",applyAuthorized:false,hostEvidenceVerified:false,planInputsComplete:validPlan,
  blockers,engine:"LanCache monolithic + LanCache DNS on Linux",nativeWindows:"Unsupported for this rollout: native nginx/Windows has limited concurrency and no UDP; use dedicated Linux VM, prove LAN reachability/ACL first.",
  protocol:{http:"Only selected publisher-authorized public static content; no arbitrary Host, CONNECT, private or authenticated responses; verify cache keys and bypass behavior.",
    https:"TLS SNI pass-through only for explicitly reviewed hosts; no decryption, certificate substitution or HTTPS cache.",dns:"TCP/UDP private subscriber allowlist only; approved recursive upstream; no public listener."},
  ...(validPlan?{preview:{bindAddress:c.lanAddress,subscriberNetworks:subscribers.map(s=>s.value),upstreamResolvers:resolvers.map(r=>r.address),storageRoot:c.storageRoot,cacheBytes:c.cacheBytes,reserveBytes:c.reserveBytes,
   proposedListeners:services.map(x=>({...x,address:c.lanAddress})),authorizedDomains:selectedDomains.slice(),monolithicImage:"lancachenet/monolithic@"+c.monolithicDigest,dnsImage:"lancachenet/lancache-dns@"+c.dnsDigest,domainCatalogCommit:c.domainCatalogCommit,domainPolicyArtifactDigest:c.domainPolicyArtifactDigest}}:{}),
  acceptance:["independently verify host snapshot and reviewed image digests, per-architecture manifests, source release and frozen policy; never pull floating latest or allow runtime policy fetch",
   "block all non-subscriber ingress and unapproved egress including Docker forwarding, IPv6, private/reserved destinations, DNS rebinding; test TCP and UDP 53 and HTTP/SNI 80/443 from admitted and non-admitted hosts",
   "run nginx -V and nginx -t against isolated configuration; validate strict hostname and SNI policies with negative/positive tests before subscriber DNS change",
   "test cold/warm authorized HTTP content and safe cache key isolation, non-cache fallback, uncached end-to-end TLS certificate, resolver recursion, no router changes until owner authorizes",
   "test rollback by restoring previously recorded DNS settings, restarting only dedicated newly created units/containers if required; preserve existing services and cache data; no deletion"],
  caveat:"Stock LanCache deployment is not proof of strict Host/SNI/destination policy. This is a non-executable review plan, not a working engine or a verified machine. No service, container or firewall changes performed."};
}
