import {access,openSecret,jsonHeaders} from "./payments-suite-control.server";
import {requireLicensedAction} from "./commercial-license.server";
import {permitsGateway} from "./payment-tenant-policy.server";
import {loadGlobalProfile,missingGlobalFields,type GlobalEnv} from "./payment-global-profile.server";
import {enabledRelayProfile} from "./payment-gateway-relay.server";
import {suiteSettings} from "./payments-suite-policy.server";
import {sslProbe,sslReference,type SslReport} from "./sslcommerz-sandbox.server";
import {boundedPaybillBody,parseV14Body,bkashV14SettingsStatus} from "./bkash-paybill-v14.server";
const supported=new Set(["sslcommerz","rocket","BKASH_PAYBILL","NAGAD_PAYBILL","merchant_webhook"]);
const response=(v:unknown,status=200)=>Response.json(v,{status,headers:jsonHeaders});
const reportKey=(t:string,p:string,id:string)=>"payments:uniform-test:v1:"+t+":"+p+":"+id;
export async function uniformSandboxAction(e:GlobalEnv,r:Request,op:string){
 try{
  if(r.method!=="POST")return response({error:"POST required"},405);
  const blocked=await requireLicensedAction(e,r);if(blocked)return blocked;
  const ctx=await access(e,r,true);
  if(!ctx.manage||ctx.assigned!==null)return response({error:"Global payment administration required"},403);
  if(!r.body||!r.headers.get("content-type")?.startsWith("application/json"))return response({error:"JSON required"},400);
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(await boundedPaybillBody(r,2048));
  const input=JSON.parse(raw),provider=String(input.provider??""),id=String(input.global_id??"");
  if(!supported.has(provider)||!permitsGateway(ctx.policy,provider)||input.environment!=="sandbox")return response({error:"Sandbox provider required"},403);
  const p=id?await loadGlobalProfile(e,ctx.tenant,id,provider,"sandbox"):null;
  if(provider==="sslcommerz"&&(!p||missingGlobalFields(provider,p.values).length))return response({error:"Save Sandbox credentials first"},400);
  const revision=p?.metadata.updatedAt??p?.metadata.createdAt??"no-global-profile";
  const key=reportKey(ctx.tenant,provider,id||"local");
  const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
  const previous=row?JSON.parse(row.value):null;
  if(op==="uniform-history")return response({report:previous?.revision===revision?previous.report:null});
  const rate=await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST(settings.value AS INTEGER)<=?").bind(key+":gate",String(Date.now()),Date.now()-5000).run();
  if(rate.meta.changes!==1)return response({error:"Please wait 5 seconds before retrying"},429);
  let report:unknown,checkoutUrl:string|undefined;
  if(provider==="sslcommerz"){
   if(!p)return response({error:"Save Sandbox credentials first"},400);
   if(op==="uniform-verify"&&(previous?.revision!==revision||previous.report?.status!=="checkout_pending"&&previous.report?.status!=="connection_verified"&&previous.report?.status!=="sandbox_payment_verified"))return response({error:"Start a sandbox session first"},400);
   const out=await sslProbe(e,ctx.tenant,"sandbox",p.values,op==="uniform-verify"?previous.report.reference:sslReference(),op==="uniform-verify"?"query":"create",new URL(r.url).origin);
   report=op==="uniform-verify"?{...out.report,steps:[...(previous.report as SslReport).steps.slice(0,9),...out.report.steps]}:out.report;
   checkoutUrl=out.checkoutUrl;
  }else{
   if(op==="uniform-verify")return response({error:"No remote sandbox adapter available"},409);
   const values=p?.values??{},missing=missingGlobalFields(provider,values);
   let dedicatedConfigured=false;
   const checks:Record<string,unknown>={configuredFields:Object.fromEntries(Object.keys(values).map(k=>[k,!!values[k]?.trim()])),missingRequiredFields:missing};
   if(provider==="BKASH_PAYBILL"){
    dedicatedConfigured=(await bkashV14SettingsStatus(e,ctx.tenant).catch(()=>({configured:false}))).configured;
    const fixture={UserName:"synthetic",Password:"fixture-only",keyValue:"fixture-only",CustomerNo:"SYNTHETIC"};
    // Exercise the actual parser with fabricated fields, without calling the public endpoint.
    checks.syntheticQueryContract=!!await parseV14Body(new Request("https://example.invalid/",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(fixture)}),"queryBill").catch(()=>null);
    checks.dedicatedReceiverConfigured=dedicatedConfigured;
   }
   if(provider==="merchant_webhook"){
    const settings=await suiteSettings(e);
    if(settings?.webhook_secret_cipher&&settings.webhook_secret_iv)dedicatedConfigured=!!await openSecret(e,ctx.tenant,"webhook",settings.webhook_secret_cipher,settings.webhook_secret_iv).catch(()=>null);
    checks.signingSecretConfigured=dedicatedConfigured;
    // Synthetic signing test: uses ephemeral key, never posts a delivery.
    const k=await crypto.subtle.generateKey({name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
    const bytes=new TextEncoder().encode("synthetic-webhook-fixture");
    const sig=await crypto.subtle.sign("HMAC",k,bytes);
    checks.syntheticSignatureValid=await crypto.subtle.verify("HMAC",k,sig,bytes);
    checks.tamperedSignatureRejected=!await crypto.subtle.verify("HMAC",k,sig,new TextEncoder().encode("tampered-fixture"));
   }
   const relay=await enabledRelayProfile(e,ctx.tenant,provider.toLowerCase(),"sandbox");
   report={provider,environment:"sandbox",kind:"local_synthetic_readiness",checkedAt:new Date().toISOString(),reference:sslReference(),status:"provider_verification_pending",configured:!missing.length||dedicatedConfigured,relayConfigured:!!relay,checks,externalApiCalled:false,settlement:"none",message:"Local contract/readiness only. No authenticated remote verification adapter is installed; no real payment or callback was sent."};
  }
  await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,JSON.stringify({revision,report})).run();
  return response({report,...(checkoutUrl?{checkoutUrl}:{})});
 }catch(error){if(error instanceof Response)return error;return response({error:"Sandbox report unavailable; no ERP settlement performed"},400);}
}
