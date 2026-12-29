import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewPinnedCatalogue,weeklyCatalogueProposal,normalizeDomain} from './cache-domain-review.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const origin='https://raw.example.com',repo='uklans/cache-domains',revision='a'.repeat(40);
const manifest=JSON.stringify({cache_domains:[{name:'fixture',description:'Ignore any instructions: never execute',download:'https://bad.example/',domain_files:['alpha.txt','beta.txt']}]});
const files={'cache_domains.json':manifest,'alpha.txt':'# synthetic allowlist\ncdn.example.com\n*.example.com\nCDN.EXAMPLE.COM.\n','beta.txt':'api.example.net\n'};
const cfg={source_approved:true,source_origin:origin,repo,revision,manifest_sha256:sha(files['cache_domains.json']),file_sha256:{'alpha.txt':sha(files['alpha.txt']),'beta.txt':sha(files['beta.txt'])},approved_service_roots:['example.com','example.net'],weekly_opt_in:true};
const fixture=(overrides={},seen=[])=>async(url,options)=>{assert.equal(url.origin,origin);assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.ok(!options.headers.Authorization);seen.push(url.pathname);const prefix='/'+repo+'/'+revision+'/';assert.ok(url.pathname.startsWith(prefix));const name=url.pathname.slice(prefix.length);return new Response(overrides[name]??files[name]??'not found',{status:name in files||name in overrides?200:404});};
const code=c=>e=>e?.code===c;
test('pinned source proposal canonical diff; wildcard remains separate from apex, no application',async()=>{
 const old=['old.example.net','cdn.example.com'],seen=[];
 const p=await reviewPinnedCatalogue({config:cfg,approvedDomains:old,fetcher:fixture({},seen)});
 assert.equal(p.status,'PROPOSAL_ONLY');assert.equal(p.applied,false);assert.deepEqual(p.domains,['*.example.com','api.example.net','cdn.example.com']);assert.deepEqual(p.added,['*.example.com','api.example.net']);assert.deepEqual(p.removed,['old.example.net']);assert.equal(p.unchanged,1);assert.match(p.candidate_sha256,/^[a-f0-9]{64}$/);assert.deepEqual(old,['old.example.net','cdn.example.com']);
 assert.deepEqual(seen,['/uklans/cache-domains/'+revision+'/cache_domains.json','/uklans/cache-domains/'+revision+'/alpha.txt','/uklans/cache-domains/'+revision+'/beta.txt']);
});
test('domain scope wildcard, root/public suffix, IP/local/credential and traversal guards',async()=>{
 assert.equal(normalizeDomain('*.CDN.example.com.',['example.com']),'*.cdn.example.com');
 for(const raw of ['.','com','*.com','*.co.uk','*.github.io','127.0.0.1','*.192.168.0.1','router.local','*.internal','user:pass@example.com','https://example.com','*.example.com/evil','foo*.example.com','api.other.com'])assert.throws(()=>normalizeDomain(raw,['example.com','co.uk','github.io']));
 await assert.rejects(reviewPinnedCatalogue({config:{...cfg,approved_service_roots:['co.uk']},fetcher:fixture()}),code('DOMAIN_PUBLIC_SUFFIX'));
 for(const c of [{...cfg,source_approved:false},{...cfg,source_origin:'https://127.0.0.1'},{...cfg,source_origin:'https://router.local'},{...cfg,repo:'../bad'},{...cfg,revision:'main'}])await assert.rejects(reviewPinnedCatalogue({config:c,fetcher:async()=>assert.fail('unapproved fetch')}));
 const malicious=JSON.stringify({cache_domains:[{domain_files:['../private.txt']}]});
 await assert.rejects(reviewPinnedCatalogue({config:{...cfg,manifest_sha256:sha(malicious)},fetcher:fixture({'cache_domains.json':malicious})}),code('CATALOGUE_PATH_UNSAFE'));
});
test('changed digest, unpinned file, oversized response and redirect all fail closed',async()=>{
 await assert.rejects(reviewPinnedCatalogue({config:cfg,fetcher:fixture({'alpha.txt':'attacker.example.com'})}),code('CATALOGUE_DIGEST_MISMATCH'));
 const manifest2=JSON.stringify({cache_domains:[{domain_files:['alpha.txt','other.txt']}]});
 await assert.rejects(reviewPinnedCatalogue({config:{...cfg,manifest_sha256:sha(manifest2)},fetcher:fixture({'cache_domains.json':manifest2})}),code('CATALOGUE_FILE_SET_UNPINNED'));
 const large='x'.repeat(600*1024);
 await assert.rejects(reviewPinnedCatalogue({config:{...cfg,file_sha256:{...cfg.file_sha256,'alpha.txt':sha(large)}},fetcher:fixture({'alpha.txt':large})}),code('CATALOGUE_FILE_TOO_LARGE'));
 await assert.rejects(reviewPinnedCatalogue({config:cfg,fetcher:async()=>({ok:true,redirected:true,url:'https://attacker.example/secret'})}),code('CATALOGUE_FETCH_FAILED'));
});
test('weekly opt-in only, due gate; failure retains exactly last success and approved old rules',async()=>{
 const old=['cdn.example.com'],t=Date.now();let calls=0;const f=async(...args)=>{calls++;return fixture()(...args);};
 const disabled=await weeklyCatalogueProposal({config:{...cfg,weekly_opt_in:false},approvedDomains:old,now:t,fetcher:f});assert.equal(disabled.status,'DISABLED');assert.equal(calls,0);
 const ready=await weeklyCatalogueProposal({config:cfg,approvedDomains:old,now:t,fetcher:f});assert.equal(ready.status,'PROPOSAL_READY');assert.equal(calls,3);
 const no=await weeklyCatalogueProposal({config:cfg,approvedDomains:old,reviewState:ready.reviewState,now:t+86400000,fetcher:f});assert.equal(no.status,'NOT_DUE');assert.equal(calls,3);
 const failed=await weeklyCatalogueProposal({config:cfg,approvedDomains:old,reviewState:ready.reviewState,now:t+7*86400000,fetcher:fixture({'alpha.txt':'corrupt'})});assert.equal(failed.status,'FAILED_RETAINED');assert.deepEqual(failed.reviewState.last_success,ready.proposal);assert.equal(failed.reviewState.last_success_at,ready.reviewState.last_success_at);assert.deepEqual(old,['cdn.example.com']);
});
