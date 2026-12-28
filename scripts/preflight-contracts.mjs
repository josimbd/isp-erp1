import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";

const read=p=>fs.readFileSync(p,"utf8");
const json=p=>JSON.parse(read(p));
const hash=p=>createHash("sha256").update(read(p).replaceAll("\r\n","\n")).digest("hex");
const files=(root,pattern)=>fs.readdirSync(root,{recursive:true}).filter(p=>pattern.test(p)).map(p=>root+"/"+p).sort();
const required=(obj,key)=>assert.ok(typeof obj?.[key]==="string"&&obj[key].trim(),"Missing "+key);
const parse=p=>{
 const {config,error}=ts.parseConfigFileTextToJson(p,read(p));
 assert.ok(!error,"Invalid JSONC "+p);
 return config;
};
export function configCheck(config,expected){
 assert.equal(config.main,"./workers/app.ts");
 assert.match(config.compatibility_date,/^\d{4}-\d\d-\d\d$/);
 assert.ok(config.compatibility_flags.includes("nodejs_compat"));
 const ids=new Map();
 for(const [name,c] of [["Worker",config],["preview",config.previews]]){
  const used=new Set();
  for(const [type,key,names] of [
   ["d1_databases","database_id",["DB"]],["kv_namespaces","id",["CACHE"]],
   ["r2_buckets","bucket_name",["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS","MOBILE_APP_DOWNLOADS"]]
  ]){
   for(const row of c[type]){
    required(row,"binding");required(row,key);
    if(type==="d1_databases")required(row,"database_name");
    assert.ok(!used.has(row.binding),"Duplicate binding "+row.binding);
    used.add(row.binding);
    const id=type+":"+row[key];
    assert.ok(!ids.has(id)||ids.get(id)===name,"Preview shares a production resource");
    ids.set(id,name);
   }
   for(const n of names)assert.ok(c[type].some(x=>x.binding===n),name+" missing "+n);
  }
  for(const k of expected[name])required(c.vars,k);
  for(const k of Object.keys(c.vars)){
   assert.ok(k!=="MASTER_INSTALLATION"&&!used.has(k)&&!/(SECRET|PASSWORD|PRIVATE_KEY|API_KEY|VAULT_ROOT_KEY|ACCESS_TOKEN|AUTH_TOKEN)$/i.test(k),"Unsafe variable "+k);
   required(c.vars,k);
   if(/_(URL|ORIGIN)$/.test(k)){
    let url;try{url=new URL(c.vars[k]);}catch{throw Error("Invalid URL for "+k)}
    assert.ok(url.protocol==="https:"&&!url.username&&!url.password&&!url.hash,"Invalid HTTPS origin "+k);
   }
  }
  assert.ok(["owner_standalone","central_managed"].includes(c.vars.PAYMENT_POLICY_MODE));
  if(c.vars.PAYMENT_POLICY_MODE==="central_managed"){
   required(c.vars,"PAYMENT_POLICY_TENANT_ID");assert.ok(used.has("PAYMENT_POLICY_DB"));
  }
  if("SMS_VAULT_LIVE_ENABLED" in c.vars)assert.ok(["0","1"].includes(c.vars.SMS_VAULT_LIVE_ENABLED),"Invalid SMS deployment policy");
  if(name==="preview")assert.ok(c.vars.SMS_VAULT_LIVE_ENABLED!=="1"&&c.vars.BKASH_V2_ENVIRONMENT!=="live","Unsafe preview");
 }
 assert.ok(["true","false"].includes(config.vars.BKASH_V2_ENABLED));
 assert.ok(["sandbox","live"].includes(config.vars.BKASH_V2_ENVIRONMENT));
 assert.equal(config.vars.STAFF_SESSION_D1_MODE,"authoritative");
}
function owner(p){
 const b=path.basename(p).replace(/^api\./,"");
 if(/^sms(?:[.-]|$)/.test(b))return "sms";
 if(/^(mikrotik|routeros|pppoe|router-agent|network|snmp|olt)(?:[.-]|$)/.test(b))return "network";
 if(/^(monthly-billing|billing|invoice[s]?|payment[s]?|bkash|nagad|ledger)(?:[.-]|$)/.test(b))return "finance";
 if(/^(auth|login|client-auth|staff-auth|session|mobile.unified-login)(?:[.-]|$)/.test(b))return "auth";
 return "shared";
}
export function boundaries(){
 const options=ts.convertCompilerOptionsFromJson(parse("tsconfig.json").compilerOptions,process.cwd()).options;
 const cache=ts.createModuleResolutionCache(process.cwd(),x=>x,options);
 const edges=new Set(),calls=[];
 for(const p of ["app","workers"].flatMap(r=>files(r,/\.[cm]?[jt]sx?$/))){
  const source=ts.createSourceFile(p,read(p),ts.ScriptTarget.Latest,true);
  const a=owner(p);
  function visit(n){
   const call=ts.isCallExpression(n);
   const dep=ts.isImportDeclaration(n)||ts.isExportDeclaration(n)?n.moduleSpecifier:
     call&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(source)==="require")?n.arguments[0]:undefined;
   if(dep&&ts.isStringLiteralLike(dep)){
    const id=dep.text;
    const hit=ts.resolveModuleName(id,path.resolve(p),options,ts.sys,cache).resolvedModule;
    if(hit&&!hit.isExternalLibraryImport){
     const target=path.relative(process.cwd(),hit.resolvedFileName);
     const b=owner(target);
     if(a!==b&&(a==="sms"||b==="sms"||a!=="shared"&&b!=="shared"))edges.add(p+" -> "+target);
    }else if(a==="sms")edges.add(p+" -> "+id);
   }else if(dep&&a==="sms")throw Error("Computed dependency in "+p);
   if(call&&ts.isIdentifier(n.expression)&&["sendSms","notifySuspension","notifyPaymentConfirm","runAutoSuspend","sendSmsViaVault"].includes(n.expression.text)){
    const fn=n.expression.text;
    if(fn==="sendSms")assert.equal(n.arguments.length,5,"Missing SMS policy argument in "+p);
    calls.push(p+" "+fn+" "+n.arguments.length);
   }
   ts.forEachChild(n,visit);
  }
  visit(source);
 }
 return {edges:[...edges].sort(),calls:calls.sort()};
}
export function schemaCheck(){
 const sql=new DatabaseSync(":memory:",{allowExtension:false});
 try{
  sql.exec("PRAGMA foreign_keys=ON");
  for(const file of ["schema.sql","migrations/0001_staff_auth.sql"]){
   const source=read(file);
   assert.ok(!/\b(?:ATTACH|DETACH|VACUUM|load_extension)\b/i.test(source),"Unsafe schema operation");
   sql.exec(source);
  }
  for(const [t,cols] of Object.entries({
   settings:"key value updated_at",staff:"id is_active role",staff_auth:"staff_id password_hash password_salt iterations",
   customers:"id name phone",system_logs:"id level category message entity_id entity_type staff_id created_at",
   invoices:"id invoice_number customer_id amount billing_period billing_run_id status",
   payments:"invoice_id customer_id amount transaction_id",invoice_notification_queue:"id invoice_id channel status attempts next_attempt_at updated_at"
  })){
   const actual=sql.prepare("PRAGMA table_info("+t+")").all().map(r=>r.name);
   for(const c of cols.split(" "))assert.ok(actual.includes(c),"Missing "+t+"."+c);
  }
  assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(),[]);
  assert.equal(sql.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
 }finally{sql.close()}
}
export function snapshot(){
 const cfg=parse("wrangler.jsonc");
 const list=["schema.sql","apps/control-plane/schema.sql",...files("apps/control-plane/migrations",/\.sql$/i),...files("migrations",/\.sql$/i),...files("scripts/storage-outbox",/\.sql$/i)];
 return {vars:{Worker:Object.keys(cfg.vars).sort(),preview:Object.keys(cfg.previews.vars).sort()},
  sql:Object.fromEntries(list.map(f=>[f,hash(f)])),...boundaries(),tests:hash("scripts/preflight-tests.json")};
}
export function check(){
 const expected=json("scripts/preflight-reviewed.json");
 const cfg=parse("wrangler.jsonc");
 configCheck(cfg,expected.vars);
 schemaCheck();
 const actual=snapshot();
 for(const kind of ["edges","calls","sql","tests","vars"])assert.deepEqual(actual[kind],expected[kind],"Review required for "+kind+" drift");
 const routes=read("app/routes.ts");
 assert.equal((routes.match(/route\(\s*["']api\/sms-send["']/g)||[]).length,1);
 assert.match(routes,/route\(\s*"api\/sms-send",\s*"routes\/api\.sms-send\.tsx"/);
 const nested=read("scripts/test-mobile-unified-login.py");
 assert.match(nested,/subprocess\.run\(\["node",\s*"--experimental-vm-modules",\s*"scripts\/test-mobile-unified-login-runtime\.mjs"\],\s*check=True\)/);
 console.log("PASS",actual.edges.length,"import boundaries,",Object.keys(actual.sql).length,"SQL fingerprints, binding shapes and in-memory schema");
}
