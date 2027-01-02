// Official SSLCOMMERZ v4 endpoints. No customer invoice or settlement calls.
import {gatewayRelayFetch} from "./payment-gateway-relay.server";
import {parseProviderObject,malformedResponsePreview,safeProviderMessage} from "./payment-provider-transport.server";
import type {SuiteEnv} from "./payments-suite-policy.server";
export const sslOrigins={sandbox:"https://sandbox.sslcommerz.com",live:"https://securepay.sslcommerz.com"} as const;
type Mode=keyof typeof sslOrigins;
type Step={step:string;httpStatus:number|null;request:Record<string,unknown>;response:Record<string,unknown>};
export type SslReport={provider:"sslcommerz";environment:Mode;reference:string;status:string;steps:Step[];checkedAt:string;settlement:"none"};
const txPattern=/^JSSL[a-f0-9]{24}$/;
export const sslReference=()=>"JSSL"+crypto.randomUUID().replace(/-/g,"").slice(0,24);
const origin=(mode:Mode)=>sslOrigins[mode];
const credentials=(v:Record<string,string>)=>({store_id:v.merchantId?.trim()??"",store_passwd:v.storePassword?.trim()??""});
const failure=(s:string)=>new Error(s);
export async function sslProbe(e:SuiteEnv,t:string,mode:Mode,v:Record<string,string>,reference:string,operation:"query"|"create",callbackOrigin?:string){
 if(!txPattern.test(reference)||operation==="create"&&mode!=="sandbox")throw failure("SSL_SANDBOX_ONLY");
 const c=credentials(v);if(!c.store_id||!c.store_passwd)throw failure("CREDENTIALS_REQUIRED");
 // Never send store credentials to a URL supplied by a profile.
 const base=origin(mode),path=operation==="create"?"/gwprocess/v4/api.php":"/validator/api/merchantTransIDvalidationAPI.php";
 const fields=operation==="create"?{...c,total_amount:"10.00",currency:"BDT",tran_id:reference,success_url:callbackOrigin+"/api/payments/provider-profile/ssl-sandbox-return",fail_url:callbackOrigin+"/api/payments/provider-profile/ssl-sandbox-return",cancel_url:callbackOrigin+"/api/payments/provider-profile/ssl-sandbox-return",cus_name:"Sandbox Test",cus_email:"sandbox@example.invalid",cus_add1:"Sandbox",cus_city:"Dhaka",cus_postcode:"1200",cus_country:"Bangladesh",cus_phone:"01000000000",shipping_method:"NO",product_name:"Synthetic test",product_category:"Test",product_profile:"non-physical-goods",num_of_item:"1"}:{...c,tran_id:reference,format:"json"};
 const form=new URLSearchParams(fields),step:Step={step:operation==="create"?"Create Sandbox session":"Query transaction",httpStatus:null,request:{endpoint:base+path,method:operation==="create"?"POST":"GET",store_id:"[REDACTED]",store_passwd:"[REDACTED]",tran_id:reference,...(operation==="create"?{total_amount:"10.00",currency:"BDT"}:{})},response:{}};
 const report:SslReport={provider:"sslcommerz",environment:mode,reference,status:"not_connected",steps:[step],checkedAt:new Date().toISOString(),settlement:"none"};
 try{
  const r=await gatewayRelayFetch(e,t,"sslcommerz",mode,base+path+(operation==="query"?"?"+form.toString():""),{method:operation==="create"?"POST":"GET",headers:{Accept:"application/json",...(operation==="create"?{"Content-Type":"application/x-www-form-urlencoded"}:{})},...(operation==="create"?{body:form.toString()}:{}),redirect:"manual",signal:AbortSignal.timeout(30000)});
  step.httpStatus=r.status;
  if(r.status>=300&&r.status<400)throw failure("SSL_REDIRECT_REJECTED");
  const raw=await r.text();let parsed:ReturnType<typeof parseProviderObject>;
  try{parsed=parseProviderObject(raw);}catch{step.response={diagnostic:malformedResponsePreview(raw)};throw failure("SSL_INVALID_JSON");}
  const d=parsed.data;
  const message=safeProviderMessage(d.message??d.failedreason??d.errorReason,[...Object.values(c),d.sessionkey,d.GatewayPageURL]);
  step.response={...(message?{message}:{}),...(typeof d.APIConnect==="string"&&["DONE","INVALID_REQUEST","FAILED"].includes(d.APIConnect)?{APIConnect:d.APIConnect}:{}),...(typeof d.status==="string"&&["SUCCESS","FAILED","VALID","VALIDATED","CANCELLED"].includes(d.status)?{status:d.status}:{}),...(parsed.escapedControls?{controlsEscaped:true}:{})};
  if(!r.ok)throw failure("SSL_HTTP_ERROR");
  if(operation==="create"){
   if(d.status!=="SUCCESS"||typeof d.sessionkey!=="string"||!d.sessionkey||typeof d.GatewayPageURL!=="string")throw failure("SSL_SESSION_FAILED");
   const u=new URL(d.GatewayPageURL);
   if(u.origin!==sslOrigins.sandbox||u.username||u.password||u.hash)throw failure("SSL_UNTRUSTED_CHECKOUT_URL");
   report.status="checkout_pending";step.response.sessionkey="[REDACTED]";return {report,checkoutUrl:u.href};
  }
  // Provider's authenticated query acknowledgement is distinct from payment success.
  if(d.APIConnect!=="DONE")throw failure("SSL_AUTH_NOT_CONFIRMED");
  const elements=Array.isArray(d.element)?d.element:[];
  const matched=mode==="sandbox"&&elements.some(x=>x&&typeof x==="object"&&x.tran_id===reference&&["VALID","VALIDATED"].includes(x.status)&&String(x.currency_type)==="BDT"&&/^10(?:\.0{1,2})?$/.test(String(x.currency_amount??x.amount)));
  report.status=matched?"sandbox_payment_verified":"connection_verified";
  step.response.matchingSandboxPayment=matched;
  return {report};
 }catch(error){step.response.error=error instanceof Error&&/^SSL_[A-Z_]+$/.test(error.message)?error.message:"SSL_TRANSPORT_ERROR";return {report};}
}
