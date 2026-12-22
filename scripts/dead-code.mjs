import fs from "node:fs"
import path from "node:path"
import {execFileSync} from "node:child_process"
import {pathToFileURL} from "node:url"
import assert from "node:assert/strict"
import {imports} from "./module-boundaries.mjs"

const read=f=>fs.readFileSync(f,"utf8")
const allowFile="scripts/reviewed-entrypoints.json"
const ignored=new Set([allowFile,"scripts/preflight-reviewed.json","scripts/reviewed-module-edges.json"])
function inventory(){
 if(fs.existsSync(".git"))return execFileSync("git",["--no-optional-locks","ls-files","-z","--cached","--others","--exclude-standard"],
   {encoding:"utf8",maxBuffer:32*1024*1024}).split("\0").filter(Boolean)
 const files=[]
 function visit(dir){
   for(const item of fs.readdirSync(dir,{withFileTypes:true})){
     const f=path.join(dir,item.name)
     if(item.isDirectory()){
       if(!["node_modules","build",".wrangler",".react-router",".git","__pycache__","dist"].includes(item.name))visit(f)
     }else if(item.isFile())files.push(f)
   }
 }
 visit(".")
 return files
}
export function unreachable(graph,roots){
 const reached=new Set(roots)
 for(const node of reached)for(const next of graph.get(node)??[])reached.add(next)
 return [...graph.keys()].filter(f=>!reached.has(f)).sort()
}
export function scan({links}){
 const all=inventory()
 const code=all.filter(p=>/^(?:app|src|workers|scripts|tests|apps|packages|tools|collector|containers)\//.test(p)
   && /(?:\.[cm]?[jt]sx?|\.py|\.sh|\.css|\.ps1|\/fixtures\/[^/]+\.(?:sql|json))$/.test(p)&&!/\.d\.[cm]?ts$/.test(p))
 const graph=new Map(code.map(p=>[p,new Set(links.get(p))]))
 const roots=new Set(["app/root.tsx","app/routes.ts","app/entry.client.tsx","app/entry.server.tsx","workers/app.ts"])
 const names=new Map(),byName=new Map()
 for(const file of code){
   const name=path.basename(file)
   names.set(name,names.has(name)?null:file)
   const stem=file.replace(/\.[cm]?[jt]sx?$/,"")
   byName.set(stem,byName.has(stem)?null:file)
 }
 const referenced=new Set()
 for(const file of all){
   if(ignored.has(file)||!/\.(?:[cm]?[jt]sx?|py|sh|ps1|html|css|toml|jsonc?|ya?ml|sql|service|conf|md)$/.test(file))continue
   if(!fs.lstatSync(file).isFile())throw Error("Unexpected link in source tree")
   const body=read(file)
   function add(target){
     if(!target||target===file||!graph.has(target))return
     referenced.add(target)
     if(file.endsWith(".md"))return
     if(!graph.has(file))roots.add(target)
     else graph.get(file).add(target)
   }
   for(const token of body.matchAll(/[\w.$@+/-]+\.(?:[cm]?[jt]sx?|py|sh|css|ps1|sql|json)\b/g)){
     const id=token[0].replace(/^\.\//,"")
     add(id)
     add(path.join(path.dirname(file),token[0]))
     add(names.get(path.basename(id)))
     if(id.startsWith("routes/"))add("app/"+id)
   }
   if(!links.has(file)){
     for(const m of body.matchAll(/["'](\.{1,2}\/[^'"?\n]+)["']/g)){
       const id=path.join(path.dirname(file),m[1])
       add(byName.get(id))
       add(byName.get(id+"/index"))
     }
   }
 }
 // Tests, workflows and standalone utilities can be valid external entrypoints.
 // Review uncertain roots explicitly. An isolated import cycle is never a root.
 const unlinked=unreachable(graph,roots)
 return {files:all.length,scanned:graph.size,unlinked,unreferenced:unlinked.filter(p=>!referenced.has(p)&&
   ![...links.values()].some(s=>s.has(p)))}
}
export function checkOrphans(graph){
 const result=scan(graph)
 const known=JSON.parse(read(allowFile))
 const extra=result.unlinked.filter(p=>!known.includes(p))
 assert.deepEqual(extra,[],"New disconnected files: "+extra.join(", "))
 assert.deepEqual(result.unlinked,known,"Remove obsolete external-entry exceptions from the inventory")
 console.log("PASS orphan guard",result.scanned,"files,",known.length,"review-only entries retained")
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const result=scan(imports())
 console.log(JSON.stringify(result,null,2))
}
