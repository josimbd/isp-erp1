const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const fixture=require("./fixtures/phase2-network-ui.cjs"),{load,h,render,card,readings,modes}=fixture;
const display=load("app/lib/router-workspace-display.ts"),{RouterCardReadings}=load("app/components/RouterCardReadings.tsx"),{RouterTelemetryPanel,RouterPingSummary}=load("app/components/RouterLiveReadings.tsx");
const {RouterActionFeedback}=load("app/components/RouterActionFeedback.tsx"),{DeviceWorkspace}=load("app/routes/network-devices.tsx");
const copy=value=>JSON.parse(JSON.stringify(value));
assert.equal(display.observationAge("2026-12-01T15:24:50Z",Date.parse("2026-12-04T06:00:00Z")),"02.14.35.10");
assert.equal(display.observationAge(null,Date.now()),"—");assert.equal(display.rateLabel(0),"0 bps");assert.equal(display.rateLabel(null),"—");
assert.equal(display.validRouterLiveData(readings),true);assert.equal(display.validRouterLiveData({traffic:{rx_bps:NaN,tx_bps:0}}),false);
assert.equal(display.validRouterLiveData({traffic:{rx_bps:1,tx_bps:0,observed_at:25}}),false);
assert.equal(display.validRouterLiveData({pings:[{target_key:"fixture",target_label:null,latency_ms:null,packet_loss:101,status:"unknown"}]}),false);
const repeated={...readings,history:[readings.history[2],readings.history[0],readings.history[2]]};
assert.equal(display.trafficSeries(repeated).length,2,"Repeated observation timestamps cannot create fake extra graph points");
assert.equal(display.trafficSeries({traffic:{rx_bps:3,tx_bps:0}}).length,0,"A missing source timestamp cannot become a graph sample");
const zero=render(h(RouterTelemetryPanel,{data:{traffic:{rx_bps:0,tx_bps:0,observed_at:readings.traffic.observed_at},history:[],pings:[]}}));
assert.equal((zero.match(/0 bps/g)||[]).length,2,"Real zero is displayed, distinct from missing data");
const telemetry=render(h(RouterTelemetryPanel,{data:readings}));assert.match(telemetry,/Measured receive and transmit traffic from 12 observations/);assert.match(telemetry,/248\.64 Mbps/);assert.match(telemetry,/Fixture Upstream/);
const missed=render(h(RouterTelemetryPanel,{graph:false,data:{pings:[{target_key:"fixture",target_label:"Fixture target",latency_ms:null,packet_loss:null,status:"unknown",observed_at:null}]}}));
assert.match(missed,/Not measured/);assert.match(missed,/API connection latency is not ping/);
const lost=render(h(RouterTelemetryPanel,{graph:false,data:{pings:[{target_key:"fixture",target_label:"Fixture target",latency_ms:null,packet_loss:100,status:"offline",observed_at:"2026-12-01T15:24:50Z"}]}}));
assert.match(lost,/No reply/);assert.match(lost,/100% loss/);assert.match(lost,/2026-12-01 15:24:50 UTC/);assert.match(lost,/Router-reported ICMP sample/);
const longTarget="speedtest.cache.fixture.example.invalid";
const longPing=render(h(RouterTelemetryPanel,{graph:false,data:{pings:[{...readings.pings[0],target_label:longTarget}]}}));
assert(longPing.includes("<span>"+longTarget+"</span>"),"The full configured Ping target remains visible text");
assert(longPing.includes('title="'+longTarget+' · '),"The full target also remains available in the tooltip");
const pingStyle=fs.readFileSync("app/components/mikrotik-workspace.css","utf8").match(/\.router-ping-readings li>span\{([^}]+)\}/)?.[1];
assert(pingStyle);assert.match(pingStyle,/overflow-wrap:anywhere/);assert.match(pingStyle,/white-space:normal/);assert.doesNotMatch(pingStyle,/text-overflow:ellipsis|overflow:hidden|max-width:8rem/);
assert.doesNotMatch(render(h(RouterTelemetryPanel,{data:readings,ping:false,graph:false})),/Traffic|Ping|Mbps|svg|select/);
assert.equal(render(h(RouterTelemetryPanel,{data:{}})),"","An authoritative OFF response hides the whole reading section, including its heading");
const summary=render(h(RouterPingSummary,{routers:[{id:7,name:"One",readings},{id:9,name:"Two",readings:{pings:readings.pings.map(p=>({...p,latency_ms:p.latency_ms===null?null:p.latency_ms+2}))}}]}));
assert.match(summary,/8\.4–10\.4 ms/);assert.doesNotMatch(summary,/Infinity|NaN|8\.8\.8\.8|Summit|Exabyte|GGC|FNA/);
assert.equal(render(h(RouterPingSummary,{routers:[]})),"","No hardcoded ping targets appear before configured data is returned");
const header=current=>h("header",null,h("h3",null,"Scoped router"),h("strong",{className:"device-pill"},current.online?"Online":"Offline"));
const cardMarkup=render(h(RouterCardReadings,{data:card,modes,layout:"wide",renderHeader:header,telemetry:h(RouterTelemetryPanel,{data:readings})}));
assert.match(cardMarkup,/router-wide-identity/);assert.match(cardMarkup,/router-wide-metrics/);assert.match(cardMarkup,/router-wide-telemetry/);assert.equal((cardMarkup.match(/<header>/g)||[]).length,1);assert.equal((cardMarkup.match(/>Last Poll</g)||[]).length,1);
const hidden=render(h(RouterCardReadings,{data:{...card,metrics:{RouterOS:"7"},states:{api:"Standby"},counts:null},modes,layout:"wide"}));
assert.doesNotMatch(hidden,/Total PPPoE|Last Poll|Public IP|Tunnel IP|Router Agent|API-SSL/,"OFF counts, metrics and freshly removed modes are completely absent");
const verified=display.actionFeedback("test",{message:"API-SSL verified; Plain API timed out",verifications:[{mode:"api_ssl",status:"verified",latency_ms:18},{mode:"api",status:"failed"}]});
assert.equal(verified.title,"Connected via API-SSL • 18 ms");assert.equal(verified.tone,"success");
const failed=display.actionFeedback("test",{message:"API-SSL timed out.",verifications:[{mode:"api_ssl",status:"failed"}]});assert.equal(failed.tone,"error");
assert.match(render(h(RouterActionFeedback,{feedback:failed})),/role="alert"/);assert.match(render(h(RouterActionFeedback,{feedback:failed})),/API-SSL timed out/);
assert.equal(display.actionFeedback("test",{message:"Agent standby"}).tone,"info","A non-verified 200 response cannot claim connection success");
assert.equal(display.actionFeedback("discover",{message:"Inventory refreshed.",count:1800,pppoe_count:1583}).title,"Synced 1,583 PPPoE users");
assert.equal(display.actionFeedback("discover",{message:"1,800 inventory records refreshed."}).title,"1,800 inventory records refreshed.","A mixed inventory count cannot be mislabeled as PPPoE users");
const device={id:7,family:"mikrotik",name:"Fixture Router",vendor:"MikroTik",vendorKey:"mikrotik",role:"Main ISP",branch_id:null,pop_id:null,location:"",modes:modes.map(m=>({...m,enabled:true})),interval:30,retries:1,direction:"both",revision:1,seen:card.seen,online:true,canEdit:true,metrics:card.metrics,card,collection:{monitoring:true,ping:true,graph:true,discovery:true}};
const inventory={devices:[device],vendors:[{key:"mikrotik",label:"MikroTik",family:"mikrotik",modes:modes.map(m=>m.key)}],disabled:[],canAdmin:true,canClients:true,canUpdateClients:true,canAdd:["mikrotik"],roles:[],branches:[],pops:[],canManageProfiles:false};
const workspace=render(h(DeviceWorkspace,{data:inventory})),aside=workspace.match(/<aside\b[\s\S]*?<\/aside>/)?.[0];
assert.match(workspace,/mk-w-wide-grid/);assert.match(workspace,/aria-label="Device categories"/);assert.match(workspace,/modes=1/);assert.match(aside,/Pending Task Queue/);assert.doesNotMatch(aside,/>All Devices<|>MikroTik<|>Devices &amp; Setup</);
const readonly=render(h(DeviceWorkspace,{data:{...inventory,canAdmin:false,devices:[{...device,canEdit:false}]}}));assert.doesNotMatch(readonly,/device_test_|device_sync_|modes=1/);
const disabled=render(h(DeviceWorkspace,{data:{...inventory,disabled:["action.probe","action.sync","action.edit"]}}));assert.doesNotMatch(disabled,/device_test_|device_sync_|modes=1/);

