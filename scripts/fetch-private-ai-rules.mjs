// Trusted owner-run utility. No token, body, URL or rule text is logged.
// Never pass the output to third-party models or commit it.
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
const fail=()=>{throw Error("Private constitution fetch failed");};
try{
 const token=process.env.MASTER_RULES_TOKEN||"",u=new URL(process.env.MASTER_RULES_URL||"");
 if(!/^[A-Za-z0-9_-]{43,128}$/.test(token)||u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.pathname!=="/api/ai-constitution")fail();
 const response=await fetch(u,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json","Cache-Control":"no-store"},redirect:"error",signal:AbortSignal.timeout(15000)});
 if(!response.ok||!response.headers.get("Cache-Control")?.includes("no-store")||!response.body)fail();
 let total=0;const parts=[];
 const reader=response.body.getReader();
 try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.byteLength;if(total>512*1024){await reader.cancel();fail();}parts.push(r.value);}}finally{reader.releaseLock();}
 const text=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)),data=JSON.parse(text);
 if(!Number.isSafeInteger(data.revision)||data.revision<1||! /^[a-f0-9]{64}$/.test(data.sourceDigest||"")||!Array.isArray(data.rules)||!data.rules.length||data.rules.length>101||data.rules.some(r=>!r||typeof r.body!=="string"||typeof r.title!=="string"||typeof r.id!=="string"||typeof r.required!=="boolean"))fail();
 // Verify the immutable original and both frozen reference fences before
 // reporting success. An authenticated response alone is not cutover evidence.
 const approved="45ffec2329941614ac024a2461ee22612617b5ce303c8e764581993371adb6dc";
 const baseline=data.rules.filter(r=>r.required);
 if(baseline.length!==1||baseline[0].id!=="approved-baseline"||data.sourceDigest!==approved||hash(baseline[0].body)!==approved)fail();
 const reference=baseline[0].body;
 const fence=String.fromCharCode(96).repeat(3);
 const blocks=Array.from(reference.matchAll(new RegExp("^"+fence+"routeros[ \\t]*\\n([\\s\\S]*?)\\n"+fence+"[ \\t]*$","gm")),m=>m[1]);
 if(blocks.length!==2||hash(JSON.stringify(blocks))!=="d7b8a560a2df530ddc34372a43bee13df8b29a1fa82b5d5b216e27aecd46d27c")fail();
 const start="<!-- BEGIN owner-approved PPPoE installer lifetime freeze -->",end="<!-- END owner-approved PPPoE installer lifetime freeze -->";
 if(reference.split(start).length!==2||reference.split(end).length!==2||reference.indexOf(end)<reference.indexOf(start)||hash(reference.slice(reference.indexOf(start),reference.indexOf(end)+end.length))!=="3b2d37e88953eda36e48aa9755805006f3fb2cd298a499b2e7ce4d488d0a279b")fail();
 const dir=path.resolve(".ai-private");
 await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e?.code!=="EEXIST")throw e;});
 const stat=await fs.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)fail();
 const file=path.join(dir,"active-rules.json");
 // Never follow a symlink, never overwrite an existing private file. The
 // trusted caller must delete the old result before fetching a new revision.
 await fs.writeFile(file,JSON.stringify(data),{mode:0o600,flag:"wx"});
 console.log("PASS private constitution retrieval, revision",data.revision);
}catch{console.error("Private constitution unavailable. Do not invent policy or proceed with sensitive work.");process.exitCode=1;}
