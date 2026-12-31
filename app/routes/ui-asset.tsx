import {saveBrandImage} from "../lib/brand-image.server";
import {readInvoiceBrand,invoiceBrandPermission} from "../lib/invoice-presentation";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {isPopLogo} from "../lib/pop-brand.server";
import {getStaffSession,hasPermission} from "../lib/auth.server";
import {published,requireUi,type UiEnv} from "../lib/ui-settings.server";
export async function action({request,context}:ActionFunctionArgs){
 const env=context.cloudflare.env as UiEnv,actor=await requireUi(env,request,"ui.brand.assets");
 if(Number(request.headers.get("content-length")||0)>3*1024*1024)throw new Response("Image too large",{status:413});
 const f=await request.formData(),file=f.get("file"),purpose=String(f.get("purpose"));
 const asset=await saveBrandImage(env,file,purpose,actor.staffId);
 return Response.json({asset},{status:201});
}
export async function loader({context,params,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as UiEnv,id=params.asset||"";
 if(!/^a[a-f0-9-]{36}$/.test(id))throw new Response("Not found",{status:404});
 const {config,revision}=await published(env.DB,env.CACHE);
 let allowed=[config.branding.loginLogoMode==="uploaded"?config.branding.loginLogoAsset:null,config.branding.logoAsset,config.branding.faviconAsset,config.branding.bannerAsset].includes(id);
 if(!allowed){
   const {installationTenant}=await import("../lib/installation-identity.server");
   const {billingAudience,resolvedTemplate}=await import("../lib/expired-portal-scope.server");
   const {getClientSession}=await import("../lib/client-auth.server");
   try{
     await installationTenant(env);
     const client=await getClientSession(env,request);
     const a=await billingAudience(env,client?.customerId??null);
     const {template}=await resolvedTemplate(env,a);
     allowed=[template.identity.logo,template.identity.favicon].includes("/ui-assets/"+id);
     // Scoped logos published for a proof-based public lookup are public image assets.
     if(!allowed)allowed=!!await env.DB.prepare("SELECT 1 FROM expired_portal_templates t JOIN expired_portal_templates m ON m.tenant_id=t.tenant_id AND m.scope='tenant' AND m.overrides_enabled=1 WHERE t.tenant_id=? AND t.enabled=1 AND t.branding_enabled=1 AND (json_extract(t.identity_json,'$.logo')=? OR json_extract(t.identity_json,'$.favicon')=?) LIMIT 1").bind(a.tenant,"/ui-assets/"+id,"/ui-assets/"+id).first();
   }catch{ /* Existing brand and document asset checks continue. */ }
 }
 if(!allowed){
   try{const {readMobileProfile}=await import("../lib/mobile-presentation.server");const {profile}=await readMobileProfile(env);allowed=[profile.logo,profile.splash].includes("/ui-assets/"+id)}catch{}
 }
 // A POP logo is printed on the receipts its clients open.
 if(!allowed)allowed=await isPopLogo(env.DB,id);
 let invoiceLogo=false;
 if(!allowed){
 const billingBrand=await readInvoiceBrand(env.DB);
 invoiceLogo=billingBrand.logoAsset===id;
 allowed=invoiceLogo&&(!revision||billingBrand.customPresentation?billingBrand.showLogo:!!config.documents.find(d=>d.kind==="invoice")?.showLogo);
 }
 if(!allowed){
 const actor=await getStaffSession(env,request);
 allowed=!!actor&&((invoiceLogo&&hasPermission(actor,invoiceBrandPermission))||hasPermission(actor,"ui.brand.assets")||config.documents.some(d=>d.showSignature&&d.signatureAsset===id&&hasPermission(actor,d.kind==="invoice"?"billing.view":"payments.view")));
 const token=new URL(request.url).searchParams.get("invoice");
 if(!allowed&&token&&/^[0-9a-f]{64}$/i.test(token)&&config.documents.some(d=>d.kind==="invoice"&&d.showSignature&&d.signatureAsset===id)){
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,"0")).join("");
 allowed=!!await env.DB.prepare("SELECT 1 FROM invoices WHERE archived_at IS NULL AND access_token_hash=? AND access_expires_at>CURRENT_TIMESTAMP").bind(hash).first();
 }}
 if(!allowed)throw new Response("Not found",{status:404});
 const meta=await env.DB.prepare("SELECT object_key,mime FROM erp_ui_assets WHERE asset_id=?").bind(id).first<{object_key:string;mime:string}>();
 const object=meta&&await env.BRAND_ASSETS.get(meta.object_key);
 if(!object||!meta)throw new Response("Not found",{status:404});
 return new Response(object.body,{headers:{"Content-Type":meta.mime,"X-Content-Type-Options":"nosniff","Cache-Control":"private,no-store"}});
}
