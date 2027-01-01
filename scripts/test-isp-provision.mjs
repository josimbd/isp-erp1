// Builds an ISP database on the real Workers runtime from a migrated template
// made out of the repository's own SQL. Synthetic records only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync,readdirSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const require=createRequire(import.meta.url),{build}=require("esbuild"),{Miniflare,convertV4MiniflareOptions}=require("miniflare");

// The repository's SQL files are not a complete, ordered history, so statements
// that cannot apply are skipped; what applies is a large part of the real schema.
const db=new DatabaseSync(":memory:");
const files=["schema.sql",...readdirSync("migrations").filter(file=>file.endsWith(".sql")).sort().map(file=>"migrations/"+file)];
const statements=files.flatMap(file=>{const out=[];let buffer="";for(const line of readFileSync(file,"utf8").split("\n")){
 buffer+=line+"\n";const code=buffer.replace(/--[^\n]*/g,"").trim();
 if(code.endsWith(";")&&(!/^CREATE\s+(TEMP\s+)?TRIGGER/i.test(code)||/\bEND\s*;$/i.test(code))){out.push(buffer);buffer="";}}return out;});
db.exec("PRAGMA foreign_keys=OFF");
for(let pass=0;pass<2;pass++)for(const sql of statements)try{db.exec(sql);}catch{}
db.exec("CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY,name TEXT UNIQUE,applied_at TEXT)");
for(const file of files.slice(1))db.prepare("INSERT OR IGNORE INTO d1_migrations(name) VALUES(?)").run(file);
// A failed table leaves triggers and views that point at nothing; a real database has none.
db.exec("CREATE TABLE probe(a INTEGER)");
for(let turn=0;;turn++){
 try{db.exec("ALTER TABLE probe ADD COLUMN b"+turn);db.exec("DROP TABLE probe");break;}
 catch(error){
  const broken=/error in (trigger|view) ([A-Za-z0-9_]+)/.exec(error.message);
  if(!broken)throw error;
  db.exec("DROP "+broken[1].toUpperCase()+" "+broken[2]);
 }
}
const parts=db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite%' ORDER BY rowid").all();
const seed=table=>{try{return db.prepare("SELECT * FROM \""+table+"\"").all();}catch{return [];}};
const data=Object.fromEntries(["roles","permissions","role_permissions","d1_migrations"].map(table=>[table,seed(table)]));
assert.ok(parts.filter(part=>part.type==="table").length>300&&data.permissions.length>0);

const source=`import {IspDatabase} from "./workers/isp-database";
import {ispDatabase} from "./app/lib/isp-db/client";
import {provision} from "./app/lib/isp-db/provision";
import {prepareIsp} from "./app/lib/isp-db/prepare";
export {IspDatabase};
export default {async fetch(request,env){
 const open=name=>ispDatabase(env.ISP.get(env.ISP.idFromName(name)));
 const template=open("template"),own=open("isp"),central=open("central");
 const {parts,data}=await request.json();
 await template.batch([template.prepare("PRAGMA defer_foreign_keys=ON"),
  ...parts.filter(p=>p.type==="table").map(p=>template.prepare(p.sql)),
  ...Object.entries(data).flatMap(([table,rows])=>rows.map(row=>template.prepare("INSERT OR REPLACE INTO "+table+"("+Object.keys(row).join()+") VALUES("+Object.keys(row).map(()=>"?").join()+")").bind(...Object.values(row)))),
  ...parts.filter(p=>p.type!=="table").map(p=>template.prepare(p.sql))]);
 await central.batch([central.prepare("CREATE TABLE saas_tenants(tenant_id TEXT,display_name TEXT)"),central.prepare("CREATE TABLE saas_isp_contacts(tenant_id TEXT,owner_name TEXT,mobile TEXT,email TEXT)"),
  central.prepare("INSERT INTO saas_tenants VALUES('alpha','Alpha Net')"),central.prepare("INSERT INTO saas_isp_contacts VALUES('alpha','Synthetic Owner',?,'owner@example.invalid')").bind(["0170","0000","001"].join(""))]);
 const out={};
 await prepareIsp(template,central,own,"alpha");
 out.again=await provision(template,own);
 const count=async(db,sql)=>await db.prepare(sql).first("n");
 out.parts=await count(own,"SELECT count(*) n FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\\\_cf%' ESCAPE '\\\\' AND name<>'isp_meta'");
 out.permissions=await count(own,"SELECT count(*) n FROM permissions");
 out.staff=(await own.prepare("SELECT name,role,is_active FROM staff").all()).results;
 out.auth=await count(own,"SELECT count(*) n FROM staff_auth");
 // A later release: a new table, a new column, a new permission.
 await own.prepare("INSERT INTO settings(key,value) VALUES('own_choice','kept')").run();
 await template.batch([template.prepare("CREATE TABLE release_extra(id INTEGER PRIMARY KEY,note TEXT)"),template.prepare("ALTER TABLE staff ADD COLUMN release_flag INTEGER NOT NULL DEFAULT 0"),
  template.prepare("INSERT INTO permissions(permission_key,module,action) VALUES('release.view','release','view')"),template.prepare("INSERT INTO d1_migrations(name) VALUES('next')")]);
 out.upgradeCreated=await provision(template,own);
 out.flag=await count(own,"SELECT release_flag n FROM staff");
 out.extra=await count(own,"SELECT count(*) n FROM release_extra");
 out.released=await count(own,"SELECT count(*) n FROM permissions WHERE permission_key='release.view'");
 out.kept=await own.prepare("SELECT value FROM settings WHERE key='own_choice'").first("value");
 return Response.json(out);
}};`;
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",write:false,platform:"neutral",mainFields:["module","main"],external:["cloudflare:*"]});
const options={modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-10-23",compatibilityFlags:["nodejs_compat"],durableObjects:{ISP:{className:"IspDatabase",useSQLite:true}}};
const mf=new Miniflare(convertV4MiniflareOptions?convertV4MiniflareOptions(options):options);
try{
 const response=await mf.dispatchFetch("https://isp.invalid/",{method:"POST",body:JSON.stringify({parts:parts,data})}),text=await response.text();
 assert.equal(response.status,200,text.slice(0,2000));
 const out=JSON.parse(text);
 assert.equal(out.again,false);
 assert.equal(out.parts,parts.length);
 assert.equal(out.permissions,data.permissions.length);
 assert.deepEqual(out.staff,[{name:"Synthetic Owner",role:"super_admin",is_active:1}]);
 assert.equal(out.auth,1);
 assert.equal(out.upgradeCreated,false);
 assert.deepEqual([out.flag,out.extra,out.released,out.kept],[0,0,1,"kept"]);
 console.log("PASS ISP database: "+parts.length+" schema objects built, first admin made once, later releases only add");
}finally{await mf.dispose();}
