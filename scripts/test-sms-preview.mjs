// Execute the existing disabled SMS preview with isolated React hooks/JSX.
// No provider, network request, credentials, database or send action is used.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source=readFileSync("app/routes/module-placeholder.tsx","utf8");
const parsed=ts.createSourceFile("module-placeholder.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=parsed.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="SmsServicePreview");
assert.ok(component,"Test must execute the existing SMS Service component");
const compiled=ts.transpileModule("export "+component.getText(parsed),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
 reportDiagnostics:true,
});
assert.equal(compiled.diagnostics?.length||0,0);

const textOf=node=>Array.isArray(node)?node.map(textOf).join(""):node&&typeof node==="object"?textOf(node.props?.children):node==null||typeof node==="boolean"?"":String(node);
const nodes=tree=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==="object"?[tree,...nodes(tree.props?.children)]:[];
function preview(message,recipients,configuring=false){
 const exports={};
 const states=["Individual SMS","Khudebarta (v2.0)",message,recipients];
 let cursor=0;
 const jsx=(type,props)=>({type,props});
 vm.runInNewContext(compiled.outputText,{
  exports,
  useLocalSettingsControls:()=>configuring,
  useState:initial=>[cursor<states.length?states[cursor++]:initial,()=>{}],
  require:name=>{assert.equal(name,"react/jsx-runtime");return{jsx,jsxs:jsx};},
  fetch:()=>{throw Error("SMS preview must never send a network request");},
 });
 const tree=exports.SmsServicePreview();
 const all=nodes(tree);
 for(const label of ['SMS Gateway','SMS Template','SMS Group'])
  assert.equal(all.some(node=>node.type==='button'&&textOf(node)===label),configuring);
 const stats=all.find(node=>node.type==="p"&&textOf(node).startsWith("Characters:"));
 const estimated=all.find(node=>node.type==="p"&&textOf(node).startsWith("Estimated SMS units:"));
 assert.ok(all.some(node=>node.type==="button"&&node.props.disabled===true&&textOf(node).includes("Sending disabled")),"Sending stays disabled");
 assert.ok(textOf(tree).includes("no API keys are saved and no messages are sent"));
 return{stats:textOf(stats),estimated:textOf(estimated)};
}

