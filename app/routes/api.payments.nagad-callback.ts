import type {LoaderFunctionArgs} from "react-router";
import {finishNagad} from "../lib/nagad-checkout.server";
import type {GlobalEnv} from "../lib/payment-global-profile.server";
export async function loader({request,context,params}:LoaderFunctionArgs){
 const headers={"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
 // Sandbox callback is informational only. It cannot settle or trust a
 // browser status. The authorized runner independently verifies the order.
 if(params.nonce==="sandbox")return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nagad Sandbox</title><main><h1>Return to Nagad Sandbox</h1><p>Checkout returned. Use Verify payment inside ERP to confirm the result.</p><a href="/payments?provider=nagad">Open Payments → Nagad</a></main></html>',{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}});
 try{
  const result=await finishNagad(context.cloudflare.env as GlobalEnv,new URL(request.url),params.nonce??"");
  // Never expose customer identity or provider tokens to an unauthenticated callback.
  if(result.settled)return new Response("Nagad payment verified and settled. Return to your Customer Portal to view your bill.",{headers});
  return new Response("Payment verification recorded; settlement requires review. Do not pay again.",{status:202,headers});
 }catch{return new Response("Payment not confirmed. Return to your Customer Portal or contact support before paying again.",{status:409,headers});}
}
