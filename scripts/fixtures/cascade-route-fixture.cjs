// Execute the real access policy for isolated route tests that already mock
// the authenticated session. A deliberately separate fixture policy store
// keeps module-data SQL assertions independent of access-policy reads.
// The managed registry/permission mutation/denials are independently tested
// against real SQLite in test-cascading-access.mjs.
const assert = require("node:assert/strict");
const path = require("node:path");
const {buildSync} = require("esbuild");
const root = path.resolve(__dirname,"../..");
const compiled = buildSync({stdin:{resolveDir:root,contents:`
 export {cascade,containsScope} from './app/lib/cascade.server';
 export * as accessLevels from './app/lib/access-levels';
 export * as moduleAccess from './app/lib/module-access.server';
 export * as transferAccess from './app/lib/transfer-access.server';
 export * as auth from './app/lib/auth.server';
 `},bundle:true,platform:"node",format:"cjs",write:false}).outputFiles[0].text;
const result = {exports:{}};
new Function("module","exports","require",compiled)(result,result.exports,require);
const real = result.exports;

async function fixtureCascade(_env, actor, scopes = [], capabilities = [], levels = {}) {
  assert.ok(actor && Number.isSafeInteger(actor.staffId) && actor.staffId > 0);
  const choice={on:true,by:1,at:"2026-01-01T00:00:00Z",delegated:false,assignment:JSON.stringify(scopes)};
  const entries=Object.fromEntries(capabilities.map(k=>[k,choice]));
  const staffLevels=Object.fromEntries(Object.entries(levels).map(([k,level])=>[k,{...choice,on:level>0,level}]));
  const policy={["staff:"+actor.staffId]:{...entries,...staffLevels}};
  for(const scope of scopes){
    if(scope.branch_id!==null)policy["branch:"+scope.branch_id]=entries;
    if(scope.pop_id!==null)policy["pop:"+scope.pop_id]=entries;
  }
  const prepare=(sql,args=[])=>({
    bind:(...values)=>prepare(sql,values),
    first:async()=>{
      if(sql==="SELECT id,name,role FROM staff WHERE id=? AND is_active=1"){assert.deepEqual(args,[actor.staffId]);return {id:actor.staffId,name:actor.name,role:actor.role};}
      if(sql==="SELECT value FROM settings WHERE key=?"){assert.deepEqual(args,["access.cascade.v1.owner_standalone"]);return {value:JSON.stringify(policy)};}
      throw Error("Unexpected fixture access-policy query: "+sql);
    },
    all:async()=>{
      assert.deepEqual(args,[actor.staffId]);
      if(sql==="SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id")return {results:scopes};
      if(/^SELECT r\.(id|\*) FROM staff_role_assignments a JOIN roles r /.test(sql))return {results:[]};
      throw Error("Unexpected fixture access-policy query: "+sql);
    }
  });
  return real.cascade({DB:{prepare},PAYMENT_POLICY_MODE:"owner_standalone"},actor);
}
module.exports = {...real,fixtureCascade};
