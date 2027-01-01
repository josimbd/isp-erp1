// Runs the per-ISP database on the real Workers runtime, not a SQLite stand-in.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url),{build}=require("esbuild"),{Miniflare,convertV4MiniflareOptions}=require("miniflare");
const source=`import {IspDatabase} from "./workers/isp-database";
import {ispDatabase} from "./app/lib/isp-db/client";
export {IspDatabase};
export default {async fetch(request,env){
 const open=name=>ispDatabase(env.ISP.get(env.ISP.idFromName(name)));
 const a=open("isp-a"),b=open("isp-b"),out={};
 await a.batch([a.prepare("CREATE TABLE zones(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,flag INTEGER,blob BLOB)"),
  a.prepare("CREATE TABLE boxes(id INTEGER PRIMARY KEY,zone INTEGER NOT NULL REFERENCES zones(id))"),
  a.prepare("CREATE TABLE log(n INTEGER)"),
  a.prepare("CREATE TRIGGER zone_log AFTER INSERT ON zones BEGIN INSERT INTO log VALUES(1); END")]);
 out.insert=(await a.prepare("INSERT INTO zones(name,flag,blob) VALUES(?,?,?)").bind("north",true,new Uint8Array([1,2,255])).run()).meta;
 out.read=await a.prepare("SELECT * FROM zones").all();
 out.first=await a.prepare("SELECT name FROM zones WHERE id=?").bind(1).first("name");
 out.none=await a.prepare("SELECT name FROM zones WHERE id=?").bind(9).first();
 out.ignored=(await a.prepare("INSERT OR IGNORE INTO zones(name) VALUES('north')").run()).meta.changes;
 out.returning=(await a.prepare("INSERT INTO zones(name) VALUES('south') ON CONFLICT(name) DO UPDATE SET flag=1 RETURNING id").first()).id;
 const fails=async work=>{try{await work();return "";}catch(error){return String(error.message);}};
 out.unique=await fails(()=>a.batch([a.prepare("INSERT INTO zones(name) VALUES('east')"),a.prepare("INSERT INTO zones(name) VALUES('north')")]));
 out.rolledBack=await a.prepare("SELECT count(*) n FROM zones").first("n");
 out.foreign=await fails(()=>a.prepare("INSERT INTO boxes(zone) VALUES(99)").run());
 out.undefined=await fails(()=>a.prepare("SELECT ?").bind(undefined).run());
 out.cross=await fails(()=>a.batch([b.prepare("SELECT 1")]));
 out.other=await fails(()=>b.prepare("SELECT * FROM zones").all());
 return Response.json(out);
}};`;
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",write:false,external:["cloudflare:workers"]});
const options={modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"2026-10-23",durableObjects:{ISP:{className:"IspDatabase",useSQLite:true}}};
const mf=new Miniflare(convertV4MiniflareOptions?convertV4MiniflareOptions(options):options);
try{
 const response=await mf.dispatchFetch("https://isp.invalid/"),text=await response.text();
 assert.equal(response.status,200,text);
 const out=JSON.parse(text);
 assert.equal(out.insert.changes,1,"a trigger must not inflate the change count");
 assert.equal(out.insert.last_row_id>=1,true);
 assert.deepEqual(out.read.results[0],{id:1,name:"north",flag:1,blob:[1,2,255]});
 assert.equal(out.read.meta.changes,0);
 assert.equal(out.first,"north");assert.equal(out.none,null);assert.equal(out.ignored,0);assert.equal(out.returning,2);
 assert.match(out.unique,/UNIQUE constraint failed/);assert.equal(out.rolledBack,2,"a failed batch leaves nothing behind");
 assert.match(out.foreign,/FOREIGN KEY/);assert.match(out.undefined,/Unsupported database value/);
 assert.match(out.cross,/another database/);assert.match(out.other,/no such table: zones/,"one ISP never sees another's tables");
}finally{await mf.dispose();}
console.log("PASS ISP database: D1 behaviour, atomic batches and one database per ISP on the Workers runtime");
