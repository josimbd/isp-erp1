import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
const root=process.cwd();
for(const name of ["windows-cache-agent","ubuntu-cache-agent"]){
 console.log("CACHE AGENT",name,"isolated Node fixtures");
 execFileSync(process.execPath,["--test",resolve(root,name,"agent.test.mjs"),resolve(root,name,"disk-inventory.test.mjs")],{cwd:resolve(root,name),stdio:"inherit",timeout:180000});
}
