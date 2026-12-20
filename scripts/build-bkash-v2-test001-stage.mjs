import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {stripTypeScriptTypes} from "node:module";
// Pure local transpile of exact repository TS modules; no cloud build, deploy or secrets.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
if(!process.argv[2])throw Error("Specify a fresh local output directory");
const out=path.resolve(process.argv[2]);fs.mkdirSync(out,{recursive:true});
const visited=new Set();
function build(f){
 if(visited.has(f))return;visited.add(f);
 const code=stripTypeScriptTypes(fs.readFileSync(f,"utf8"),{mode:"transform"});
 const js=code.replace(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g,(_,p)=>{
  const next=path.resolve(path.dirname(f),p+".ts");if(!fs.existsSync(next))throw Error("Missing module "+next);
  build(next);return 'from "./'+path.basename(next,".ts")+'.js"';
 });
 const name=path.basename(f,".ts")+".js";fs.writeFileSync(path.join(out,name),js);console.log(name,js.length);
}
build(path.join(root,"workers/bkash-v2-test001-stage.ts"));
