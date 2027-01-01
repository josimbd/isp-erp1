/** Small page shown after a provider callback. It shows the result and sends
 * the browser back to a fixed, same-origin ERP page after a short pause.
 * The path comes only from this allowlist, never from the request. */
export const PAYMENT_RETURN_PATHS={customer:"/client",staff:"/settings/payments/bkash-v2"} as const;
export type PaymentReturnTarget=keyof typeof PAYMENT_RETURN_PATHS;
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
export function paymentReturnPage(message:string,target:PaymentReturnTarget,status=200,seconds=3){
 const path=PAYMENT_RETURN_PATHS[target];
 const label=target==="customer"?"Back to Customer Portal":"Back to bKash settings";
 const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="'+seconds+';url='+path+'"><title>Payment</title><style>body{margin:0;background:#F4F7FB;color:#1f1533;font:16px/1.5 system-ui,sans-serif}main{max-width:420px;margin:12vh auto;padding:24px;background:#fff;border-radius:12px;box-shadow:0 4px 18px rgba(91,27,107,.12);text-align:center}a{display:inline-block;margin-top:12px;padding:10px 18px;border-radius:10px;background:#5B1B6B;color:#fff;text-decoration:none;box-shadow:0 3px 0 #3d1148}</style></head><body><main><p role="status">'+esc(message)+'</p><p>Returning in '+seconds+' seconds.</p><a href="'+path+'">'+label+'</a></main></body></html>';
 return new Response(html,{status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}});
}
