import {parseProviderObject,malformedResponsePreview} from "./payment-provider-transport.server";
import {paymentPortalTenant,permitsGateway} from "./payment-tenant-policy.server";
import type {SuiteEnv} from "./payments-suite-policy.server";
import {NagadError,nagadInitialize,nagadOrderId,type NagadMode} from "./nagad-checkout-provider.server";
type Op="test_connection"|"initialize"|"complete"|"verify";
type Log={operation:Op;method:"GET"|"POST"|"PROBE";httpStatus:number|null;outcome:string;request:Record<string,unknown>;response:Record<string,unknown>};
function code(value:unknown){
 return typeof value==="string"&&/^(?:[0-9]{1,8}(?:_[0-9]{1,8}){0,2}|(?:NAGAD|RELAY)_[A-Z0-9_]{1,64}|INVALID_REQUEST|BAD_REQUEST|UNAUTHORIZED|FORBIDDEN|NOT_FOUND|INVALID_SIGNATURE|INTERNAL_SERVER_ERROR)$/.test(value)?value:undefined;
}
function evidence(value:Record<string,unknown>,environment:NagadMode){
 const safe:Record<string,unknown>={};
 for(const k of ["errorCode","externalCode","statusCode","error"]){const v=code(value[k]);if(v)safe[k]=v;}
 if(["Success","Cancelled","Aborted","Pending","Failed","Initiated","Processing","Completed"].includes(String(value.status)))safe.status=value.status;
 for(const k of ["amount","currency","currencyCode"])if(typeof value[k]==="string"&&/^(?:[0-9]{1,12}(?:\.[0-9]{1,2})?|BDT)$/.test(String(value[k])))safe[k]=value[k];
 // Live logs do not expose merchant/customer identifiers, reference IDs,
 // signed payloads, access tokens, callback URLs or free text.
 if(environment==="sandbox")for(const k of ["orderId","paymentReferenceId","paymentRefId","issuerPaymentRefNo"])if(typeof value[k]==="string"&&/^[A-Za-z0-9_.+\/=-]{1,128}$/.test(String(value[k])))safe[k]=value[k];
 for(const k of ["sensitiveData","signature","accountNumber","merchantCallbackURL","callBackUrl","random","challenge","merchantMobileNo","userMobileNo","merchantId"])if(Object.hasOwn(value,k))safe[k]="[REDACTED]";
 return safe;
}
async function record(e:SuiteEnv,t:string,mode:NagadMode,x:Log){
 if(paymentPortalTenant(e)!==t)return;
 try{await e.DB.prepare("INSERT INTO nagad_api_logs(tenant_id,environment,operation,method,http_status,outcome,request_json,response_json,created_at_ms) VALUES(?,?,?,?,?,?,?,?,?)").bind(t,mode,x.operation,x.method,x.httpStatus,x.outcome,JSON.stringify(x.request),JSON.stringify(x.response),Date.now()).run();}
 catch{console.warn("Nagad audit persistence unavailable");}
}
// Transport audit never changes a provider response or retries a payment.
// Existing sandbox evidence keeps its own separate run history.
export function auditedNagadTransport(e:SuiteEnv,t:string,mode:NagadMode,transport:typeof fetch):typeof fetch{
 return async(input,init)=>{
  const u=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url);
  const match=u.pathname.match(/\/(check-out\/initialize|check-out\/complete|verify\/payment)\//);
  if(!match)return transport(input,init);
  const operation:Op=match[1].endsWith("initialize")?"initialize":match[1].endsWith("complete")?"complete":"verify";
  const request:Record<string,unknown>={operation,method:init?.method??"GET"};
  if(typeof init?.body==="string")try{Object.assign(request,evidence(parseProviderObject(init.body).data,mode));}catch{request.body="[REDACTED]";}
  const row:Log={operation,method:init?.method==="POST"?"POST":"GET",httpStatus:null,outcome:"transport_error",request,response:{}};
  try{
   const r=await transport(input,init);row.httpStatus=r.status;row.outcome=r.ok?"http_ok_unverified":"http_error";
   try{
    const raw=await r.clone().text();
    try{const parsed=parseProviderObject(raw);row.response={...evidence(parsed.data,mode),escapedControls:parsed.escapedControls};}
    catch{row.outcome="invalid_json";row.response={type:raw.trimStart().startsWith("<")?"HTML":"non-JSON",...malformedResponsePreview(raw)};}
   }catch{row.response={error:"NAGAD_EVIDENCE_UNAVAILABLE"};}
   return r;
  }catch(error){row.response={error:error instanceof NagadError?code(error.code)??"NAGAD_TRANSPORT_ERROR":"NAGAD_TRANSPORT_ERROR"};throw error;}
  finally{await record(e,t,mode,row);}
 };
}
export async function nagadConnectionCheck(e:SuiteEnv,t:string,mode:NagadMode,c:Parameters<typeof nagadInitialize>[0],client:string){
 const row:Log={operation:"test_connection",method:"PROBE",httpStatus:null,outcome:"not_connected",request:{test:"signed_initialize",payment:false},response:{}};
 try{
  const route=await (await import("./nagad-proxy.server")).nagadProxyRoute(e,t,client,mode);
  const base=route.transport??auditedNagadTransport(e,t,mode,fetch);
  const observed:typeof fetch=async(input,init)=>{const r=await base(input,init);row.httpStatus=r.status;return r;};
  await nagadInitialize(c,route.ip,nagadOrderId(),observed);
  row.outcome="connected";row.response={signedInitializeVerified:true,payment:false};
 }catch(error){
  row.response={error:error instanceof NagadError?code(error.code)??"NAGAD_CONNECTION_FAILED":"NAGAD_CONNECTION_FAILED",...(error instanceof NagadError&&error.diagnostic?{diagnostic:error.diagnostic}:{})};
  if(error instanceof NagadError){const status=error.diagnostic?.match(/^HTTP ([0-9]{3})/);if(status)row.httpStatus=Number(status[1]);}
  throw error;
 }finally{await record(e,t,mode,row);}
}
export async function nagadAuditAction(e:SuiteEnv,r:Request){
 const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
 try{
  if(r.method!=="POST")return reply({error:"POST required"},405);
  const ctx=await (await import("./payments-suite-control.server")).access(e,r,true);
  if(!ctx.manage||!permitsGateway(ctx.policy,"nagad"))return reply({error:"Nagad payment administration required"},403);
  if(!r.body||!r.headers.get("content-type")?.startsWith("application/json"))return reply({error:"JSON required"},400);
  const reader=r.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});let size=0,raw="";
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2048){await reader.cancel();return reply({error:"Invalid request"},413);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  const {environment,before}=JSON.parse(raw);
  if(environment!=="sandbox"&&environment!=="live"||before!=null&&(!Number.isSafeInteger(before)||before<1))return reply({error:"Invalid audit filter"},400);
  type Row={id:number;environment:string;operation:string;method:string;http_status:number|null;outcome:string;request_json:string;response_json:string;created_at_ms:number};
  const rows=(await e.DB.prepare("SELECT id,environment,operation,method,http_status,outcome,request_json,response_json,created_at_ms FROM nagad_api_logs WHERE tenant_id=? AND environment=? AND id<? ORDER BY id DESC LIMIT 100").bind(ctx.tenant,environment,before??Number.MAX_SAFE_INTEGER).all<Row>()).results;
  return reply({provider:"Nagad",environment,records:rows.map(({request_json,response_json,...x})=>({...x,request:JSON.parse(request_json),response:JSON.parse(response_json)})),nextBefore:rows.length===100?rows[99].id:null});
 }catch(err){if(err instanceof Response)return err;return reply({error:"Nagad audit unavailable; check migration"},503);}
}
