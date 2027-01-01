import assert from "node:assert/strict";
import {build} from "esbuild";

const out=await build({stdin:{contents:'export * from "./app/lib/default-role-access";export * from "./app/lib/access-levels";',resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",write:false});
const m=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));
const level=(role,path)=>m.allowedLevel(key=>m.defaultRoleLevel(role,key),m.resourceOf(path));

for(const [role,path,expected] of [
  ["billing_staff","/billing/collections",3],["billing_staff","/customers/new",3],["billing_staff","/support",1],
  ["billing_staff","/modules/settings",0],["billing_staff","/staff-permissions",0],["billing_staff","/network",0],
  ["billing_staff","/modules/hrm-my-attendance",3],["billing_staff","/modules/hrm-staff",0],
  ["accounts","/modules/accounting",3],["accounts","/customers",1],
  ["network_engineer","/modules/mikrotik",3],["network_engineer","/billing/list",0],
  ["hr_manager","/modules/hrm-staff",3],["viewer","/billing/list",1],["viewer","/support",0],
  ["staff","/customers",0],["staff","/my-profile",3],["staff","/",3],
  // Custom roles, POP and Branch admins keep the earlier behaviour.
  ["custom_1","/modules/settings",3],["branch_admin","/customers",3],["pop_admin","/customers",3],
]) assert.equal(level(role,path),expected,role+" "+path);
assert.equal(m.defaultRoleLevels("custom_1") && Object.keys(m.defaultRoleLevels("custom_1")).length,0);
console.log("PASS default role access");
