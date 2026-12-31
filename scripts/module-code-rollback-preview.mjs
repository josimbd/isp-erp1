import {createHash,createPublicKey,randomUUID,verify} from "node:crypto";
import {execFileSync} from "node:child_process";
import ts from "typescript";
import {imports} from "./module-boundaries.mjs";
import {approvedModules,evaluate,readChanges} from "./module-scope-proof.mjs";

const moduleName="btrc-traffic";
const leaf="src/modules/btrc-traffic/traffic-format.ts";
const owned=[leaf,"src/modules/btrc-traffic/TrafficGraph.tsx","src/modules/btrc-traffic/report.server.ts"].sort();
const consumers=owned.filter(name=>name!==leaf);
const adapters=["app/lib/btrc-traffic-contract.ts","app/lib/btrc-traffic-module.server.ts","app/routes/btrc-traffic-graph.tsx","app/routes/btrc-export.ts","app/root.tsx","app/routes.ts","workers/app.ts","package-lock.json"].sort();
const reviewedShape="216e4e9e294eea7ad90ee619d690edd0170498333d6a9aa78499f1192bbedee5";
const contract=Object.freeze({version:1,module:moduleName,leaf,owned,consumers,adapters,reviewedShape,
 tests:["scripts/test-btrc-report-suite.mjs","scripts/test-btrc-traffic-module-isolation.mjs"],scope:"format-precision-only"});
const sha=/^[a-f0-9]{40}$/;
const hash=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest=value=>createHash("sha256").update(typeof value==="string"||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest("hex");
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:32*1024*1024});
const fail=reason=>{throw new Error(reason)};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fields=(value,expected)=>value&&typeof value==="object"&&!Array.isArray(value)&&same(Object.keys(value).sort(),[...expected].sort());
const recordFields=["version","purpose","module","contract","generation","previous","commit","tree","leaf","moduleFiles","nonLeaf","schema","abi","dependencies","inventory"];
const requestFields=["version","purpose","module","current","previous","generation","revision","nonce","issuedAt","expiresAt"];
const purpose="jupiterbd-module-code-release-review-v1";
const previewPurpose="jupiterbd-module-code-shadow-preview-v1";
const observations=new WeakMap(),verifiedCatalogs=new WeakMap();
function currentObservation(observation){
 const root=observations.get(observation);
 if(root!==process.cwd()||git("rev-parse","HEAD").trim()!==observation.newer.commit||git("rev-parse","HEAD^{tree}").trim()!==observation.newer.tree||git("status","--porcelain","--untracked-files=normal").trim())fail("stale-observed-checkout");
}

function inventory(commit){
 if(!sha.test(commit))fail("invalid-commit");
 const raw=git("ls-tree","-r","-z","--full-tree",commit).split("\0");
 if(raw.pop()!==""||raw.length===0||raw.length>20000)fail("invalid-inventory");
 const rows=raw.map(line=>{
  const m=/^([0-7]{6}) (blob|commit) ([a-f0-9]{40})\t([^\n\r\t]+)$/.exec(line);
  if(!m||m[4].split("/").some(part=>!part||part==="."||part==="..")||m[4].includes("\\"))fail("unsafe-tree-path");
  return [m[4],m[1],m[2],m[3]];
 }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 if(new Set(rows.map(r=>r[0])).size!==rows.length)fail("duplicate-path");
 return rows;
}

function required(rows,path){
 const entry=rows.find(r=>r[0]===path);
 if(!entry||entry[1]!=="100644"||entry[2]!=="blob")fail("missing-regular-contract-file");
 return entry;
}

function source(rows){
 const entry=required(rows,leaf),bytes=execFileSync("git",["cat-file","blob",entry[3]],{maxBuffer:128*1024});
 if(!bytes.length||bytes.includes(0))fail("invalid-leaf");
 const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
 if(!Buffer.from(text).equals(bytes))fail("invalid-leaf-encoding");
 return text;
}

// Only the existing pure rate formatter's fixed precision may change. The
// remaining source is byte-identical; no imported code is ever executed here.
function precisionShape(text){
 const pattern=/^export const rate=\(value:number\)=>\(Number\(value\|\|0\)\/1e6\)\.toFixed\(([0-6])\);$/m;
 const match=pattern.exec(text);
 if(!match||text.match(/export const rate=/g)?.length!==1)fail("leaf-outside-reviewed-shape");
 const normalized=text.slice(0,match.index)+match[0].replace(/\([0-6]\);$/,"(<precision>);")+text.slice(match.index+match[0].length);
 if(digest(normalized)!==reviewedShape)fail("unapproved-leaf-shape");
 const parsed=ts.createSourceFile(leaf,text,ts.ScriptTarget.Latest,true);
 if(parsed.parseDiagnostics.length||parsed.referencedFiles.length||parsed.typeReferenceDirectives.length)fail("leaf-syntax-or-dependency");
 function walk(n){
  if(ts.isImportDeclaration(n)||ts.isImportEqualsDeclaration(n)||ts.isExportDeclaration(n)&&n.moduleSpecifier||
     ts.isImportTypeNode(n)||ts.isMetaProperty(n)||ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||
     ts.isIdentifier(n.expression)&&["require","eval","Function"].includes(n.expression.text)))fail("leaf-dependency");
  ts.forEachChild(n,walk);
 }
 walk(parsed);
 return {precision:Number(match[1]),normalized};
}

