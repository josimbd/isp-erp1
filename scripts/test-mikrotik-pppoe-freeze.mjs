// Source-drift guard, not a RouterOS emulator or a claim of administrative immutability.
// Final hashes require the owner's accepted scope; this program never writes a baseline.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,realpathSync} from "node:fs";
import {dirname,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import ts from "typescript";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifestPath="docs/mikrotik-pppoe-installer-freeze.json";
// Pins coverage, not an owner's identity. Update only within an approved scope;
// final source hashes remain in the manifest and include this guard itself.
const expectedDescriptorDigest="99609fecff7611a72fc835de28f055578de6fd3e548726b74055ea3918d85792";
const normalize=value=>value.replace(/\r\n/g,"\n");
const hash=value=>createHash("sha256").update(value,"utf8").digest("hex");
const sha256=/^[a-f0-9]{64}$/;
const modes=new Set(["--validate-pending","--print-hashes","--self-test"]);
const uniqueStrings=value=>Array.isArray(value)&&value.length>0&&value.every(item=>typeof item==="string"&&item.length>0)&&new Set(value).size===value.length;
function descriptorDigest(entries){
  const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?
    Object.fromEntries(Object.keys(value).filter(key=>key!=="sha256").sort().map(key=>[key,canonical(value[key])])):value;
  return hash(JSON.stringify(canonical(entries)));
}
function verifyCoverage(manifest,expected=expectedDescriptorDigest){
  assert.match(expected,sha256);
  assert.equal(descriptorDigest(manifest.protected),expected,"Protected manifest coverage changed. Removing, narrowing or relocating a boundary requires explicit scoped owner unfreeze; do not reset this descriptor pin to clear a failure.");
}
function sourceFile(path){
  assert.ok(typeof path==="string"&&!path.includes("\\")&&!path.startsWith("/")&&!path.split("/").some(part=>part===".."||part==="."||part===""),"Unsafe protected source path");
  const full=realpathSync(resolve(root,path));
  assert.ok(full.startsWith(root+sep),"Protected source must remain inside this repository");
  return normalize(readFileSync(full,"utf8"));
}
function parse(path,text){
  const file=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,path.endsWith(".tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  assert.equal(file.parseDiagnostics.length,0,`Cannot identify frozen boundaries in invalid TypeScript: ${path}`);
  return file;
}
function named(node){
  if(ts.isVariableStatement(node))return node.declarationList.declarations.flatMap(item=>ts.isIdentifier(item.name)?[item.name.text]:[]);
  if(ts.isFunctionDeclaration(node)||ts.isTypeAliasDeclaration(node)||ts.isInterfaceDeclaration(node)||ts.isClassDeclaration(node)||ts.isEnumDeclaration(node))return node.name?[node.name.text]:[];
  return [];
}
function boundary(entry,read){
  const text=normalize(read(entry.path));
  if(entry.kind==="file")return text;
  if(entry.kind==="typescript-declarations"||entry.kind==="typescript-if"){
    const file=parse(entry.path,text),keys=entry.kind==="typescript-declarations"?entry.names:entry.conditions;
    assert.ok(uniqueStrings(keys),`Missing or repeated selectors: ${entry.id}`);
    const matches=new Map(keys.map(key=>[key,[]]));
    function visit(node){
      const selectors=entry.kind==="typescript-declarations"?named(node):ts.isIfStatement(node)?[node.expression.getText(file)]:[];
      for(const key of selectors)if(matches.has(key))matches.get(key).push(text.slice(node.getStart(file),node.getEnd()));
      ts.forEachChild(node,visit);
    }
    visit(file);
    return JSON.stringify(keys.map(key=>{
      assert.equal(matches.get(key).length,1,`Frozen selector must resolve exactly once: ${entry.id} / ${key}`);
      return [key,matches.get(key)[0]];
    }));
  }
  if(entry.kind==="markdown-fences"){
    assert.match(entry.language,/^[a-z][a-z0-9-]*$/);
    assert.ok(Number.isSafeInteger(entry.count)&&entry.count>0);
    const fence=String.fromCharCode(96).repeat(3);
    const blocks=Array.from(text.matchAll(new RegExp("^"+fence+entry.language+"[ \\t]*\\n([\\s\\S]*?)\\n"+fence+"[ \\t]*$","gm")),match=>match[1]);
    assert.equal(blocks.length,entry.count,`Frozen reference count changed: ${entry.id}`);
    return JSON.stringify(blocks);
  }
  if(entry.kind==="text-region"){
    assert.ok(typeof entry.start==="string"&&entry.start.length>0&&typeof entry.end==="string"&&entry.end.length>0);
    assert.equal(text.split(entry.start).length,2,`Frozen region start must be unique: ${entry.id}`);
    assert.equal(text.split(entry.end).length,2,`Frozen region end must be unique: ${entry.id}`);
    const start=text.indexOf(entry.start),end=text.indexOf(entry.end);
    assert.ok(end>start,`Frozen region is reversed: ${entry.id}`);
    return text.slice(start,end+entry.end.length);
  }
  throw Error(`Unsupported freeze boundary kind: ${entry.kind}`);
}
function validateManifest(manifest){
  assert.equal(manifest.schema_version,1);
  assert.ok(["pending","frozen"].includes(manifest.state),"Unknown freeze state");
  assert.equal(manifest.normalization,"utf8-crlf-to-lf");
  assert.match(manifest.reviewed_base_commit,/^[a-f0-9]{40}$/);
  assert.ok(typeof manifest.owner_directive==="string"&&manifest.owner_directive.trim().length>0);
  assert.ok(Array.isArray(manifest.baseline_evidence));
  assert.ok(Array.isArray(manifest.owner_unfreeze_records));
  for(const record of manifest.owner_unfreeze_records){
    for(const field of ["owner_approval","reason","previous_baseline","acceptance_evidence"])
      assert.ok(typeof record[field]==="string"&&record[field].trim().length>0,`Missing unfreeze record ${field}`);
    assert.ok(uniqueStrings(record.affected_boundaries),"Unfreeze approval needs specific affected boundaries");
  }
  assert.ok(Array.isArray(manifest.protected)&&manifest.protected.length>0);
  assert.ok(uniqueStrings(manifest.protected.map(entry=>entry.id)),"Protected IDs must be unique");
  for(const entry of manifest.protected){
    assert.ok(typeof entry.path==="string"&&entry.path!==manifestPath,"The manifest cannot hash itself");
    assert.ok(manifest.state==="pending"?entry.sha256===null:sha256.test(entry.sha256??""),`Invalid baseline hash: ${entry.id}`);
  }
  if(manifest.state==="frozen")assert.ok(uniqueStrings(manifest.baseline_evidence),"Frozen source requires review and acceptance evidence");
}
function verify(manifest,read,coverage=expectedDescriptorDigest){
  validateManifest(manifest);
  assert.equal(manifest.state,"frozen","Freeze baseline is unfinished. Finish the authorized scope and record reviewed hashes before release QA; --validate-pending is development inspection only.");
  verifyCoverage(manifest,coverage);
  for(const entry of manifest.protected)
    assert.equal(hash(boundary(entry,read)),entry.sha256,`Protected source drift: ${entry.id} (${entry.path}). Explicit scoped owner unfreeze and reviewed acceptance are required; do not regenerate hashes to clear this failure.`);
}
function selfTest(){
  const fence=String.fromCharCode(96).repeat(3);
  const files={
    "app/installer.ts":"export const script = 'approved';\n",
    "workers/shared.ts":"export const protocol = 1;\nexport function ack(value: boolean) { return value; }\nexport function futureFailover() { return 'api'; }\n",
    "workers/routes.ts":"export function route(path: string) { if (path === '/agent') return 'accepted'; if (path === '/other') return 'other'; }\n",
    "AI_RULES.md":fence+"routeros\n:put \"frozen\\\\source\"\n"+fence+"\n<!-- start -->\nOwner freeze\n<!-- end -->\n",
  };
  const entries=[
    {id:"installer",path:"app/installer.ts",kind:"file"},
    {id:"protocol",path:"workers/shared.ts",kind:"typescript-declarations",names:["protocol","ack"]},
    {id:"route",path:"workers/routes.ts",kind:"typescript-if",conditions:["path === '/agent'"]},
    {id:"reference",path:"AI_RULES.md",kind:"markdown-fences",language:"routeros",count:1},
    {id:"policy",path:"AI_RULES.md",kind:"text-region",start:"<!-- start -->",end:"<!-- end -->"},
  ];
  const read=path=>{assert.ok(Object.hasOwn(files,path),"Missing fixture source");return files[path];};
  const manifest={schema_version:1,state:"frozen",normalization:"utf8-crlf-to-lf",reviewed_base_commit:"a".repeat(40),owner_directive:"Synthetic owner fixture",baseline_evidence:["Synthetic accepted baseline"],owner_unfreeze_records:[],protected:entries.map(entry=>({...entry,sha256:hash(boundary(entry,read))}))};
  const coverage=descriptorDigest(manifest.protected);
  const verifyFixture=(value,reader)=>verify(value,reader,coverage);
  verifyFixture(manifest,read);
  const changed=(path,replacement)=>name=>name===path?replacement:read(name);
  assert.throws(()=>verifyFixture(manifest,changed("app/installer.ts",files["app/installer.ts"].replace("approved","changed"))),/Protected source drift/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/shared.ts",files["workers/shared.ts"].replace("return value","return !value"))),/Protected source drift/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/shared.ts",files["workers/shared.ts"].replace("protocol = 1","protocol = 2"))),/Protected source drift/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/shared.ts",files["workers/shared.ts"].replace("function ack","function movedAck"))),/exactly once/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/shared.ts",files["workers/shared.ts"]+"\nfunction ack() {}")),/exactly once/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/routes.ts",files["workers/routes.ts"].replace("'accepted'","'bypassed'"))),/Protected source drift/);
  assert.throws(()=>verifyFixture(manifest,changed("workers/routes.ts",files["workers/routes.ts"].replace("'/agent'","'/removed'"))),/exactly once/);
  assert.throws(()=>verifyFixture(manifest,changed("AI_RULES.md",files["AI_RULES.md"].replace("frozen","repaired"))),/Protected source drift/);
  assert.throws(()=>verifyFixture(manifest,changed("AI_RULES.md",files["AI_RULES.md"].replace("Owner freeze","Unfrozen"))),/Protected source drift/);
  assert.throws(()=>verifyFixture({...manifest,protected:manifest.protected.slice(1)},read),/coverage changed/);
  assert.throws(()=>verifyFixture({...manifest,protected:manifest.protected.map(entry=>entry.id==="protocol"?{...entry,names:["ack"]}:entry)},read),/coverage changed/);
  // A new transport or an unrelated shared function/route/policy paragraph is outside the selected contract.
  files["workers/new-failover.ts"]="export const transport = 'vpn';\n";
  verifyFixture(manifest,changed("workers/shared.ts",files["workers/shared.ts"].replace("return 'api'","return 'vpn'")+"\nexport function newTransport() { return true; }\n"));
  verifyFixture(manifest,changed("workers/routes.ts",files["workers/routes.ts"].replace("return 'other'","return 'new transport'")));
  verifyFixture(manifest,changed("AI_RULES.md",files["AI_RULES.md"]+"\nA separate transport policy.\n"));
  verifyFixture(manifest,path=>read(path).replaceAll("\n","\r\n"));
  assert.throws(()=>verifyFixture({...manifest,state:"pending",protected:entries.map(entry=>({...entry,sha256:null}))},read),/unfinished/);
  assert.throws(()=>verifyFixture({...manifest,baseline_evidence:[]},read),/acceptance evidence/);
  assert.throws(()=>verifyFixture({...manifest,protected:manifest.protected.map(entry=>({...entry,sha256:"invalid"}))},read),/Invalid baseline hash/);
  assert.throws(()=>sourceFile("../outside"),/Unsafe protected source path/);
  console.log("PASS freeze guard fixtures: protected drift, reduced coverage and missing/duplicate boundaries fail; unrelated transport changes and CRLF checkout pass.");
}

try{
  assert.ok(process.argv.length<=3&&(!process.argv[2]||modes.has(process.argv[2])),"Use no argument, --validate-pending, --print-hashes, or --self-test");
  selfTest();
  const mode=process.argv[2];
  if(mode!=="--self-test"){
    const manifest=JSON.parse(sourceFile(manifestPath));
    validateManifest(manifest);
    verifyCoverage(manifest);
    if(mode==="--validate-pending"||mode==="--print-hashes"){
      assert.equal(manifest.state,"pending","Development inspection must not bypass an active freeze");
      const entries=manifest.protected.map(entry=>({id:entry.id,source:boundary(entry,sourceFile)}));
      if(mode==="--print-hashes")console.log(JSON.stringify(entries.map(entry=>({id:entry.id,sha256:hash(entry.source)})),null,2));
      else console.log(`PENDING: ${entries.length} source boundaries resolve. No baseline is active; no release acceptance is claimed.`);
    }else{
      verify(manifest,sourceFile);
      console.log(`PASS PPPoE/installer and connection UI freeze: ${manifest.protected.length} accepted source boundaries match; reviewed base ${manifest.reviewed_base_commit}.`);
    }
  }
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
