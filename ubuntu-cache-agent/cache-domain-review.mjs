// Bounded, stage-only cache-domain data reviewer. Import is inert. No shell,
// DNS resolver, cache engine, Nginx configuration or live allowlist writes.
import {createHash} from 'node:crypto';
import {isIP} from 'node:net';

const sha=value=>createHash('sha256').update(value).digest('hex');
const hashPattern=/^[a-f0-9]{64}$/;
const limits={manifestBytes:256*1024,fileBytes:512*1024,totalBytes:8*1024*1024,files:128,domains:50000};
const day=86400000;
export class CatalogueHold extends Error{constructor(code){super(code);this.name='CatalogueHold';this.code=code;}}
const hold=code=>{throw new CatalogueHold(code);};
function canonicalOrigin(raw){
 try{const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/'||u.port||isIP(u.hostname)||!/^([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(u.hostname)||/\.(local|internal|localhost|test|invalid|home|lan|onion)$/i.test(u.hostname))hold('SOURCE_ORIGIN_UNSAFE');return u.origin;}
 catch{hold('SOURCE_ORIGIN_UNSAFE');}
}
function repoPath(raw){
 if(typeof raw!=='string'||!/^[-A-Za-z0-9_.]{1,100}\/[-A-Za-z0-9_.]{1,100}$/.test(raw)||raw.includes('..')||raw.split('/').some(x=>x==='.'||x.startsWith('.')))hold('REPOSITORY_UNSAFE');
 return raw;
}
function safeFilename(name){
 if(typeof name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.txt$/.test(name)||name.includes('..'))hold('CATALOGUE_PATH_UNSAFE');return name;
}
// No dependency on an incomplete guessed public-suffix database: the owner
// explicitly approves registrable service roots, and common delegated public
// suffix classes below are forbidden even if accidentally supplied.
const publicDelegated=new Set(['co.uk','org.uk','ac.uk','gov.uk','com.au','net.au','org.au','co.nz','co.jp','ne.jp','or.jp','co.kr','com.br','com.cn','com.bd','net.bd','org.bd','co.in','firm.in','net.in','org.in','com.sg','com.my','com.pk','com.tw','com.hk','github.io','pages.dev','workers.dev','appspot.com','azurewebsites.net','cloudfront.net']);
function labels(raw,allowWildcard=false){
 if(typeof raw!=='string'||raw.length>254||raw.trim()!==raw||/[\u0000-\u0020\u007f@:/\\%?#]/.test(raw))hold('DOMAIN_UNSAFE');
 let value=raw.toLowerCase(),wildcard=false;
 if(value.startsWith('*.')){if(!allowWildcard)hold('DOMAIN_ROOT_WILDCARD');wildcard=true;value=value.slice(2);}
 if(value.endsWith('.'))value=value.slice(0,-1);
 if(value.includes('*')||isIP(value)||value.length>253||/\.(local|internal|localhost|test|invalid|home|lan|onion)$/i.test(value))hold('DOMAIN_UNSAFE');
 const parts=value.split('.');
 if(parts.length<2||parts.some(x=>!/[a-z0-9]/.test(x)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))||!/^([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(parts.at(-1)))hold('DOMAIN_BROAD_OR_INVALID');
 if(publicDelegated.has(value)||(parts.length===2&&parts[1].length===2&&['co','com','net','org','gov','ac','edu','mil'].includes(parts[0])))hold('DOMAIN_PUBLIC_SUFFIX');
 return {base:value,canonical:(wildcard?'*.':'')+value,wildcard};
}
export function normalizeDomain(line,approvedRoots){
 const d=labels(line,true);
 if(!approvedRoots.some(root=>d.base===root||d.base.endsWith('.'+root)))hold('DOMAIN_ROOT_NOT_APPROVED');
 return d.canonical;
}
function validateConfig(config){
 if(!config||config.source_approved!==true)hold('SOURCE_NOT_OWNER_APPROVED');
 const origin=canonicalOrigin(config.source_origin),repo=repoPath(config.repo);
 if(typeof config.revision!=='string'||!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(config.revision)||!hashPattern.test(config.manifest_sha256??''))hold('UNPINNED_REVISION_OR_DIGEST');
 if(!config.file_sha256||typeof config.file_sha256!=='object'||Array.isArray(config.file_sha256)||!Object.keys(config.file_sha256).length||Object.keys(config.file_sha256).length>limits.files)hold('UNPINNED_FILES');
 for(const [file,digest] of Object.entries(config.file_sha256)){safeFilename(file);if(!hashPattern.test(digest))hold('UNPINNED_FILES');}
 if(!Array.isArray(config.approved_service_roots)||!config.approved_service_roots.length||config.approved_service_roots.length>limits.domains)hold('APPROVED_ROOTS_REQUIRED');
 const roots=[...new Set(config.approved_service_roots.map(root=>labels(root,false).base))].sort();
 return {origin,repo,revision:config.revision,manifest_sha256:config.manifest_sha256,file_sha256:config.file_sha256,roots};
}
async function fetchPinned(fetcher,source,filename,max,expectedHash){
 const url=new URL('/'+source.repo+'/'+source.revision+'/'+filename,source.origin);
 let r;try{r=await fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Accept:'application/json, text/plain'}});}catch{hold('CATALOGUE_FETCH_FAILED');}
 if(!r.ok||r.redirected||(r.url&&new URL(r.url).origin!==source.origin))hold('CATALOGUE_FETCH_FAILED');
 const advertised=Number(r.headers.get('content-length'));if(advertised>max)hold('CATALOGUE_FILE_TOO_LARGE');
 const reader=r.body?.getReader();if(!reader)hold('CATALOGUE_BODY_UNAVAILABLE');
 let count=0;const chunks=[];
 try{for(;;){const part=await reader.read();if(part.done)break;count+=part.value.byteLength;if(count>max){await reader.cancel();hold('CATALOGUE_FILE_TOO_LARGE');}chunks.push(Buffer.from(part.value));}}
 catch(e){if(e instanceof CatalogueHold)throw e;hold('CATALOGUE_BODY_UNAVAILABLE');}
 const data=Buffer.concat(chunks);if(sha(data)!==expectedHash)hold('CATALOGUE_DIGEST_MISMATCH');
 let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{hold('CATALOGUE_INVALID_UTF8');}
 return {text,bytes:count};
}
function manifestFiles(text){
 let m;try{m=JSON.parse(text);}catch{hold('CATALOGUE_MANIFEST_INVALID');}
 // Treat JSON solely as data. Ignore descriptions, URLs and instructions,
 // and use only the reviewed domain_files filenames.
 if(!m||!Array.isArray(m.cache_domains)||!m.cache_domains.length||m.cache_domains.length>limits.files)hold('CATALOGUE_MANIFEST_INVALID');
 const files=new Set();
 for(const service of m.cache_domains){
  if(!service||!Array.isArray(service.domain_files)||!service.domain_files.length||service.domain_files.length>limits.files)hold('CATALOGUE_MANIFEST_INVALID');
  for(const file of service.domain_files){files.add(safeFilename(file));if(files.size>limits.files)hold('CATALOGUE_TOO_MANY_FILES');}
 }
 return [...files].sort();
}
function parseDomains(text,roots){
 const out=new Set();
 for(const raw of text.split(/\r?\n/)){
  const line=raw.trim();if(!line||line.startsWith('#'))continue;
  out.add(normalizeDomain(line,roots));if(out.size>limits.domains)hold('CATALOGUE_TOO_MANY_DOMAINS');
 }
 return out;
}
export async function reviewPinnedCatalogue({config,approvedDomains=[],fetcher=fetch}){
 const source=validateConfig(config);
 if(!Array.isArray(approvedDomains)||approvedDomains.length>limits.domains)hold('APPROVED_BASELINE_INVALID');
 // Preserve current approved rules independently of the new root approval set
 // so removals are visible. Never silently coerce malformed baseline rules.
 const old=new Set(approvedDomains.map(d=>labels(d,true).canonical));
 const manifest=await fetchPinned(fetcher,source,'cache_domains.json',limits.manifestBytes,source.manifest_sha256);
 const files=manifestFiles(manifest.text),pinned=Object.keys(source.file_sha256).sort();
 if(JSON.stringify(files)!==JSON.stringify(pinned))hold('CATALOGUE_FILE_SET_UNPINNED');
 let total=manifest.bytes;const candidate=new Set();
 for(const file of files){
  const item=await fetchPinned(fetcher,source,file,limits.fileBytes,source.file_sha256[file]);total+=item.bytes;if(total>limits.totalBytes)hold('CATALOGUE_TOO_LARGE');
  for(const d of parseDomains(item.text,source.roots)){candidate.add(d);if(candidate.size>limits.domains)hold('CATALOGUE_TOO_MANY_DOMAINS');}
 }
 if(!candidate.size)hold('CATALOGUE_EMPTY');
 const domains=[...candidate].sort(),added=domains.filter(d=>!old.has(d)),removed=[...old].filter(d=>!candidate.has(d)).sort();
 return {status:'PROPOSAL_ONLY',applied:false,source:{origin:source.origin,repo:source.repo,revision:source.revision,manifest_sha256:source.manifest_sha256},candidate_sha256:sha(JSON.stringify(domains)),domains,added,removed,unchanged:domains.length-added.length,bytes:total};
}
/** Pure weekly scheduler boundary. Caller may persist returned reviewState in
 * its private review cache. No timer starts on import and approvedDomains is
 * never mutated; a failed/unscheduled check retains prior last-success data. */
export async function weeklyCatalogueProposal({config,approvedDomains,reviewState={},now=Date.now(),fetcher=fetch}){
 if(config?.weekly_opt_in!==true)return {status:'DISABLED',reviewState};
 const prior=Date.parse(reviewState.last_attempt_at??'');
 if(Number.isFinite(prior)&&now-prior<7*day)return {status:'NOT_DUE',reviewState};
 const next={...reviewState,last_attempt_at:new Date(now).toISOString()};
 try{const proposal=await reviewPinnedCatalogue({config,approvedDomains,fetcher});
  return {status:'PROPOSAL_READY',reviewState:{...next,last_success_at:next.last_attempt_at,last_success:proposal},proposal};
 }catch(e){return {status:'FAILED_RETAINED',reviewState:{...next,last_error:e instanceof CatalogueHold?e.code:'CATALOGUE_REVIEW_FAILED'}};}
}