function declaration(text){
 const options={declaration:true,emitDeclarationOnly:true,strict:true,skipLibCheck:true,
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,types:[],lib:["lib.es2022.d.ts"]};
 const virtual="/__jupiterbd_shadow_traffic_format.ts",host=ts.createCompilerHost(options);
 const original=host.getSourceFile.bind(host);
 host.getSourceFile=(file,...rest)=>file===virtual?ts.createSourceFile(file,text,ts.ScriptTarget.ES2022,true):original(file,...rest);
 const program=ts.createProgram([virtual],options,host);
 if(ts.getPreEmitDiagnostics(program).some(d=>d.category===ts.DiagnosticCategory.Error))fail("leaf-typecheck");
 let output="";
 const emitted=program.emit(undefined,(name,content)=>{if(name.endsWith(".d.ts"))output+=content;});
 if(emitted.emitSkipped||!output)fail("missing-declaration-abi");
 return digest(output.replaceAll("\r\n","\n"));
}

function descriptor(commit,tree,rows,text,abi,dependency){
 const moduleRows=rows.filter(r=>r[0].startsWith(`src/modules/${moduleName}/`));
 if(!same(moduleRows.map(r=>r[0]),owned))fail("unreviewed-module-inventory");
 for(const path of [...owned,...adapters])required(rows,path);
 const outside=rows.filter(r=>r[0]!==leaf);
 const schema=rows.filter(r=>/\.(?:sql|sqlite|db)$/i.test(r[0])||/(?:^|\/)(?:migrations?|schema)(?:\/|\.|$)/i.test(r[0])||/^wrangler\./.test(r[0]));
 if(!schema.length)fail("missing-schema-inventory");
 return {commit,tree,leaf:digest(text),moduleFiles:digest(moduleRows),nonLeaf:digest(outside),schema:digest(schema),
  abi,dependencies:digest({staticConsumers:dependency,adapters:adapters.map(p=>required(rows,p)),contract:digest(contract)}),inventory:digest(rows)};
}

export function observeCodeRollback(prior){
 if(process.env.GITHUB_ACTIONS==="true")fail("local-review-only");
 const change=readChanges(prior);
 if(!change||change.rows.length!==1)fail("exact-clean-single-leaf-diff-required");
 const [row]=change.rows;
 if(row.path!==leaf||row.status!=="M"||row.oldMode!=="100644"||row.newMode!=="100644")fail("outside-reviewed-leaf");
 const beforeRows=inventory(change.base),afterRows=inventory(change.head);
 const before=source(beforeRows),after=source(afterRows);
 const oldShape=precisionShape(before),newShape=precisionShape(after);
 if(oldShape.precision===newShape.precision||oldShape.normalized!==newShape.normalized)fail("change-outside-format-precision");
 const abiBefore=declaration(before),abiAfter=declaration(after);
 if(abiBefore!==abiAfter)fail("leaf-abi-changed");
 const graph=imports();
 if(graph.syntax.length||!graph.links.has(leaf)||graph.links.get(leaf).size)fail("unverified-leaf-graph");
 const inbound=[...graph.links].filter(([,refs])=>refs.has(leaf)).map(([name])=>name).sort();
 if(!same(inbound,consumers))fail("unreviewed-leaf-consumer");
 const baseTree=git("rev-parse",change.base+"^{tree}").trim();
 if(!sha.test(baseTree)||git("rev-parse","HEAD").trim()!==change.head||git("status","--porcelain","--untracked-files=normal").trim())fail("checkout-changed");
 const older=descriptor(change.base,baseTree,beforeRows,before,abiBefore,inbound);
 const newer=descriptor(change.head,change.tree,afterRows,after,abiAfter,inbound);
 for(const key of ["nonLeaf","schema","abi","dependencies"])if(older[key]!==newer[key])fail("outside-module-identity-changed");
 // This is an in-memory inventory substitution, not a Git checkout or build.
 const projected=afterRows.map(r=>r[0]===leaf?required(beforeRows,leaf):r);
 if(digest(projected)!==older.inventory)fail("shadow-projection-mismatch");
 const qa=evaluate(change,null,{...graph,commit:change.head,complete:false});
 if(qa.scope!=="full"||Object.keys(approvedModules).length)fail("unexpected-release-policy");
 const observation=Object.freeze({module:moduleName,contract:digest(contract),older:Object.freeze(older),newer:Object.freeze(newer),
  shadowTree:baseTree,shadowInventory:older.inventory,oldPrecision:oldShape.precision,newPrecision:newShape.precision,qaScope:"full"});
 observations.set(observation,process.cwd());
 return observation;
}

