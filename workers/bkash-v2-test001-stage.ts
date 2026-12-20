// Dedicated, password-protected manual UAT Worker. It NEVER runs the ERP production
// Worker, scheduler, router, PayBill, Nagad, or shared Customer Portal routes.
import {stageScope,STAGE_TENANT,type StageEnv} from "../app/lib/bkash-v2-stage-policy.server";
import {profileEnv,saveCredentials,configuredProfiles} from "../app/lib/bkash-v2-vault.server";
import {cfg,one,all,run,clock,minor,money,ident,gateway,providerOK,providerError,sanitized,getV2Token,V2Error} from "../app/lib/bkash-v2-token.server";
import {launchCheckout,callback,query,find,display,refund,refundStatus} from "../app/lib/bkash-v2.server";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY"};
const json=(x:unknown,status=200)=>Response.json(x,{status,headers});
const enc=new TextEncoder();
const hex=(v:ArrayBuffer|Uint8Array)=>Array.from(new Uint8Array(v),x=>x.toString(16).padStart(2,"0")).join("");
const bytes=(s:string)=>Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16));
async function sessionKey(e:StageEnv){if(!e.BKASH_V2_STAGE_ACCESS_KEY||e.BKASH_V2_STAGE_ACCESS_KEY.length<32)throw new V2Error("ACCESS_KEY_REQUIRED",503);return crypto.subtle.importKey("raw",enc.encode(e.BKASH_V2_STAGE_ACCESS_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);}
async function session(e:StageEnv,r:Request){
 const token=r.headers.get("Cookie")?.match(/(?:^|;\s*)bkash_v2_stage=([0-9]+\.[a-f0-9]{32}\.[a-f0-9]{64})(?:;|$)/)?.[1];
 if(!token)return false;const [exp,nonce,mac]=token.split(".");
 if(Number(exp)<clock()||Number(exp)>clock()+12*3600000)return false;
 return crypto.subtle.verify("HMAC",await sessionKey(e),bytes(mac),enc.encode(exp+"."+nonce));
}
async function login(e:StageEnv,r:Request){
 const f=await r.formData(),password=String(f.get("password")||"");
 if(password.length>256)return new Response("Invalid access key",{status:403,headers});
 const k=await sessionKey(e),given=await crypto.subtle.sign("HMAC",k,enc.encode(password));
 if(!await crypto.subtle.verify("HMAC",k,given,enc.encode(e.BKASH_V2_STAGE_ACCESS_KEY!)))return new Response("Invalid access key",{status:403,headers});
 const value=(clock()+12*3600000)+"."+hex(crypto.getRandomValues(new Uint8Array(16))),mac=hex(await crypto.subtle.sign("HMAC",k,enc.encode(value)));
 return new Response(null,{status:303,headers:{...headers,Location:"/","Set-Cookie":"bkash_v2_stage="+value+"."+mac+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200"}});
}
const html=(body:string)=>new Response(body,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
const style='<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px system-ui,sans-serif;background:#f5f7fa;color:#172334;margin:0}main{max-width:970px;margin:auto;padding:20px}header{background:#14314c;color:white;padding:17px 20px}h1{font-size:21px;margin:0}h2{font-size:17px;margin:0 0 12px}.card{background:white;border:1px solid #d9e0e9;border-radius:12px;padding:16px;margin:12px 0}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}label{display:block;margin-bottom:8px}input,select,button{border:1px solid #b5c2d1;border-radius:8px;padding:10px;font:inherit;box-sizing:border-box}input,select{max-width:100%;background:white}button{cursor:pointer;background:#e9eef4;color:#172334}button.primary{background:#b51753;color:white;border-color:#b51753}button:disabled{opacity:.5;cursor:not-allowed}.pill{border-radius:20px;padding:5px 10px;background:#fce6ef;color:#9c1241}.muted{color:#52657a;font-size:13px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f4f7;padding:12px;border-radius:8px;max-height:420px;overflow:auto}#feedback{font-weight:600;color:#9c1241}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #d9e0e9;text-align:left}th{color:white;background:#1e293b}@media(max-width:540px){main{padding:10px}input,select{width:100%}button{flex-grow:1}td,th{font-size:12px}}@media print{header,button,.noprint{display:none}.card{border:0}}</style>';
const shell=(content:string)=>'<!doctype html><html lang="bn"><head><meta charset="utf-8"><title>JupiterBD · bKash V2 Sandbox</title>'+style+'</head><body><header><h1>JupiterBD ERP · bKash Tokenized Checkout V2</h1></header><main>'+content+'</main></body></html>';
const loginPage=()=>html(shell('<section class="card"><h2>Sandbox owner access</h2><p class="muted">TEST-001 only · Production disconnected</p><form action="/login" method="post"><label>Staging access key <input type="password" name="password" autocomplete="current-password" required></label><button class="primary">Sign in</button></form></section>'));
const page=()=>html(shell(`<div class="row"><span class="pill">SANDBOX · TEST-001 ONLY</span><span id="health">Loading…</span></div>
<section class="card"><h2>Settings → Payments → bKash → Tokenized Checkout V2</h2><div class="row"><button id="master" onclick="toggle()">Master OFF</button><select id="mode" onchange="modeChanged()"><option value="sandbox">Sandbox</option><option value="live" disabled>Live / Production (Locked)</option></select><button onclick="call('connection')">Test Connection</button></div><p class="muted">OFF নতুন checkout আটকায়; আগে শুরু হওয়া payment-এর verification চলবে। Preview-তে Live বন্ধ।</p>
<details><summary>Sandbox Credentials <span id="configured"></span></summary><form id="credentials" onsubmit="save(event)"><p class="muted">চারটি নতুন মান লিখে সেভ করুন। আগে সেভ করা secret আর browser-এ ফেরত আসে না।</p><label>Username <input name="username" type="password" required autocomplete="off"></label><label>Password <input name="password" type="password" required autocomplete="new-password"></label><label>App Key <input name="appKey" type="password" required autocomplete="off"></label><label>App Secret <input name="appSecret" type="password" required autocomplete="off"></label><div class="row"><button type="button" onclick="reveal()">Show / Hide typed values</button><button class="primary" type="submit">Save encrypted credentials</button></div></form></details>
<details><summary>Live / Production Credentials — locked</summary><p>Production credentials এই isolated Sandbox-এ সেভ করা যায় না। Production onboarding ও owner-approved release-এর পর আলাদা Production vault ব্যবহার করুন।</p></details></section>
<section class="card"><h2>Customer Code ও Invoice</h2><div class="row"><input id="code" value="TEST-001" aria-label="Customer code"><button onclick="loadCustomer()">Search Customer</button></div><p id="customer"></p><label>Invoice <select id="invoice"></select></label><div class="row"><button class="primary" onclick="pay()" id="pay">Pay with bKash</button><button onclick="loadCustomer()">Refresh Paid Status</button><button onclick="newInvoice()">New test invoice ৳10</button></div><p class="muted">New invoice শুধু Preview DB-র TEST-001-এর জন্য। আসল গ্রাহক, MikroTik বা live settlement নেই।</p><div id="orders"></div></section>
<section class="card"><h2>Transaction ও Receipt</h2><label>Merchant invoice number <input id="order"></label><label>trxID <input id="trx"></label><div class="row"><button onclick="call('query',{merchantInvoiceNumber:val('order')}).then(loadCustomer)">Query Payment</button><button onclick="call('search',{trxId:val('trx')})">Search Transaction</button><button onclick="receipt()">View / Print Receipt</button></div><pre id="receipt"></pre><details><summary>Sandbox Refund</summary><p class="muted">Only the verified TEST-001 payment can be refunded. Sandbox refund history is separate; the original ERP receipt is retained as test evidence, not a current net-balance statement.</p><label>Refund amount (BDT) <input id="refundAmount" value="10.00"></label><label>Unique refund approval ID <input id="refundId"></label><div class="row"><button onclick="el('refundId').value=crypto.randomUUID()">New refund ID</button><button onclick="testRefund()">Refund test payment</button><button onclick="call('refund-status',{merchantInvoiceNumber:val('order'),approvalId:val('refundId')})">Refund Status</button></div></details></section>
<section class="card"><h2>S-3 API Request / Response Evidence</h2><div class="row"><button onclick="call('logs')">Load API Logs</button><button onclick="navigator.clipboard.writeText(document.getElementById('output').textContent).catch(()=>status('Select JSON and copy manually'))">Copy JSON</button><button onclick="download()">Download JSON</button></div><p id="feedback" role="status"></p><pre id="output"></pre></section><form action="/logout" method="post"><button>Sign out</button></form>
<script>
let enabled=false;const el=id=>document.getElementById(id),val=id=>el(id).value,status=s=>el('feedback').textContent=s;
async function call(op,b={},quiet=false){try{const r=await fetch('/api/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),d=await r.json();if(!quiet)el('output').textContent=JSON.stringify(d,null,2);if(!r.ok){status(d.errorMessageEn||d.error||'Request failed');return null}status('OK');return d}catch(e){status('Result unknown. Check history before retrying.');return null}}
async function load(){const d=await call('state',{},true);if(!d)return;enabled=d.enabled;el('master').textContent='Master '+(enabled?'ON':'OFF');el('pay').disabled=!enabled;el('health').textContent='Preview database verified';el('configured').textContent=d.configured?' · Configured':' · Missing';await loadCustomer()}
async function toggle(){const d=await call('master',{enabled:!enabled});if(d)await load()}
function modeChanged(){el('mode').value='sandbox';status('Production disabled in this preview')}
function reveal(){for(const i of el('credentials').querySelectorAll('input'))i.type=i.type==='password'?'text':'password'}
async function save(ev){ev.preventDefault();const d=await call('credentials',Object.fromEntries(new FormData(ev.target)));if(d){ev.target.reset();await load()}}
async function loadCustomer(){const d=await call('customer',{customerCode:val('code')},true);if(!d)return;el('customer').textContent=d.customer.client_code+' · '+d.customer.name+' · Expiry: '+(d.customer.expire_date||'—');const s=el('invoice'),old=s.value;s.replaceChildren();for(const i of d.invoices){const o=new Option(i.invoice_number+' · ৳'+i.amount.toFixed(2)+' · '+i.status,i.id);o.disabled=i.status==='paid'||i.reserved===1;if(i.reserved===1)o.textContent+=' · existing checkout';s.append(o)}if([...s.options].some(o=>o.value===old&&!o.disabled))s.value=old;const list=el('orders');list.replaceChildren();for(const o of d.orders){const p=document.createElement('p');const b=document.createElement('button');b.textContent=o.order+' · '+o.status;b.onclick=()=>{el('order').value=o.order;el('trx').value=o.trx_id||'';if(o.status==='settled')receipt()};p.append(b);list.append(p)}}
async function pay(){if(!val('invoice')){status('Select an unpaid invoice');return}el('pay').disabled=true;const d=await call('create',{customerCode:val('code'),invoiceId:Number(val('invoice'))});el('pay').disabled=!enabled;if(d){el('order').value=d.merchantInvoiceNumber;if(d.checkoutUrl)location.assign(d.checkoutUrl);else status('Existing order: '+d.status+' — do not pay twice')}}
async function newInvoice(){if(confirm('Create one ৳10 TEST-001 invoice in Preview only?')){const d=await call('new-invoice');if(d)await loadCustomer()}}
async function receipt(){const d=await call('receipt',{merchantInvoiceNumber:val('order')});if(d){el('receipt').textContent='SANDBOX RECEIPT — NOT REAL MONEY\\n'+JSON.stringify(d,null,2);}}
async function testRefund(){if(!val('refundId')||!val('order')){status('Select a settled test transaction and generate a refund ID');return}if(confirm('Refund this verified Sandbox payment only?'))await call('refund',{merchantInvoiceNumber:val('order'),approvalId:val('refundId'),amount:val('refundAmount')})}
function download(){const u=URL.createObjectURL(new Blob([el('output').textContent],{type:'application/json'})),a=document.createElement('a');a.href=u;a.download='JupiterBD-bKash-V2-Sandbox-evidence.json';a.click();URL.revokeObjectURL(u)}
load();
</script>`));

export default {async fetch(r:Request,base:StageEnv):Promise<Response>{
 try{
  const url=new URL(r.url);
  if(url.origin!==base.BKASH_V2_CALLBACK_ORIGIN)throw new V2Error("PREVIEW_ORIGIN_MISMATCH",403);
  const stage=await stageScope(base);
  if(url.pathname==="/health"&&r.method==="GET")return json({ready:true,mode:"sandbox",customer:"TEST-001",production:false});
  if(r.method==="POST"&&r.headers.get("Origin")!==url.origin)throw new V2Error("SAME_ORIGIN_REQUIRED",403);
  if(url.pathname==="/login"&&r.method==="POST")return await login(base,r);
  if(url.pathname==="/logout"&&r.method==="POST")return new Response(null,{status:303,headers:{...headers,Location:"/","Set-Cookie":"bkash_v2_stage=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"}});
  const callbackMatch=/^\/api\/payments\/bkash-v2\/callback\/([a-f0-9]{64})$/.exec(url.pathname);
  if(callbackMatch&&r.method==="GET"){
   const e=await profileEnv(base,STAGE_TENANT,"sandbox");
   const resp=await callback(e,r,STAGE_TENANT,callbackMatch[1]);
   const message=await resp.text();return html(shell('<section class="card"><h2>Sandbox payment result</h2><p>'+ (message.startsWith("Payment verified")?"Payment verified. TEST-001 bill settled.":"Payment pending verification or review. Do not pay again.")+'</p><a href="/">Return to Sandbox settings and receipt</a></section>'));
  }
  if(!await session(base,r))return r.method==="GET"?loginPage():json({error:"SIGN_IN_REQUIRED"},401);
  if(r.method==="GET"&&url.pathname==="/")return page();
  const m=/^\/api\/([a-z-]+)$/.exec(url.pathname);if(r.method!=="POST"||!m)throw new V2Error("NOT_FOUND",404);
  const raw=await r.text();if(raw.length>8192)throw new V2Error("REQUEST_TOO_LARGE",413);const b=JSON.parse(raw) as Record<string,unknown>;
  const op=m[1];
  if(op==="state")return json({enabled:stage.enabled===1,configured:(await configuredProfiles(base,STAGE_TENANT)).sandbox.configured,environment:"sandbox",liveLocked:true});
  if(op==="master"){await run(base,"UPDATE bkash_v2_stage_control SET enabled=? WHERE stage_id=?",b.enabled===true?1:0,stage.stage_id);return json({enabled:b.enabled===true});}
  if(op==="credentials"){if(stage.enabled)throw new V2Error("TURN_MASTER_OFF_BEFORE_CREDENTIAL_CHANGE",409);return json(await saveCredentials(base,STAGE_TENANT,"sandbox",b));}
  if(op==="customer"){
   if(b.customerCode!=="TEST-001")throw new V2Error("TEST_001_ONLY",403);
   const c=await one(base,"SELECT client_code,name,expire_date FROM customers WHERE id=? AND client_code='TEST-001' COLLATE BINARY",stage.customer_id);
   const invoices=await all(base,"SELECT id,invoice_number,amount,status,paid_date,EXISTS(SELECT 1 FROM bkash_v2_stage_orders o WHERE o.invoice_id=invoices.id) AS reserved FROM invoices WHERE customer_id=? AND archived_at IS NULL ORDER BY id DESC LIMIT 50",stage.customer_id);
   const orders=await all(base,"SELECT t.merchant_invoice_number AS 'order',t.status,t.trx_id,t.external_code FROM bkash_v2_transactions t JOIN bkash_v2_stage_orders o ON o.merchant_invoice_number=t.merchant_invoice_number WHERE o.stage_id=? ORDER BY t.created_at_ms DESC LIMIT 30",stage.stage_id);
   return json({customer:c,invoices,orders});
  }
  if(op==="new-invoice"){
   const outstanding=await one(base,"SELECT 1 FROM invoices WHERE customer_id=? AND archived_at IS NULL AND status IN('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM bkash_v2_stage_orders o WHERE o.invoice_id=invoices.id) LIMIT 1",stage.customer_id);
   if(outstanding)throw new V2Error("USE_EXISTING_UNPAID_TEST_INVOICE",409);
   const n="UAT-"+crypto.randomUUID();const added=await run(base,"INSERT INTO invoices(invoice_number,customer_id,package_id,amount,status,due_amount,notes) SELECT ?,s.customer_id,s.package_id,10,'unpaid',10,'Sandbox TEST-001 only' FROM bkash_v2_stage_control s JOIN customers c ON c.id=s.customer_id WHERE s.stage_id=? AND c.client_code='TEST-001' COLLATE BINARY AND NOT EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=s.customer_id AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM bkash_v2_stage_orders o WHERE o.invoice_id=i.id)) AND (SELECT count(*) FROM invoices i WHERE i.customer_id=s.customer_id)<50",n,stage.stage_id);if(added.meta.changes!==1)throw new V2Error("TEST_INVOICE_LIMIT_OR_EXISTING_UNPAID",409);return json({invoiceNumber:n});
  }
  if(op==="logs"){
   const rows=await all<{operation:string;request_json:string;response_json:string;http_status:number;duration_ms:number;created_at_ms:number}>(base,"SELECT operation,request_json,response_json,http_status,duration_ms,created_at_ms FROM bkash_v2_api_logs WHERE tenant_id=? ORDER BY id DESC LIMIT 100",STAGE_TENANT);return json(rows.map(x=>({operation:x.operation,request:JSON.parse(x.request_json),response:JSON.parse(x.response_json),httpStatus:x.http_status,durationMs:x.duration_ms,createdAt:new Date(x.created_at_ms).toISOString()})));
  }
  if(op==="receipt"){
   const row=await one(base,"SELECT i.invoice_number,c.client_code,p.id AS receipt_number,p.amount,p.reference AS trx_id,p.approved_at AS payment_date,i.status,c.expire_date,s.verification_source AS verification FROM bkash_v2_stage_orders o JOIN bkash_v2_transactions t ON t.merchant_invoice_number=o.merchant_invoice_number JOIN invoices i ON i.id=o.invoice_id AND i.customer_id=o.customer_id JOIN customers c ON c.id=o.customer_id JOIN payment_settlements s ON s.invoice_id=i.id AND s.customer_id=c.id AND s.transaction_id=t.trx_id AND s.verification_source='provider-server-verify:bkash-v2-preview' JOIN payments p ON p.id=s.payment_id AND p.payment_status='completed' WHERE o.stage_id=? AND o.merchant_invoice_number=? AND c.client_code='TEST-001' COLLATE BINARY AND t.status='settled'",stage.stage_id,ident(b.merchantInvoiceNumber));
   if(!row)throw new V2Error("VERIFIED_RECEIPT_NOT_FOUND",404);return json({sandbox:true,receipt:row});
  }
  const e=await profileEnv(base,STAGE_TENANT,"sandbox");cfg(e);
  if(op==="transport"){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);try{const response=await fetch(cfg(e).base+"/auth/grant-token",{method:"HEAD",redirect:"manual",signal:controller.signal});return json({httpsReachable:true,httpStatus:response.status,note:"HEAD only, no Grant POST or credentials"});}catch(x){return json({httpsReachable:false,...providerError(e,{externalCode:"V2_TRANSPORT_ERROR",errorMessageEn:x instanceof Error?x.name+": "+x.message:"Connection failed"})},502);}finally{clearTimeout(timer);}}
  if(op==="connection"){await getV2Token(e,STAGE_TENANT);return json({connected:true,token:"cached or freshly verified; not exposed"});}
  if(op==="create"){
   if(!stage.enabled||b.customerCode!=="TEST-001")throw new V2Error("TEST_001_OR_MASTER_OFF",403);
   const id=Number(b.invoiceId);if(!Number.isSafeInteger(id)||id<1)throw new V2Error("INVALID_INVOICE");
   const invoice=await one<{id:number;invoice_number:string;due:number}>(e,"SELECT i.id,i.invoice_number,ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND c.client_code='TEST-001' COLLATE BINARY AND i.status IN('unpaid','partial','overdue') AND i.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending')",id,stage.customer_id);
   if(!invoice||!Number.isSafeInteger(invoice.due)||invoice.due<100||invoice.due>10000)throw new V2Error("TEST_INVOICE_NOT_PAYABLE",409);
   await getV2Token(e,STAGE_TENANT); // reject bad credentials before reserving any invoice
   return json(await launchCheckout(e,STAGE_TENANT,{customerId:null,invoiceId:null,merchantId:null,sandboxInvoice:"ERP-"+invoice.id,amount:invoice.due},{stage,invoiceId:invoice.id}));
  }
  if(op==="query"){const p=await find(e,STAGE_TENANT,"sandbox",ident(b.merchantInvoiceNumber));await query(e,p);return json(display(await find(e,STAGE_TENANT,"sandbox",p.merchant_invoice_number)));}
  if(op==="search"){const trx=ident(b.trxId);if(!await one(e,"SELECT 1 FROM bkash_v2_transactions t JOIN bkash_v2_stage_orders o ON o.merchant_invoice_number=t.merchant_invoice_number WHERE o.stage_id=? AND t.trx_id=?",stage.stage_id,trx))throw new V2Error("TRANSACTION_NOT_OWNED",404);const d=await gateway(e,STAGE_TENANT,"search",{trxId:trx});if(!providerOK(d))throw new V2Error("GATEWAY_REJECTED",502,providerError(e,d));return json(sanitized(d));}
  if(op==="refund"||op==="refund-status"){
   const p=await find(e,STAGE_TENANT,"sandbox",ident(b.merchantInvoiceNumber));
   if(!await one(e,"SELECT 1 FROM bkash_v2_stage_orders o JOIN customers c ON c.id=o.customer_id WHERE o.stage_id=? AND o.merchant_invoice_number=? AND o.customer_id=? AND c.client_code='TEST-001' COLLATE BINARY",stage.stage_id,p.merchant_invoice_number,stage.customer_id))throw new V2Error("PREVIEW_ORDER_MISMATCH",403);
   if(op==="refund")return json(await refund(e,p,b));
   const f=await one<Parameters<typeof refundStatus>[2]>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=? AND merchant_invoice_number=?",ident(b.approvalId),p.merchant_invoice_number);
   if(!f)throw new V2Error("REFUND_NOT_FOUND",404);
   const providerVerified=await refundStatus(e,p,f);
   return json({providerVerified,refund:await one(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=? AND merchant_invoice_number=?",f.approval_id,p.merchant_invoice_number)});
  }
  throw new V2Error("NOT_FOUND",404);
 }catch(x){return x instanceof V2Error?json({error:x.code,externalCode:x.detail?.externalCode??x.code,errorMessageEn:x.detail?.errorMessageEn??x.code},x.status):json({error:"PREVIEW_REVIEW_REQUIRED",errorMessageEn:"Operation unavailable or result unknown. Check history before retrying."},409);}
}};
