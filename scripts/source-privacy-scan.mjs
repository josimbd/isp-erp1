#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
const sha=s=>createHash("sha256").update(s).digest("hex");
// Exact prior and current owner-approved public baseline snapshots only.
// The prior digest is retained for scanning historic commit trees, not runtime import.
const knownOriginals=new Set(["93488abaf0d06890f3a3f157e1d8e7252512298484eca69218efb697369f6a81","73060f323e4c904b0fcb5b28a10bd1dd3e39996c6c4091abd5e49ad806d716cd","45ffec2329941614ac024a2461ee22612617b5ce303c8e764581993371adb6dc"]);
const rules=[
 ["provider-token",/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sk_live_[A-Za-z0-9]{16,}|xox[baprs]-[0-9A-Za-z-]{15,}|AIza[0-9A-Za-z_-]{30,})\b/g],
 ["private-key-block",/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]{48,}-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g],
 ["bd-mobile",/(?<![0-9])(?:\+?880|0)1[3-9][0-9]{8}(?![0-9])/g],
 ["url-credential",/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]{1,128}:[^\s/@'"]{8,256}@/gi],
 ["email-shaped",/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi],
 ["contextual-nid",/(?:["']?(?:nid(?:_number)?|national[_-]?id)["']?\s*[:=]\s*["']?)(?:[0-9]{10}|[0-9]{13}|[0-9]{17})(?![0-9])/gi],
 ["short-literal-secret",/(?:["']?(?:password|passwd|api[_-]?secret|client[_-]?secret)["']?\s*[:=]\s*["'])([A-Za-z0-9_@.+/=-]{8,19})(?=["'])/gi],
 ["escaped-private-key",/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\\[rn])+[A-Za-z0-9+/=\\rn]{48,}-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g],
 ["credential-assignment",/(?:["']?(?:api[_-]?key|client[_-]?secret|password|access[_-]?token|private[_-]?key|authorization)["']?\s*[:=]\s*["'])([A-Za-z0-9_@.+/=-]{20,})(?=["'])/gi]
];
// Fingerprints identify exact reviewed synthetic lines, not a path-wide bypass.
// Values and matched fragments are never printed.
export function scanText(file,text){
 const out=[];
 for(const [category,re] of rules){
  re.lastIndex=0;
  for(const m of text.matchAll(re)){
   if(category==="email-shaped"){const domain=m[0].slice(m[0].lastIndexOf("@")+1).toLowerCase();if(/(?:^|\.)(?:invalid|test|example)$/.test(domain)||/^(?:[^.]+\.)*example\.(?:com|org|net)$/.test(domain))continue;}
   const line=text.slice(0,m.index).split("\n").length,start=text.lastIndexOf("\n",m.index-1)+1,end=text.indexOf("\n",m.index);
   const context=text.slice(start,end<0?text.length:end);
   // Exact static English identity dictionary label, not a credential assignment.
   if(category==="short-literal-secret"&&file==="app/locales/en.ts"&&/^\s*"(?:(?:Password)|(?:password))": "(?:(?:Password)|(?:password))",\s*$/.test(context)&&["Password","password"].includes(m[1]))continue;
   out.push({file,line,category,fingerprint:sha(file+"\0"+category+"\0"+context+"\0"+m[0])});
  }
 }
 return out;
}
export function blockedPath(file,buffer,review){
 if(/(^|\/)(?:\.ai-private|private-d1-archives|private-d1-recovery-keys|backups?|dumps?|exports?|restores?|recovery-archives)(?:\/|$)/i.test(file))return "private-path";
 if(/(^|\/)(?:\.env[^/]*|\.dev\.vars[^/]*|\.npmrc)$/i.test(file)&&file!==".env.example")return "private-environment";
 if(/\.(?:pem|key|agekey|sqlite[^/]*|db(?:[.-][^/]*)?|dump[^/]*|gcm|aesgcm|enc(?:\.[^/]*)?)$/i.test(file))return "private-file";
 if(/\.sql(?:\.[^/]*)?$/i.test(file)&&!review.sql.includes(sha(file))&&review.fixtureSql?.[file]!==sha(buffer))return "unreviewed-sql";
 if(/(^|\/)AI_RULES\.md$/i.test(file)&&(file!=="AI_RULES.md"||!knownOriginals.has(sha(buffer.toString("utf8").replaceAll("\r\n","\n")))))return "private-constitution-source";
 return null;
}
const git=(args,opts={})=>execFileSync("git",args,{maxBuffer:64*1024*1024,...opts});
function worktree(){
 const files=fs.existsSync(".git")?git(["ls-files","-z","--cached","--others","--exclude-standard"],{encoding:"utf8"}).split("\0").filter(Boolean):(()=>{const list=[];function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory()){if(![".git","node_modules","build","dist",".wrangler",".react-router","__pycache__"].includes(e.name))walk(p);}else list.push(p);}}walk(".");return list;})();
 return {files:[...new Set(files)],read:file=>{if(!fs.existsSync(file))return null;if(!fs.lstatSync(file).isFile())throw Error("Non-regular source: "+JSON.stringify(file));return fs.readFileSync(file);}};
}
function tree(revision){
 const entries=git(["ls-tree","-rz",revision],{encoding:"utf8"}).split("\0").filter(Boolean);
 const blobs=new Map;
 for(const e of entries){const m=e.match(/^(\d+) blob ([a-f0-9]+)\t([\s\S]+)$/);if(!m||!["100644","100755"].includes(m[1]))throw Error("Non-regular tracked source");blobs.set(m[3],m[2]);}
 return {files:[...blobs.keys()],read:file=>git(["cat-file","blob",blobs.get(file)])};
}
function scan(source,review){
 const accepted=new Set(review.synthetic);
 const exact=review.exact||[];
 const issues=[];
 for(const file of source.files){
  const b=source.read(file);if(!b)continue;
  const category=blockedPath(file,b,review);
  if(category)issues.push({file,line:0,category});
  if(b.includes(0))continue; // binary media contains no reviewable text
  if(b.length>8*1024*1024){issues.push({file,line:0,category:"oversize-text"});continue;}
  for(const result of scanText(file,b.toString("utf8"))){
   const reviewed=exact.some(r=>r.fingerprint===result.fingerprint&&r.fileSha256===sha(file)&&r.line===result.line&&r.category===result.category&&typeof r.reason==="string"&&r.reason.length>0);
   if(!accepted.has(result.fingerprint)&&!reviewed)issues.push(result);
  }
 }
 return issues;
}
function loadReview(source){
 const review=JSON.parse(source.read("scripts/source-privacy-reviewed.json").toString("utf8"));
 const verified=JSON.parse(source.read("scripts/preflight-reviewed.json").toString("utf8"));
 return {...review,sql:[...new Set([...review.sql,...Object.keys(verified.sql).map(sha)])]};
}
function report(issues){for(const {file,line,category} of issues)console.error(JSON.stringify({file,line,category}));if(issues.length)throw Error("Privacy scan rejected "+issues.length+" source findings");}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv[2]==="--pre-push"){
   const refs=fs.readFileSync(0,"utf8").trim().split("\n").filter(Boolean);let scanned=0;
   for(const line of refs){
    const [,local,,remote]=line.trim().split(/\s+/);
    if(!/^[a-f0-9]{40}$/.test(local||"")||!/^[a-f0-9]{40}$/.test(remote||""))throw Error("Invalid push reference");
    if(/^0+$/.test(local))continue;
    const commits=new Set;
    const range=/^0+$/.test(remote)?[local,"--not","--remotes"]:[local,"^"+remote];
    commits.add(local);for(const c of git(["rev-list",...range],{encoding:"utf8"}).trim().split("\n").filter(Boolean))commits.add(c);
    if(commits.size>1000)throw Error("Review large push in bounded batches");
    const review=loadReview(tree(local));
    for(const commit of commits){report(scan(tree(commit),review));scanned++;}
   }
   console.log("PASS privacy pre-push",scanned,"commit trees");
  }else if(process.argv.length===2){const source=worktree();report(scan(source,loadReview(source)));console.log("PASS source privacy",source.files.length,"entries");}
  else throw Error("Unknown privacy scan mode");
 }catch(error){console.error(error instanceof Error?error.message:"Privacy scan failed");process.exitCode=1;}
}