export function releaseRecord(observation,which,generation,previous=null){
 if(!observations.has(observation)||!["older","newer"].includes(which)||!Number.isSafeInteger(generation)||generation<1||
    !(previous===null||typeof previous==="string"&&hash.test(previous)))fail("invalid-release-generation");
 return Object.freeze({version:1,purpose,module:moduleName,contract:observation.contract,generation,previous,...observation[which]});
}
export const recordDigest=record=>digest(record);
export function publicKeyId(key){
 const publicKey=key?.type==="public"?key:createPublicKey(key);
 if(publicKey.asymmetricKeyType!=="ed25519")fail("invalid-signing-key");
 return digest(publicKey.export({type:"spki",format:"der"}));
}

function signedPayload(envelope,expected,trust){
 if(!fields(envelope,["payload","signature"])||!fields(envelope.payload,expected)||
    typeof envelope.signature!=="string"||!/^[A-Za-z0-9_-]{86}$/.test(envelope.signature))fail("invalid-signed-envelope");
 if(!trust||typeof trust.keyId!=="string"||!hash.test(trust.keyId)||trust.key?.type!=="public"||publicKeyId(trust.key)!==trust.keyId)fail("untrusted-key");
 const signature=Buffer.from(envelope.signature,"base64url");
 if(signature.length!==64||signature.toString("base64url")!==envelope.signature||
    !verify(null,Buffer.from(JSON.stringify(envelope.payload)),trust.key,signature))fail("invalid-signature");
 return envelope.payload;
}
export function verifyReleaseCatalog(observation,olderEnvelope,newerEnvelope,trust){
 currentObservation(observation);
 const old=signedPayload(olderEnvelope,recordFields,trust),current=signedPayload(newerEnvelope,recordFields,trust);
 if(!same(old,releaseRecord(observation,"older",old.generation,old.previous))||
    !same(current,releaseRecord(observation,"newer",current.generation,current.previous))||
    current.generation!==old.generation+1||current.previous!==recordDigest(old))fail("release-catalog-identity-or-generation");
 const catalog=Object.freeze({older:Object.freeze({...old}),newer:Object.freeze({...current}),currentDigest:recordDigest(current),previousDigest:recordDigest(old)});
 verifiedCatalogs.set(catalog,{observation,keyId:trust.keyId});return catalog;
}

export function previewRequest(catalog,revision,nonce,issuedAt,expiresAt){
 return Object.freeze({version:1,purpose:previewPurpose,module:moduleName,current:catalog.currentDigest,previous:catalog.previousDigest,
  generation:catalog.newer.generation,revision,nonce,issuedAt,expiresAt});
}

// Synthetic process-local journal. A production code switch would require
// existing System Hub PIN/current owner fence and durable D1 CAS + audit, plus
// independently deployed immutable module code. This journal never applies code.
export function createShadowJournal(observation,catalog,trust,revision=randomUUID()){
 if(!observations.has(observation)||verifiedCatalogs.get(catalog)?.observation!==observation||verifiedCatalogs.get(catalog)?.keyId!==trust?.keyId||!uuid.test(revision)||catalog.newer.tree!==observation.newer.tree||catalog.older.tree!==observation.shadowTree)fail("invalid-shadow-state");
 currentObservation(observation);
 const authority=Object.freeze({key:trust.key,keyId:trust.keyId});
 let state=Object.freeze({revision,generation:catalog.newer.generation,current:catalog.currentDigest});
 const audit=[];
 return Object.freeze({
  snapshot:()=>Object.freeze({...state}),
  history:()=>Object.freeze([...audit]),
  preview(envelope,now=Date.now()){
   currentObservation(observation);
   const request=signedPayload(envelope,requestFields,authority);
   if(!uuid.test(request.nonce)||!uuid.test(request.revision)||!Number.isSafeInteger(now)||!Number.isSafeInteger(request.issuedAt)||!Number.isSafeInteger(request.expiresAt)||
      request.issuedAt>now||request.expiresAt<=now||request.expiresAt-request.issuedAt>120000||request.expiresAt<=request.issuedAt||
      !same(request,previewRequest(catalog,state.revision,request.nonce,request.issuedAt,request.expiresAt))||
      state.generation!==request.generation||state.current!==request.current||audit.some(r=>r.nonce===request.nonce))fail("stale-or-replayed-preview");
   const next=randomUUID(),entry={module:moduleName,nonce:request.nonce,generation:state.generation,previousRevision:state.revision,
    revision:next,current:request.current,prior:request.previous,shadowTree:observation.shadowTree,shadowInventory:observation.shadowInventory,
    previousReceipt:audit.at(-1)?.digest??null,at:now,result:"HOLD_SHARED_WORKER"};
   const receipt=Object.freeze({...entry,digest:digest(entry)});
   // Advance only the local preview revision. The active code generation stays.
   state=Object.freeze({...state,revision:next});audit.push(receipt);
   return Object.freeze({qualification:"REVIEW_ONLY",readiness:"HOLD_SHARED_WORKER",module:moduleName,codeRollbackAvailable:false,
    applied:false,qaScope:"full",currentTree:observation.newer.tree,shadowTree:observation.shadowTree,
    unchangedNonLeaf:observation.newer.nonLeaf,abi:observation.newer.abi,receipt});
  }
 });
}
