import {checkoutUrl,digest,gateway,ident,minor,money,providerOK,type V2Env} from "../../bkash-v2-token.server";
import type {Gateway} from "./types";

export type BkashEnv={DB:D1Database;ERP_INSTALL_ORIGIN?:string;SMS_VAULT_ROOT_KEY?:string;
 JOSLINK_BKASH_MODE?:string;JOSLINK_BKASH_BASE_URL?:string;JOSLINK_BKASH_APP_KEY?:string;JOSLINK_BKASH_APP_SECRET?:string;JOSLINK_BKASH_USERNAME?:string;JOSLINK_BKASH_PASSWORD?:string;
 JOSLINK_BKASH_AUTH_STYLE?:string;JOSLINK_BKASH_CHECKOUT_HOSTS?:string};
// The name the shared bKash client keeps its token and logs under.
const account="joslink-software";

export const bkash:Gateway<V2Env>={
 key:"bkash",name:"bKash",
 /** The shared bKash client, given JOSLink's own merchant settings and nothing else's. */
 async client(given){
  const env=given as BkashEnv;
  const mode=env.JOSLINK_BKASH_MODE,base=env.JOSLINK_BKASH_BASE_URL,root=env.SMS_VAULT_ROOT_KEY,origin=env.ERP_INSTALL_ORIGIN;
  if(mode!=="sandbox"&&mode!=="live"||!base||!root||!origin||!env.JOSLINK_BKASH_APP_KEY||!env.JOSLINK_BKASH_APP_SECRET||!env.JOSLINK_BKASH_USERNAME||!env.JOSLINK_BKASH_PASSWORD)return null;
  let host="";try{host=new URL(base).hostname;}catch{return null;}
  return {DB:env.DB,BKASH_V2_ENABLED:"true",BKASH_V2_ENVIRONMENT:mode,BKASH_V2_BASE_URL:base,BKASH_V2_API_HOST:host,BKASH_V2_CALLBACK_ORIGIN:origin,
   BKASH_V2_APP_KEY:env.JOSLINK_BKASH_APP_KEY,BKASH_V2_APP_SECRET:env.JOSLINK_BKASH_APP_SECRET,BKASH_V2_USERNAME:env.JOSLINK_BKASH_USERNAME,BKASH_V2_PASSWORD:env.JOSLINK_BKASH_PASSWORD,
   BKASH_V2_TOKEN_ENCRYPTION_KEY:await digest("joslink-bkash-token/v1\n"+root),BKASH_V2_AUTH_STYLE:env.JOSLINK_BKASH_AUTH_STYLE??"raw",
   BKASH_V2_CHECKOUT_HOSTS:env.JOSLINK_BKASH_CHECKOUT_HOSTS??(mode==="live"?"*.bka.sh,*.bkash.com":"sandbox.payment.bkash.com,sandbox.bka.sh")} as unknown as V2Env;
 },
 async start(client,order,callbackURL){
  const d=await gateway(client,account,"create",{mode:"0011",payerReference:order.id,callbackURL,amount:money(order.amountMinor),currency:"BDT",intent:"sale",merchantInvoiceNumber:order.id});
  const paymentId=ident(d.paymentId),signature=d.signature;
  if(!providerOK(d)||typeof signature!=="string"||!signature||signature.length>512||d.merchantInvoiceNumber!==order.id||minor(d.amount)!==order.amountMinor||d.currency!=="BDT"||d.transactionStatus!=="Initiated")throw Error("Unexpected answer");
  return {paymentId,checkoutUrl:checkoutUrl(client,d.bKashURL??d.bkashURL),signatureHash:await digest(signature)};
 },
 async returned(url,order){
  const signature=url.searchParams.get("signature");
  if(!signature||await digest(signature)!==order.signature_hash||url.searchParams.get("paymentID")!==order.payment_id)return null;
  return url.searchParams.get("status")==="success"?"claimed":"not-paid";
 },
 async paid(client,order,first){
  const d=await gateway(client,account,first?"execute":"query",{paymentId:order.payment_id});
  if(!providerOK(d)||d.transactionStatus!=="Completed"||d.paymentId!==order.payment_id||(d.merchantInvoiceNumber??d.merchantInvoice)!==order.order_id||minor(d.amount)!==order.amount_minor||d.currency!=="BDT"||d.intent!=="sale")return null;
  return ident(d.trxId);
 }
};