(async()=>{
 const {harness,response,deferred,snapshot,workspaceProps}=require("./fixtures/phase1-api-ui.cjs");
 for(const result of [{message:"Authenticated fixture verified",verifications:[{mode:"api_ssl",status:"verified",latency_ms:18}]},{message:"API-SSL timed out.",verifications:[{mode:"api_ssl",status:"failed"}]}]){
  const pending=deferred(),w=harness("workspace",workspaceProps,request=>request.options.method==="POST"?pending.promise:response(snapshot()));await w.settle();
  const click=w.named("mikrotik_test_1").props.onClick;click();click();await w.settle();assert.equal(w.requests.filter(r=>r.options.method==="POST").length,1,"Double clicks issue one test");assert.equal(w.named("mikrotik_test_1").props["aria-busy"],true);
  pending.resolve(response(result));await w.settle();assert.equal(w.named("mikrotik_test_1").props["aria-busy"],false);const banner=w.all(node=>node.props.feedback?.title)[0];assert.equal(banner.props.feedback.tone,result.verifications[0].status==="verified"?"success":"error");w.unmount();
 }
 const pending=deferred(),w=harness("workspace",workspaceProps,request=>request.options.method==="POST"?pending.promise:response(snapshot()));await w.settle();w.named("mikrotik_sync_1").props.onClick();await w.settle();assert.equal(w.named("mikrotik_sync_1").props["aria-busy"],true);w.unmount();pending.resolve(response({message:"Done",pppoe_count:1583}));await w.settle();assert.equal(w.writes(),0,"A late sync response cannot write into an unmounted workspace");
 const first=deferred(),next=deferred(),published=[],r=harness("readings",{id:7,interval:1,ping:true,graph:true,onReadings:(id,data)=>published.push({id,data})},(_,index)=>index===0?first.promise:next.promise);
 await r.settle();assert.equal(r.requests.length,1);assert.equal(r.timers.size,0,"No second read can overlap the first");first.resolve(response(copy(readings)));await r.settle();assert.equal(r.tree.props.data.traffic.rx_bps,readings.traffic.rx_bps);assert.equal([...r.timers.values()][0].fixtureDelay,10000,"One-second display never becomes one-second database polling");
 const [timerId,readAgain]=[...r.timers.entries()][0];r.timers.delete(timerId);void readAgain();await r.settle();assert.equal(r.requests.length,2);assert.equal(r.timers.size,0);r.setProps({id:8,interval:30,ping:false,graph:false,onReadings:(id,data)=>published.push({id,data})});await r.settle();assert.equal(r.tree,null);assert.equal(r.requests[1].options.signal.aborted,true);next.resolve(response(copy(readings)));await r.settle();assert.equal(r.tree,null,"Late old-router response cannot restore a hidden reading");assert.equal(published.filter(p=>p.data).length,1);r.unmount();
 const form=harness("router-form",{id:null,branches:[],pops:[],close(){},saved(){}},()=>assert.fail("A blank draft cannot read a router"));await form.settle();
 for(const key of ["api","api_ssl","direct_rest","tunnel_rest","snmp"]){assert.equal(form.named("router_"+key+"_host").props.required,false);assert.equal(form.named("router_"+key+"_credential").props.required,false);}
 form.named("router_api_port").props.onChange({target:{value:"8728"}});form.render();assert.equal(form.named("router_api_host").props.required,true,"A partially configured port requires the rest of its endpoint");assert.equal(form.named("router_api_credential").props.required,true);assert.equal(form.named("router_api_ssl_host").props.required,false,"One configured mode does not force credentials on another enabled mode");form.unmount();
 const out=process.env.PHASE2_NETWORK_PREVIEW_DIR;if(out){fs.mkdirSync(out,{recursive:true});for(const mode of ["light","dark"]){const file=path.join(out,"phase2-network-"+mode+".html");fs.writeFileSync(file,fixture.previewDocument(mode));console.log("Wrote actual network preview: "+file);}}
 console.log("PASS Phase2 network UI: actual wide-row SSR, responsive theme preview, truthful traffic/zero/missing samples, configured ping ranges, strict OFF and read-only actions, verified per-row feedback, immediate double-submit and late-unmount protection.");
})().catch(error=>{console.error(error);process.exitCode=1;});
