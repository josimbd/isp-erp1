import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
const root=process.cwd();
for(const name of ["windows-cache-agent","ubuntu-cache-agent"]){
 console.log("CACHE PROVISION REVIEW",name);
 execFileSync(process.execPath,["--test",resolve(root,name,"enroll.test.mjs"),resolve(root,name,"cache-domain-review.test.mjs")],{cwd:resolve(root,name),stdio:"inherit",timeout:180000});
}
