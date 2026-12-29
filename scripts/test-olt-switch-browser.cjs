// Actual route, dialogs and DOM against an in-memory device API. Never contacts hardware.
const assert=require("node:assert/strict"),fs=require("node:fs"),http=require("node:http"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {build}=require("esbuild");
const d={id:"fixture",name:"Fixture OLT",device_category:"OLT",branch_id:null,pop_id:null,host:"test.invalid",snmp_port:5161,snmp_version:"2c",polling_interval_sec:null,snmp_ro_enabled:1,snmp_rw_enabled:1,revision:1,high_temp_c:60,rx_warning_dbm:-25,rx_critical_dbm:-30,uptime_text:"1d",cpu_usage_pct:23,ram_usage_pct:47,temperature_c:43,oper_status:"online",last_sample:null,canEdit:true,readonly:false,enrolled:true,profile:{}};
const src={...d,id:"router:3",name:"Fixture router",device_category:"ROUTER",readonly:true,canEdit:false,snmp_rw_enabled:0};
const unassigned={...d,id:"inventory:77",name:"Fixture switch",device_category:"SWITCH",snmp_rw_enabled:0,enrolled:false};
const oracle={registered:true,active:false,host:"",port:5161,sysName:"",sysObject:""};
const states={};
const deviceFormData={vendors:[{family:"switch",key:"huawei",label:"Huawei",modes:["snmp2"]},{family:"olt",key:"vsol_olt",label:"VSOL",modes:["snmp2"]}],canAdd:["olt","switch"],roles:["Core","OLT"],branches:[],pops:[],disabled:[],devices:[]};
const state={showVendorProfiles:true,canConfigureOracle:true,devices:[d,src,unassigned],groups:{SWITCH:[unassigned],ROUTER:[src],OLT:[d]},canAdd:["OLT"],branches:[],pops:[],kpis:{total_devices:2,online_ports:1,total_ports:1,offline_los_onus:0,high_temp_alerts:0},screens:[{id:"servers",label:"MikroTik Servers",bn:"MikroTik",to:"/modules/mikrotik"},{id:"devices",label:"OLT & Switch",bn:"OLT",to:"/network/olt-switch"}]};
function binary(){
 const cache=process.env.PLAYWRIGHT_BROWSERS_PATH||path.join(os.homedir(),".cache","ms-playwright");
 const shells=fs.existsSync(cache)?fs.readdirSync(cache).filter(p=>p.startsWith("chromium_headless_shell-")).flatMap(p=>["chrome-headless-shell-linux64/chrome-headless-shell","chrome-linux/headless_shell","chrome-headless-shell-win64/chrome-headless-shell.exe"].map(n=>path.join(cache,p,n))):[];
 // CI installs a pinned Playwright browser and headless shell together. The
 // earlier full-browser executable override bypassed the headless shell used
 // by the other passing fixtures. Prefer the installed shell in CI only;
 // preserve an explicit executable choice for local diagnostic runs.
 const candidates=process.env.GITHUB_ACTIONS==="true"&&process.env.PLAYWRIGHT_BROWSERS_PATH?[...shells,process.env.BROWSER_BIN]:[process.env.BROWSER_BIN,...shells];
 return [...candidates,"/usr/bin/chromium","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Google/Chrome/Application/chrome.exe"].find(p=>p&&fs.existsSync(p));
}
(async()=>{
 const fixture=`
 import {WorkspaceDialog} from "./app/components/MikrotikWorkspace";
 import React from "react";import {createRoot} from "react-dom/client";
 import {RouterProvider,createMemoryRouter} from "react-router";
 import Page from "./app/routes/network-olt-switch";import {InventoryDeviceForm} from "./app/components/DeviceForm";
 const family=new URLSearchParams(location.search).get("family");
 function Form(){const [id,save]=React.useState(null);return <div className="mk-workspace"><WorkspaceDialog title={(id?"Edit ":"Add ")+family} close={()=>{}}><InventoryDeviceForm key={id??"new"} family={family} id={id} details={{}} saved={()=>save(1)} close={()=>{}}/></WorkspaceDialog></div>}
 createRoot(document.querySelector("#root")).render(family?<Form/>:<RouterProvider router={createMemoryRouter([{path:"/",Component:Page,loader:()=>window.fixture}])}/>);
 `;
 const js=await build({stdin:{contents:fixture,resolveDir:process.cwd(),loader:"tsx"},bundle:true,preserveSymlinks:true,write:false,platform:"browser",jsx:"automatic",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"fixture",setup(b){b.onResolve({filter:/\.server$|\/use-ui-language$/},a=>({path:a.path,namespace:"fixture"}));b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:'export const inventory=()=>{},staffScope=()=>{},canOperateCollector=async()=>true,useUiLanguage=()=>({t:s=>s,language:location.search==="?bn"?"bn":"en"});'}))}}]});
 const server=http.createServer(async(req,res)=>{
 if(req.url==="/app.js"){res.setHeader("content-type","text/javascript");return res.end(js.outputFiles[0].text)}
 if(req.url.startsWith("/api/")){
 const id=req.url.split("/")[3],dev=state.devices.find(x=>x.id===decodeURIComponent(id||""));
 let body="";for await(const chunk of req)body+=chunk;
 res.setHeader("content-type","application/json");
 if(req.url==="/api/olt-switches/vendor-profiles")return res.end(JSON.stringify({canManage:false,profiles:["HUAWEI_GPON","ECOM_EPON","CoreLink_EPON"].map(key=>({profile_key:key,label:key,preset:0,profile:{},template_key:null}))}));
 if(req.url.startsWith("/api/network/devices")){
   if(req.method==="POST"){
     const b=JSON.parse(body),family=deviceFormData.vendors.find(v=>v.key===b.vendorKey).family;
     states[family]={...b,id:1,family,canEdit:true,revision:1};return res.end(JSON.stringify({id:1}));
   }
   const query=new URL(req.url,"http://localhost").searchParams;
   if(query.has("studio_vendor"))return res.end(JSON.stringify({fields:[],values:{},schema:0,version:0}));
   const family=query.get("family");return res.end(JSON.stringify({...deviceFormData,devices:states[family]?[states[family]]:[]}));
 }
 if(req.url==="/api/olt-switches"&&req.method==="POST"){
   const b=JSON.parse(body);assert.equal(b.snmp_port,18161);assert.ok(b.ro_credential);assert.equal(b.snmp_rw_enabled,false);assert.ok(!Object.hasOwn(b,"rw_credential"));assert.equal(b.vendor_profile_key,"CoreLink_EPON");
   if(b.snmp_access==="dst_nat"){assert.equal(b.host,"11.12.13.14");assert.equal(b.snmp_version,"3");assert.equal(b.ro_credential.authProtocol,"MD5");assert.equal(b.ro_credential.privProtocol,"DES")}
   const record={...d,...b,id:"created-"+state.devices.length,revision:1,readonly:false,enrolled:false,oracle:{...oracle,active:false,probe:null}};
   delete record.ro_credential;state.devices.push(record);state.groups.OLT.push(record);
   return res.end(JSON.stringify({id:record.id}));
 }
 if(req.url.endsWith("/oracle")&&(dev===unassigned||dev?.oracle)){
   const target=dev.oracle||oracle;
   const b=JSON.parse(body);
   if(b.test){target.probe={id:b.request_id,requestedAt:1,completedAt:2,result:"read",ticks:4200};return res.end(JSON.stringify({id:b.request_id,status:"queued"}))}
   Object.assign(target,{active:b.enabled,host:b.host,port:b.port,sysName:b.sysName,sysObject:b.sysObject});
   return res.end(JSON.stringify({id:dev.id}));
 }
 if(req.method==="PUT"&&dev){const b=JSON.parse(body);Object.assign(dev,b,{id:dev.id,snmp_ro_enabled:+b.snmp_ro_enabled,snmp_rw_enabled:+b.snmp_rw_enabled});return res.end(JSON.stringify({id:dev.id}))}
 if(req.url==="/api/olt-switches")return res.end(JSON.stringify(state));
 if(req.url.endsWith("/inspect")&&dev)return res.end(JSON.stringify({device:dev,oracle:dev===unassigned?oracle:dev.oracle,pon_ports:[],interfaces:[],uplink_interfaces:[],connected_onus:dev===d?[{key:"1.1",serial:"synthetic",admin_status:"up",rx_power_dbm:-27}]:[],operations:[]}));
 res.statusCode=404;return res.end("{}");
 }
 res.setHeader("content-type","text/html");res.end('<!doctype html><meta charset="utf-8"><style>'+fs.readFileSync("app/routes/network-olt-switch.css","utf8")+fs.readFileSync("app/components/mikrotik-workspace.css","utf8")+'</style><div id="root"></div><script>window.fixture='+JSON.stringify(state)+'</script><script src="/app.js"></script>')});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));
 const bin=binary();if(!bin){server.closeAllConnections();server.close();throw Error("Chromium required")}
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),"olt-switch-test-"));console.log("OLT fixture browser:",path.basename(bin));
 const proc=spawn(bin,["--headless=new","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--disable-extensions","--disable-background-networking","--remote-debugging-pipe","--user-data-dir="+profile,"about:blank"],{stdio:["ignore","ignore","pipe","pipe","pipe"],windowsHide:true});
 const pending=new Map();let n=0,session,buffer="",stderr="",transportError=null;
 proc.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-4096)});
 function broken(error){if(!transportError){transportError=Error("Chromium CDP transport ended: "+error.message);for(const done of pending.values())done(null,transportError)}}
 proc.on("error",broken);proc.on("exit",(code,signal)=>broken(Error("exit "+code+" / "+signal)));
 for(const fd of [3,4])proc.stdio[fd].on("error",broken);
 proc.stdio[4].on("data",chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf("\0"))!==-1){let msg;try{msg=JSON.parse(buffer.slice(0,i))}catch(error){broken(error);return}buffer=buffer.slice(i+1);pending.get(msg.id)?.(msg)}});
 function call(method,params={}){return new Promise((resolve,reject)=>{if(transportError)return reject(transportError);const id=++n;const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+" timed out"))},20000);pending.set(id,(m,e)=>{clearTimeout(timer);pending.delete(id);e?reject(e):m.error?reject(Error(m.error.message)):resolve(m.result)});proc.stdio[3].write(JSON.stringify({id,method,params,sessionId:session})+"\0",error=>{if(error)broken(error)})})}
 try{
 const {targetId}=await call("Target.createTarget",{url:"about:blank"});session=(await call("Target.attachToTarget",{targetId,flatten:true})).sessionId;
 for(const lang of ["en","bn"]){
 d.snmp_ro_enabled=d.snmp_rw_enabled=1;
 await call("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?"+lang});
 const expression="("+async function(language){
 const one=s=>document.querySelector(s),all=s=>Array.from(document.querySelectorAll(s)),wait=async(fn,msg)=>{for(let i=0;i<160;i++){if(fn())return;await new Promise(r=>setTimeout(r,40))}throw Error(msg)};
 await wait(()=>one(".os-health strong")?.textContent==="Fixture OLT"&&one(".os-table"),"Device did not render");
 if(one(".os-table [role=switch]")||one(".os-table [name=description]")||all(".os-perms input").length!==1)throw Error("Historical write controls exposed");
 if(all(".os-kpi").length!==4||all(".os-table nav button").length!==3)throw Error("Summary or subtabs missing");
 if(language==="bn"&&!one(".os-top h1").textContent.includes("নেটওয়ার্ক"))throw Error("Bengali heading missing");
 one(".os-top button").click();await wait(()=>one("dialog[open]"),"Add did not open");
 if(!one("input[name=ro_community]")||one("input[name=rw_community]")||one("input[name=ro_user]"))throw Error("Incorrect default OLT credentials");
 const flags=all(".os-dialog .os-check input");if(flags.length!==1)throw Error("Write mode control exposed");flags[0].click();await wait(()=>!one("[name=rw_community]")&&!one("[name=ro_user]"),"Unexpected write credential");
 flags[0].click();await wait(()=>one("[name=ro_community]")&&!one("[name=rw_community]"),"Read-only credential field missing");
 one("dialog footer button").click();await wait(()=>!one("dialog"),"Cancel failed");
 if(one(".os-table [name=description]")||one(".os-table [role=switch]"))throw Error("Write tools visible");
 all(".os-devices button").find(b=>b.textContent.includes("Fixture switch")).click();
 await wait(()=>one(".os-health strong")?.textContent==="Fixture switch","Switch did not render");
 if(one(".os-health button")?.disabled||!all(".os-perms input")[0].checked||one(".os-table [role=switch]"))throw Error("Unenrolled switch did not retain read settings or exposed unavailable controls");
 const oraclePanel=one('[data-section-key="oracle-device-snmp"]');
 oraclePanel.open=true;const f=oraclePanel.querySelector("form");
 for(const [name,value] of Object.entries({host:"10.2.3.4",port:"5161",sysName:"fixture",sysObject:"1.3.6.1.4.1.99"}))f.elements[name].value=value;
 f.requestSubmit();await wait(()=>oraclePanel.querySelector("button")?.textContent.includes(language==="bn"?"বন্ধ":"Stop"),"Oracle enrollment did not persist");
 one('[data-menu-key="test-live-snmp"]').click();await wait(()=>one('[data-section-key="snmp-test-result"]')?.textContent.includes("42 s"),"Live SNMP did not render the matching receipt");
 oraclePanel.querySelector("button").click();await wait(()=>oraclePanel.querySelector("form"),"Oracle polling did not stop");
 all(".os-devices button").find(b=>b.textContent.includes("Fixture router")).click();await wait(()=>one(".os-health strong")?.textContent==="Fixture router","Selection failed");
 if(one(".os-health button")||one(".os-tools"))throw Error("Read-only router exposed a control");
 one(".os-top button").click();await wait(()=>one("dialog[open]"),"Add did not open");
 let form=one("dialog form");if(form.elements.port.value!=="161")throw Error("Missing standard port");
 if(!form.elements.polling.checked||form.querySelector("details").open||form.elements.ro_user)throw Error("Expected compact active OLT form");
 await wait(()=>form.elements.olt_type,"Missing type selector");
 form.elements.olt_type.value="CoreLink_EPON";form.elements.olt_type.dispatchEvent(new Event("change",{bubbles:true}));
 form.querySelector("[data-section-key=snmp-device-advanced]").open=true;
 if(language==="bn"){
   form.elements.snmp_access.value="dst_nat";form.elements.snmp_access.dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>form.elements.ro_user,"USM fields missing");
   form.elements.snmp_access.value="private";form.elements.snmp_access.dispatchEvent(new Event("change",{bubbles:true}));
   await wait(()=>!form.elements.ro_user&&!form.elements.ro_auth&&!form.elements.ro_priv&&form.elements.ro_community,"Public-only credentials remained on LAN");
   form.elements.snmp_access.value="dst_nat";form.elements.snmp_access.dispatchEvent(new Event("change",{bubbles:true}));await wait(()=>form.elements.ro_user,"USM fields did not reopen");if(form.elements.ro_community)throw Error("Unexpected v2c credential");
   form.elements.ro_ap.value="MD5";form.elements.ro_pp.value="DES";
   form.elements.ro_user.value="reader";form.elements.ro_auth.value="test-auth";form.elements.ro_priv.value="test-priv";
 }else form.elements.ro_community.value="fixture-read";
 for(const [k,v] of Object.entries({name:"Added "+language,host:language==="bn"?"11.12.13.14":"10.2.0.9",port:"18161",sysName:"fixture",sysObject:"1.3.6.1.4.1.99"}))form.elements[k].value=v;
 form.requestSubmit(one('[data-menu-key="save-test-live-snmp"]'));
 await wait(()=>one(".os-health strong")?.textContent==="Added "+language&&one('[data-section-key="snmp-test-result"]')?.textContent.includes("42 s"),"New device was not saved and tested");
 if(!one('[data-section-key="inspector-snmp-settings"]').textContent.includes("18161"))throw Error("Custom SNMP port lost");
 }.toString()+")("+JSON.stringify(lang)+")";
 const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
 }
 if(process.env.DEVICE_PREVIEW_DIR){
   const preview=await call("Runtime.evaluate",{expression:"("+async function(){
     document.querySelector(".os-top button").click();
     for(let i=0;i<100&&!document.querySelector("dialog [name=olt_type]");i++)await new Promise(r=>setTimeout(r,30));
     const form=document.querySelector("dialog form");
     form.elements.olt_type.value="CoreLink_EPON";form.elements.olt_type.dispatchEvent(new Event("change",{bubbles:true}));
     return form.querySelector("[name=ro_community]")!==null;
   }.toString()+")()",awaitPromise:true,returnByValue:true});
   assert.equal(preview.result.value,true);
   const shot=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
   fs.mkdirSync(process.env.DEVICE_PREVIEW_DIR,{recursive:true});
   fs.writeFileSync(path.join(process.env.DEVICE_PREVIEW_DIR,"olt-snmp-form.png"),Buffer.from(shot.data,"base64"));
 }
 for(const family of ["switch","olt"]){
   await call("Page.navigate",{url:"http://127.0.0.1:"+server.address().port+"/?family="+family});
   const expression="("+async function(family){
     const wait=async(fn,msg)=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,30))}throw Error(msg)};
     const monitoring=()=>Array.from(document.querySelectorAll('[data-section-key="device-monitoring"] input'));
     const modes=()=>Array.from(document.querySelectorAll(".mk-w-policy input[type=checkbox]"));
     await wait(()=>monitoring().length===4&&modes().length===6,"Add form did not offer six modes and four monitoring options");
     for(const index of [0,2])monitoring()[index].click();
     Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes("Agent only")).click();
     await wait(()=>modes().filter(i=>i.checked).length===1,"Agent mode did not enable");
     const f=document.querySelector("form");
     for(const [k,v] of Object.entries({name:"Preview "+family,interval:"60",retries:"1"}))f.elements[k].value=v;
     const saveButton=()=>Array.from(f.querySelectorAll("footer button")).find(b=>b.textContent.trim()==="Save Device");await wait(()=>saveButton()&&!saveButton().disabled,"Save Device did not become ready");saveButton().click();await wait(()=>document.querySelector("h2")?.textContent.startsWith("Edit")&&monitoring().length===4,"Edit did not reopen");
     if(modes().length!==6||monitoring().map(i=>Number(i.checked)).join("")!=="0101"||modes().filter(i=>i.checked).length!==1)throw Error("Saved device choices lost: "+JSON.stringify([family,monitoring().map(i=>i.checked),modes().map(i=>i.checked),f.elements.name.value]));
   }.toString()+")("+JSON.stringify(family)+")";
   const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
   if(process.env.DEVICE_PREVIEW_DIR){
     fs.mkdirSync(process.env.DEVICE_PREVIEW_DIR,{recursive:true});const shot=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});
     fs.writeFileSync(path.join(process.env.DEVICE_PREVIEW_DIR,family+"-settings.png"),Buffer.from(shot.data,"base64"));
   }
 }
 console.log("PASS Chromium EN/BN inspector, missing enrollment, Oracle start/stop, switch and OLT add/edit round trips with six modes and four saved monitoring settings.");
 }catch(error){if(stderr)console.error("Chromium diagnostic tail:\n"+stderr);throw error}
 finally{if(proc.pid&&proc.exitCode===null&&proc.signalCode===null){const done=new Promise(r=>proc.once("exit",r)),force=setTimeout(()=>proc.kill("SIGKILL"),4000);try{await call("Browser.close",{}).catch(()=>{});await done}finally{clearTimeout(force)}}server.closeAllConnections();server.close();fs.rmSync(profile,{recursive:true,force:true,maxRetries:12,retryDelay:150})}
})().catch(e=>{console.error(e);process.exitCode=1});
