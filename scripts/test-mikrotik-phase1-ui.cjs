// Actual Phase 1 UI lifecycle/event tests. Synthetic HTTP only; no live key/device.
const assert=require("node:assert/strict");
const {harness,response,deferred,plain,routers,workspaceProps,snapshot,keys,clients}=require("./fixtures/phase1-api-ui.cjs");
const token="joshook_"+"a".repeat(64),issued=()=>({success:true,token,endpoint:"/api/integrations/mikrotik/webhook"});
const list=()=>response({success:true,keys:structuredClone(keys)});
const queued=replies=>()=>{assert(replies.length,"Unexpected UI request");return replies.shift();};
function fillKey(h){h.named("system_api_key_name").props.onChange({target:{value:"Scoped integration"}});h.render();
 h.all(n=>n.props.name==="system_api_router_ids")[0].props.onChange({target:{checked:true}});h.render();}
const submit=h=>h.named("system-api-create-form").props.onSubmit({preventDefault(){}});

(async()=>{
 const wait=deferred(),payload=issued(),a=harness("keys",{routers},queued([list(),wait.promise,list()]));await a.settle();fillKey(a);
 const callback=a.named("system-api-create-form").props.onSubmit;callback({preventDefault(){}});callback({preventDefault(){}});await a.settle();
 assert.equal(a.requests.length,2,"Two immediate submits create one request before React rerenders");
 const form=a.requests[1].options.body;assert.equal(form.get("action"),"create");assert.equal(form.get("router_ids"),"[1]");assert.equal(form.get("actions"),'["sync_customer"]');
 assert(!form.has("tenant_id"));assert.equal(a.requests[1].options.credentials,"same-origin");
 wait.resolve(response(payload));await a.settle();assert.equal(payload.token,undefined,"Erase copied token from parsed HTTP object");
 assert.equal(a.named("system_api_issued_key").props.type,"password");assert.equal(a.named("system_api_issued_key").props.value,token);
 assert(!a.slots.filter(slot=>Object.hasOwn(slot,"state")).some(slot=>JSON.stringify(slot.state).includes(token)),"Issued secret is not kept in React state");
 a.named("system-api-copy").props.onClick();await a.settle();assert.deepEqual(a.copied,[token]);
 a.unmount();assert(!JSON.stringify(a.slots).includes(token),"Unmount erases the volatile key reference");assert.equal(a.writes(),0);

 for(const status of [401,403]){
  const reload=deferred(),created=issued(),b=harness("keys",{routers},queued([list(),response(created),reload.promise]));await b.settle();fillKey(b);submit(b);await b.settle();
  assert(b.named("system_api_issued_key"));let bodyRead=false;
  reload.resolve({ok:false,status,json:()=>{bodyRead=true;return new Promise(()=>{});}});await b.settle();
  assert.equal(bodyRead,false,"Permission loss clears key without waiting for a response body");assert(!b.named("system_api_issued_key"));assert(!b.html().includes(token));
  assert.match(b.html(),/permission is unavailable/);assert(!b.named("system-api-revoke-5"));
  const count=b.requests.length;submit(b);await b.settle();assert.equal(b.requests.length,count,"A denied key panel cannot issue a stale create request");b.unmount();
 }
 const late=deferred(),body=issued(),c=harness("keys",{routers},queued([list(),{ok:true,status:200,json:()=>late.promise}]));
 await c.settle();fillKey(c);submit(c);await c.settle();c.unmount();late.resolve(body);await c.settle();
 assert.equal(c.writes(),0);assert.equal(c.copied.length,0);assert.equal(body.token,undefined);assert(!JSON.stringify(c.slots).includes(token));
 const bad=issued();bad.success=false;bad.error="Remote accidentally echoed "+token;
 const d=harness("keys",{routers},queued([list(),response(bad)]));await d.settle();fillKey(d);submit(d);await d.settle();
 assert(!d.html().includes(token));assert.equal(bad.token,undefined);assert.match(d.html(),/request failed/);d.unmount();
 const injected={...structuredClone(keys[0]),token,key_hash:"unexpected-secret-hash"};
 const e=harness("keys",{routers},queued([response({success:true,keys:[injected]})]));await e.settle();
 assert(!JSON.stringify(e.slots).includes(token));assert(!JSON.stringify(e.slots).includes("unexpected-secret-hash"));e.unmount();
 const revokeWait=deferred(),revokeReply={success:true,token},revokedKeys=structuredClone(keys);revokedKeys[0].is_active=0;
 const revoked=harness("keys",{routers},queued([list(),revokeWait.promise,response({success:true,keys:revokedKeys})]));await revoked.settle();
 const revoke=revoked.named("system-api-revoke-5").props.onClick;revoke();revoke();await revoked.settle();
 assert.equal(revoked.requests.length,2);assert.equal(revoked.requests[1].options.body.get("action"),"revoke");assert.equal(revoked.requests[1].options.body.get("id"),"5");
 revokeWait.resolve(response(revokeReply));await revoked.settle();assert.equal(revokeReply.token,undefined);assert(!revoked.named("system-api-revoke-5"));assert.match(revoked.html(),/Revoked/);revoked.unmount();
 const copyWait=deferred(),copy=harness("keys",{routers},queued([list(),response(issued()),list()]),{clipboard:()=>copyWait.promise});
 await copy.settle();fillKey(copy);submit(copy);await copy.settle();const copyHandler=copy.named("system-api-copy").props.onClick;copyHandler();copyHandler();await copy.settle();
 assert.equal(copy.copied.length,1,"Concurrent clipboard actions share the same immediate guard");copy.unmount();copyWait.resolve();await copy.settle();assert.equal(copy.writes(),0);assert(!JSON.stringify(copy.slots).includes(token));

 const saved=[],policyWait=deferred(),p=harness("policy",{snapshot:snapshot(),save:async value=>{saved.push(plain(value));await policyWait.promise;}},()=>assert.fail("Policy editor must not fetch itself"));
 assert.equal(p.named("ip_binding_enabled").props.checked,false);assert.equal(p.named("ip_binding_cidrs").props.disabled,true);
 p.named("ip_binding_enabled").props.onChange({target:{checked:true}});p.render();
 await p.named("mikrotik-policy-form").props.onSubmit({preventDefault(){}});await p.settle();assert.equal(saved.length,0);assert.match(p.html(),/Enabled IP binding needs at least one address/);
 p.named("ip_binding_cidrs").props.onChange({target:{value:"192.0.2.0/24\n2001:db8::/64"}});p.render();
 const onSave=p.named("mikrotik-policy-form").props.onSubmit;void onSave({preventDefault(){}});void onSave({preventDefault(){}});await p.settle();
 assert.equal(saved.length,1);assert.deepEqual(saved[0].ipBinding,{enabled:true,cidrs:["192.0.2.0/24","2001:db8::/64"]});
 p.unmount();policyWait.resolve();await p.settle();assert.equal(p.writes(),0,"Closed policy form receives no late state writes");
 const opened=[],off=harness("policy",{snapshot:snapshot(),save:async value=>{opened.push(plain(value));}},()=>assert.fail("Policy editor must not fetch itself"));
 off.named("ip_binding_enabled").props.onChange({target:{checked:true}});off.render();
 off.named("ip_binding_cidrs").props.onChange({target:{value:"invalid CIDR draft"}});off.render();
 off.named("ip_binding_enabled").props.onChange({target:{checked:false}});off.render();
 assert.equal(off.named("ip_binding_cidrs").props.disabled,true);
 await off.named("mikrotik-policy-form").props.onSubmit({preventDefault(){}});await off.settle();
 assert.deepEqual(opened[0].ipBinding,{enabled:false,cidrs:[]},"Turning binding off always saves an open policy, regardless of a disabled invalid draft");off.unmount();

 for(const settings of [{direct:true,agent:true},{direct:false,agent:true}]){
  const snap=snapshot(settings),pending=deferred();
  const w=harness("workspace",workspaceProps,request=>request.options.method==="POST"?pending.promise:response(structuredClone(snap)));
  await clients(w);const kick=w.named("mikrotik-kick-11");assert.equal(kick.props.disabled,false);
  const handler=kick.props.onClick;handler();handler();await w.settle();
  const posts=w.requests.filter(r=>r.options.method==="POST");assert.equal(posts.length,1);
  const sent=JSON.parse(posts[0].options.body);assert.equal(sent.router_id,1);assert.equal(sent.customer_id,11);assert.equal(sent.expected_version,2);assert.equal(sent.op,"pppoe-kick");
  if(settings.direct){assert.equal(sent.api_session_proof,"mas1.fixture.signature");assert(!("session_id" in sent)&&!("session_incarnation" in sent));}
  else{assert.equal(sent.session_id,"fixture-agent-session");assert.equal(sent.session_incarnation,"fixture-agent-incarnation");assert(!("api_session_proof" in sent));}
  assert(!w.html().includes("mas1.fixture.signature"),"A session proof is sent only in the API request, never rendered");
  w.unmount();pending.resolve(response({message:"Fixture request accepted"}));await w.settle();assert.equal(w.writes(),0);
 }
 const unavailable=harness("workspace",workspaceProps,()=>response(snapshot({direct:true,proof:false})));
 await clients(unavailable);assert.equal(unavailable.named("mikrotik-kick-11").props.disabled,true);unavailable.unmount();
 const directReason="API-SSL: Router API permission denied: /ppp/active/print (category 0).";
 for(const mode of ["api","api-without-agent-state","agent","agent-ready"]){
  const snap=snapshot({direct:false,agent:mode==="agent-ready"});snap.directOperations.reason=directReason;
  snap.policy.routes.forEach(route=>{route.enabled=route.key===(mode.startsWith("api")?"api_ssl":"outbound_agent");});
  if(mode==="api-without-agent-state")delete snap.agentOperations;
  const diagnostic=harness("workspace",workspaceProps,()=>response(structuredClone(snap)));await clients(diagnostic);
  const status=diagnostic.all(node=>node.props["data-menu-key"]==="mikrotik-operation-status")[0];
  if(mode==="agent-ready")assert(!status,"An available Agent is not reported as a failed direct route");
  else{assert(status);assert.equal(status.props.children,mode==="agent"?"Fixture Agent standby":directReason);}
  diagnostic.unmount();
 }
 const kickReason="API-SSL: Router API permission denied: /ppp/active/remove (category 0). API outcome unknown. No fallback or replay was attempted; refresh the session.";
 const deniedKick=harness("workspace",workspaceProps,request=>request.options.method==="POST"?response({error:kickReason},409):response(snapshot()));
 await clients(deniedKick);deniedKick.named("mikrotik-kick-11").props.onClick();await deniedKick.settle();
 assert(deniedKick.html().includes(kickReason),"The existing action status displays the sanitized Kick reason from a rejected response");
 assert.equal(deniedKick.requests.filter(request=>request.options.method==="POST").length,1);deniedKick.unmount();
 const forbidden=harness("workspace",workspaceProps,()=>response(snapshot({update:false})));
 await clients(forbidden);assert(!forbidden.named("mikrotik-kick-11"));assert(!forbidden.named("mikrotik-export-selected"));forbidden.unmount();
 const bulk=snapshot({rows:26}),bulkWait=deferred(),w=harness("workspace",workspaceProps,request=>request.options.method==="POST"?bulkWait.promise:response(structuredClone(bulk)));
 await clients(w);
 for(let i=0;i<26;i++){w.all(n=>n.type==="input"&&n.props["aria-label"]?.startsWith("Select "))[i].props.onChange({target:{checked:true}});w.render();}
 assert.equal(w.named("mikrotik-export-selected").props.disabled,true,"Direct API export limit is visible before submitting");
 w.all(n=>n.type==="input"&&n.props["aria-label"]?.startsWith("Select "))[25].props.onChange({target:{checked:false}});w.render();
 w.named("mikrotik-export-selected").props.onClick();await w.settle();const exportRequest=JSON.parse(w.requests.find(r=>r.options.method==="POST").options.body);
 assert.equal(exportRequest.op,"export");assert.equal(exportRequest.api_sync,true);assert.equal(exportRequest.ids.length,25);assert(exportRequest.request_id);
 w.unmount();bulkWait.resolve(response({message:"Fixture sync accepted"}));await w.settle();assert.equal(w.writes(),0);
 for(const ready of [0,1]){
  const snap=snapshot();snap.rows=[{name:"Demo hotspot",kind:"hotspot",profile:"observed",disabled:0}];
  const w=harness("workspace",workspaceProps,request=>{
   if(request.options.method!=="POST")return response(structuredClone(snap));
   const d=JSON.parse(request.options.body);
   if(d.op==="import-preview")return response({message:ready?"1 eligible":"Mapping missing",review_id:"review-fixture",outcome:{ready,review:1-ready,total:1,rows:[{row:1,decision:ready?"create":"review",issues:ready?[]:["Select package"]}]}});
   assert.equal(d.op,"import");assert.equal(d.review_id,"review-fixture");assert.equal(d.kind,"hotspot");return response({message:"Imported fixture"});
  });
  await w.settle();w.button("Unmapped Clients").props.onClick();await w.settle();
  w.button("Add to ERP").props.onClick();await w.settle();
  const sent=w.requests.filter(r=>r.options.method==="POST").map(r=>JSON.parse(r.options.body));
  assert.equal(sent[0].op,"import-preview");assert.equal(sent.length,ready?2:1);
  if(ready)assert.equal(sent[1].job_id,sent[0].job_id);
  else assert.match(w.html(),/Mapping missing/);
  w.unmount();
 }
 console.log("PASS actual discovery UI preview-before-confirm, conflict denial, review ID and same job binding; synthetic HTTP only");
 console.log("PASS Phase1 UI runtime: scoped key create/copy/revoke visibility, immediate401/403 erasure, late-unmount/double-submit/redaction guards, opt-in IP policy, exact API-vs-Agent Kick wiring and bounded selected API export");
})().catch(error=>{console.error(error);process.exitCode=1;});