let result=preview("Hello","01712345678 01912345678",true);
assert.match(result.stats,/Unique valid recipients: 2 · Invalid entries: 0/);
assert.match(result.estimated,/Estimated SMS units: 2\./);
result=preview("Hello","01712345678\t01912345678\n+8801812345678;8801512345678,01712345678 invalid 01112345678");
assert.match(result.stats,/Unique valid recipients: 4 · Invalid entries: 2/);
for(const [message,segments] of [["",0],["H".repeat(160),1],["H".repeat(161),2],["অ".repeat(70),1],["অ".repeat(71),2]]){
 result=preview(message,"01712345678");
 assert.ok(result.stats.includes("SMS segments per recipient: "+segments+" ·"),"Basic ASCII/Bangla preview boundary: "+message.length);
}
result=preview("Hello","0171234567 017123456789 01112345678 +8801112345678 123");
assert.match(result.stats,/Unique valid recipients: 0 · Invalid entries: 5/);
assert.match(preview("Hello","").estimated,/Estimated SMS units: 0\./);
console.log("PASS: existing disabled SMS preview splits recipients, validates Bangladesh numbers and uses basic ASCII/Bangla segment boundaries; no sends");

 // Execute the actual SMS workspace component and mapped-profile controls with
 // deterministic hooks, JSX and synthetic API responses. No network/provider calls.
 const workspaceDeclarations=parsed.statements.filter(node=>{
  if(ts.isFunctionDeclaration(node))return ["SmsMessagingPanel","SmsMappingField","SmsMappedProfileEditor"].includes(node.name?.text);
  return ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&["SMS_MAPPED_PUBLIC_FIELDS","isCustomSmsGateway"].includes(d.name.text));
 });
 assert.equal(workspaceDeclarations.length,5);
 const reportCode=readFileSync("src/modules/SMS_Gateway/delivery-report/SmsDeliveryReport.tsx","utf8").replace("export default function ","function ").replace("export function ","function ");
 const workspaceCode=ts.transpileModule(workspaceDeclarations.map(node=>node.getText(parsed)).join("\n")+"\n"+reportCode+"\nexport { SmsMessagingPanel,SmsMappingField,SmsMappedProfileEditor,SmsApiLogDetail,SmsDeliveryReport };",{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true
 });
 assert.equal(workspaceCode.diagnostics?.length||0,0);
 const liveId="custom_11111111-1111-4111-8111-111111111111",offId="custom_22222222-2222-4222-8222-222222222222",newId="custom_33333333-3333-4333-8333-333333333333";
 const services={non_masking:{available:true,enabled:true},balance:{available:true,enabled:false},dlr:{available:false,enabled:false}};
 const configured=(provider,name,enabled,approved)=>({provider,name,enabled,approved,configured:true,connected:false,endpoint:"https://fixture.invalid/sms",controls:{portal:"",activeService:"non_masking",services}});
 const profiles=[configured(liveId,"Verified fixture",true,true),configured(offId,"OFF fixture",false,true),configured("sms_bangladesh","SMSBangladesh",false,false)];
 const state=[],refs=[];let hook=0,ref=0,logsRead=0,reviews=0;
 const jsx=(type,props)=>({type,props});
 const workspace={};
 const useRef=()=>{const i=ref++;return refs[i]??(refs[i]={current:null});};
 const refreshReact={createContext:value=>({value}),useContext:context=>context.value,useRef,useEffect:()=>{},useLayoutEffect:()=>{}};
 const loadRefreshModule=(file,imports={})=>{
  const exports={};const js=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(js,{exports,Date,URLSearchParams,console,require:name=>{assert.ok(Object.hasOwn(imports,name),"Unexpected refresh import "+name);return imports[name];}});
  return exports;
 };
 const syncPolicy=loadRefreshModule("app/lib/staff-auto-sync.ts",{react:refreshReact});
 const syncUpdates=loadRefreshModule("app/lib/customer-updates.ts");
 const syncBus=loadRefreshModule("src/core/eventBus.ts");
 const refresh=loadRefreshModule("app/components/use-staff-list-refresh.ts",{react:refreshReact,"../lib/staff-auto-sync":syncPolicy,"../lib/customer-updates":syncUpdates,"../../src/core/eventBus":syncBus});
 let refreshOptions;
 const count=message=>({characterCount:message.length,encodedUnits:message.length,parts:message?1:0,encoding:"GSM-7",message});
 vm.runInNewContext(workspaceCode.outputText,{OtpChannels:()=>null,
  exports:workspace, SmsReportBoundary:({children})=>children,Suspense:({children})=>children,RestoreSectionDefaults:()=>{throw Error("Reset is tested separately; no reset during preview");},useUiLanguage:()=>({t:v=>v}),useRevalidator:()=>({revalidate(){}}),
  useState:initial=>{const i=hook++;if(!(i in state))state[i]=typeof initial==="function"?initial():initial;return[state[i],next=>{state[i]=typeof next==="function"?next(state[i]):next}];},
  useEffect:()=>{},useRef,useStaffListRefresh:options=>{refreshOptions=options;refresh.useStaffListRefresh(options);},
  require:name=>{assert.equal(name,"react/jsx-runtime");return{jsx,jsxs:jsx};},
  SMS_BD_RELAY_LABELS:{},SMS_PENDING_NATIVE_CONTRACT:{sms_bangladesh:"Legacy contract pending"},SMS_PROVIDER_HINTS:{},SMS_SERVICE_LABELS:{non_masking:"Non-Masking",balance:"Balance",dlr:"Delivery"},SMS_VARIABLE_CHIPS:[],
  smsCatalogRelay:()=>false,smsMessagingProvider:()=>false,previewSmsBody:count,countSmsMessage:count,URLSearchParams,
  crypto:{randomUUID:()=>newId.slice(7)},requestAnimationFrame:()=>{},window:{confirm:()=>false},
  fetch:async(url,options)=>{
   if(url.startsWith("/api/sms-send?")){assert.equal(options.method,undefined);return{ok:true,json:async()=>({data:[{id:1,name:"Sample A",client_code:"A"},{id:2,name:"Sample B",client_code:"B"}]})};}
   if(url==="/api/sms-send"){assert.equal(options.method,"POST");const data=JSON.parse(options.body);assert.equal(data.action,"review-bulk");assert.deepEqual(data.customer_ids,[1,2]);reviews++;return{ok:true,json:async()=>({success:true,simulation:true,selected:2,eligible:2,opted_out:0,contact_unavailable:0,estimated_units:2,live_batch_limit:5})};}
   assert.match(url,/^\/api\/sms-logs\?/);assert.equal(options.method,undefined);logsRead++;return{ok:true,json:async()=>({data:[{source:"manual",id:1,status:"rejected",created_at:"2026-12-22",provider:liveId,can_retry:true,request_preview:{method:"POST",keys:["user","text"],values:"[redacted]"},response_preview:{success:0},failure_reason:"User name empty"},{source:"manual",id:2,status:"unknown",created_at:"2026-12-22",provider:liveId,can_retry:true},{source:"manual",id:3,status:"rejected",created_at:"2026-12-22",provider:offId,can_retry:true}],kpi:{today:0,monthly:0,failed:0},balances:{}})};}
 });
 const render=(component,props)=>{hook=0;ref=0;return workspace[component](props);};
 const panel=(masterEnabled=true,liveEnabled=true)=>render("SmsMessagingPanel",{providers:profiles,vaultAvailable:true,liveEnabled,masterEnabled,reportAvailable:true});
 const button=(tree,label)=>nodes(tree).find(node=>node.type==="button"&&textOf(node)===label);
 let tree=panel();
 assert.equal(refreshOptions.active,false,"Provider workspace does not poll delivery logs");
 const smsToggle=nodes(tree).find(node=>node.props?.["aria-label"]==="SMSBangladesh Gateway ON/OFF");
 assert.equal(smsToggle.props.disabled,false,"configured profile switch must not demand successful verification");
 assert.ok(button(tree,"Delete"),"OFF custom profile can be deleted");
 const liveRow=nodes(tree).find(node=>node.type==="div"&&node.props?.className==="sms-provider-row"&&textOf(node).includes("Verified fixture"));
 assert.equal(button(liveRow,"Delete"),undefined,"Enabled profile cannot be deleted");
 button(tree,"+ Add Custom SMS Gateway").props.onClick();
 tree=panel();
 assert.ok(nodes(tree).some(node=>node.type==="input"&&node.props?.type==="url"&&node.props?.readOnly===false),"new custom endpoint is editable");
 assert.ok(nodes(tree).some(node=>typeof node.type==="function"&&node.type.name==="SmsMappedProfileEditor"&&node.props.customGateway));
 // Choose a saved provider via the existing gateway picker, then open test modal.
 const picker=nodes(tree).find(node=>node.type==="select"&&nodes(node).some(child=>child.type==="option"&&child.props.value===liveId));
 picker.props.onChange({target:{value:liveId}});
 tree=panel();
 assert.equal(button(tree,"Verify & Send Test SMS").props.disabled,false);
 for(const [master,live] of [[false,true],[true,false],[false,false]]){
  const off=panel(master,live);
  const selects=nodes(off).filter(n=>n.type==="select"&&nodes(n).some(child=>child.type==="option"&&textOf(child)==="Select enabled gateway"));
  assert.equal(selects.length,1);
  assert.equal(nodes(selects[0]).some(n=>n.type==="option"&&n.props.value===liveId),false);
  assert.equal(button(off,"Verify & Send Test SMS").props.disabled,true);
 }
 tree=panel();

 button(tree,"Verify & Send Test SMS").props.onClick();
 tree=panel();
 assert.equal(button(tree,"Send Test SMS").props.disabled,true,"real test requires a valid recipient, message and consent");
 // Logs navigation uses our synthetic read response, never a live send.
 button(tree,"Live SMS API & Delivery Logs").props.onClick();
 await new Promise(resolve=>setImmediate(resolve));
 tree=panel();
 assert.equal(logsRead,1);
 assert.equal(refreshOptions.active,true,"Only the delivery-log tab enables the read-only adapter");
 assert.equal(refreshOptions.defaultInterval,120_000);
 const reportNode=nodes(tree).find(node=>typeof node.type==="function"&&node.type.name==="SmsDeliveryReport");assert.ok(reportNode);const reportTree=workspace.SmsDeliveryReport(reportNode.props);
 assert.equal(nodes(reportTree).filter(node=>node.type==="button"&&textOf(node)==="Retry").length,1,"retry only definitively rejected enabled recipient path");
 assert.ok(nodes(reportTree).some(node=>typeof node.type==="function"&&node.type.name==="SmsApiLogDetail"&&node.props.row.failure_reason==="User name empty"));
 // Actual component performs read-only 200-cap recipient review, never submits SMS.
 button(tree,"Send Bulk / Single SMS").props.onClick();tree=panel();
 button(tree,"Search").props.onClick();await new Promise(resolve=>setImmediate(resolve));tree=panel();
 for(const code of ["A","B"]){nodes(tree).find(n=>n.props?.["aria-label"]===code).props.onChange({target:{checked:true}});tree=panel();}
 const bodyInput=nodes(tree).find(n=>n.type==="textarea"&&n.props.rows===4);
 bodyInput.props.onChange({target:{value:"Fixture"}});
 tree=panel();
 const consentToggle=()=>nodes(tree).find(n=>n.type==="label"&&textOf(n).includes("I have recipient consent")).props.children[0];
 consentToggle().props.onChange({target:{checked:true}});tree=panel();
 assert.equal(button(tree,"Send SMS").props.disabled,true,"Bulk needs matching review");
 button(tree,"Review recipients (no send)").props.onClick();await new Promise(resolve=>setImmediate(resolve));tree=panel();
 assert.equal(reviews,1);assert.match(textOf(tree),/Simulation only. No messages sent./);
 assert.equal(button(tree,"Send SMS").props.disabled,false);
 nodes(tree).find(n=>n.type==="textarea"&&n.props.rows===4).props.onChange({target:{value:"Changed"}});
 tree=panel();assert.equal(button(tree,"Send SMS").props.disabled,true);assert.equal(reviews,1);
 for(const [master,live] of [[false,true],[true,false]]){
  const off=panel(master,live);
  const picker=nodes(off).find(n=>n.type==="select"&&nodes(n).some(child=>child.type==="option"&&textOf(child)==="Select enabled gateway"));
  assert.ok(picker);assert.equal(nodes(picker).some(n=>n.type==="option"&&n.props.value===liveId),false);
  assert.equal(button(off,"Send SMS").props.disabled,true);
 }
 const receiptDetail=render("SmsApiLogDetail",{row:{payment_id:29},t:v=>v});
 assert.match(textOf(receiptDetail),/Receipt number: 29/);
 console.log("PASS actual SMS workspace simulation and stale review invalidation (provider not contacted)");
 // Exercise the no-code field builder separately.
 state.length=0;refs.length=0;let mapped="";
 const mappingProps={label:"Request parameters",value:"",onChange:x=>{mapped=x;},fields:["user","password","to","message"],t:v=>v};
 tree=render("SmsMappingField",mappingProps);
 nodes(tree).find(node=>node.type==="input").props.onChange({target:{value:"user"}});
 nodes(tree).find(node=>node.type==="select").props.onChange({target:{value:"user"}});
 tree=render("SmsMappingField",mappingProps);
 button(tree,"Add mapping").props.onClick();
 assert.equal(mapped,'{"user":"user"}');
 console.log("PASS: actual SMS workspace custom provider editor, direct configured switch, consent-gated test and safe rejected-only retry; no provider calls");
