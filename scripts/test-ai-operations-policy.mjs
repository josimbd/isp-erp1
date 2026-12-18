import assert from "node:assert/strict";
import {build} from "esbuild";
const {outputFiles}=await build({entryPoints:["app/lib/ai-operations-policy.ts"],bundle:true,format:"esm",platform:"node",write:false});
const {authorizeAIOperation,normalizeAIOperationIntent,validAIGrant,aiOperations,aiPresets}=await import(
 "data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const scope={tenant:"tenant-1",server:"server-1",account:"account-1"};
const client={id:"ai-1",active:true,expiresAt:1200,credentialRevision:"key-1"};
const grant={...scope,operation:"host.health",mode:"automatic"};
const request={...scope,id:"job-1",operation:"host.health",args:{}};
const context={gatewayEnabled:true,emergencyStopped:false,now:1000,tenant:"tenant-1",client,grants:[grant],target:{...scope,admitted:true}};
assert.equal(authorizeAIOperation(request,context).decision,"automatic");
for(const changed of [
 {...context,gatewayEnabled:false},{...context,emergencyStopped:true},{...context,now:1200},
 {...context,client:{...client,active:false}},{...context,target:null},{...context,target:{...context.target,admitted:false}},
 {...context,target:{...context.target,tenant:"tenant-2"}},{...context,target:{...context.target,server:"server-2"}},
 {...context,target:{...context.target,account:"account-2"}},{...context,grants:[]},
 {...context,grants:[grant,{...grant,mode:"blocked"}]},{...context,grants:[grant,grant]},
])assert.deepEqual(authorizeAIOperation(request,changed),{decision:"blocked"});
for(const value of [
 {...request,tenant:"tenant-2"},{...request,server:"server-2"},{...request,account:"account-2"},
 {...request,operation:"shell.exec",args:{command:"fixture"}},{...request,operation:"permission.grant"},
 {...request,operation:"secret.read"},{...request,permission:"automatic"},{...request,args:{argv:["fixture"]}},
])assert.deepEqual(authorizeAIOperation(value,context),{decision:"blocked"});
const restart={...request,operation:"service.restart",args:{service:"collector-service"}};
const restartGrant={...scope,operation:"service.restart",mode:"approval_required"};
assert.equal(authorizeAIOperation(restart,{...context,grants:[restartGrant]}).decision,"approval_required");
assert.equal(authorizeAIOperation(restart,{...context,grants:[{...restartGrant,mode:"automatic"}]}).decision,"blocked");
for(const service of ["../other-service","https://host.invalid/","*","service;example","long ".repeat(100)])
 assert.equal(normalizeAIOperationIntent({...restart,args:{service}}),null);
const qa={...request,operation:"qa.start",args:{sha:"a".repeat(40),branch:"feat/approved-candidate"}};
assert.deepEqual(Object.keys(normalizeAIOperationIntent(qa).args),["branch","sha"]);
assert.equal(normalizeAIOperationIntent({...qa,args:{...qa.args,sha:"0caeffa"}}),null);
for(const group of Object.values(aiPresets))for(const operation of group)assert.ok(aiOperations[operation]);
assert.equal(validAIGrant({...scope,operation:"deployment.review",mode:"automatic"}),false);
assert.equal(validAIGrant({...scope,account:"*",operation:"host.health",mode:"automatic"}),false);
console.log("PASS typed AI policy: exact tenant/server/account, fail-closed kill switch, expiry and revoke, no shell, no self-admin, explicit human approval for mutations.");
