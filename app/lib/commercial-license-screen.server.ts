import { normalizeLicenseDomain, publisher, website } from "./commercial-license-config.server";
import { requestLanguage } from "./language-preference";

const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// Both languages are in the page, so the reader can switch without a request.
// The countdown keeps its space when it stops: a page that moves mid-click loses the click.
const both = (en: string, bn: string) => `<span lang="en">${en}</span><span lang="bn">${bn}</span>`;

// Render before the normal ERP shell. The key is never sent in a URL or
// stored by the browser, and the destination never receives a referrer.
export function lockedPage(request?: Request): Response {
  const nonce = crypto.randomUUID().replaceAll("-","");
  const destination = new URL("/",website).href;
  if (!/^https:\/\/[a-z0-9.-]+\/$/.test(destination)) throw Error("Invalid licensing site");
  const language = requestLanguage(request?.headers.get("Cookie") ?? null);
  const domain = request ? normalizeLicenseDomain(new URL(request.url).hostname) : null;
  const name = escape(publisher);
  const html = `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">
<title>${language === "bn" ? "লাইসেন্স চালু করতে হবে" : "Activation Required"} · ${name}</title>
<noscript><meta http-equiv="refresh" content="12;url=${destination}"></noscript>
<style nonce="${nonce}">
:root{color-scheme:light dark;--plum:#5b1b6b;--cyan:#0088cc;--page:#f4f7fb;--card:#fff;--ink:#16263d;--soft:#4b5f78;--line:#d3dfeb;--tint:#f1f8fc;--link:#00699c;--bad:#ac203a;--edge:#3c1148;--band:linear-gradient(115deg,var(--plum),#2957a0 60%,#0070a7)}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,"Noto Sans Bengali",sans-serif;min-height:100svh;display:grid;place-items:center;padding:16px}
main{width:min(100%,460px);min-width:0;background:var(--card);border:1px solid var(--line);border-radius:18px;overflow:hidden;box-shadow:0 18px 44px -26px var(--plum)}
header{display:flex;align-items:center;gap:10px;padding:14px clamp(16px,5vw,26px);background:var(--band);color:#fff;font-weight:700}
svg{width:34px;flex:none;padding:7px;background:#ffffff29;border-radius:10px}header span{flex:1;min-width:0}header span span{flex:none}
#language{flex:none;min-height:34px;padding:4px 14px;border:0;border-radius:9px;background:#fff;color:var(--plum);font:inherit;font-size:14px;cursor:pointer;box-shadow:0 3px 0 #b9cfe0}#language:active{transform:translateY(2px);box-shadow:0 1px 0 #b9cfe0}
section{display:grid;gap:14px;padding:clamp(18px,5vw,26px)}
.state{justify-self:start;margin:0;padding:3px 12px;border-radius:99px;background:#f6e9fa;color:var(--plum);font-size:14px;font-weight:700}
h1{margin:0;font-size:clamp(23px,6.4vw,28px);line-height:1.25}
p{margin:0;font-size:15px;color:var(--soft)}
#domain{padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--tint);color:var(--ink);font-weight:650;overflow-wrap:anywhere}
form{display:grid;gap:9px;min-width:0}label{font-weight:650;font-size:15px}
input{font:inherit;min-width:0;width:100%;min-height:46px;padding:10px 13px;border:1px solid #9fb6ca;border-radius:10px;background:var(--card);color:inherit}
form button{min-height:48px;padding:10px 16px;border:0;border-radius:11px;background:var(--band);color:#fff;font:inherit;font-weight:700;cursor:pointer;margin-bottom:4px;box-shadow:inset 0 1px #ffffff66,0 4px 0 var(--edge),0 10px 18px -8px var(--plum)}
form button:hover{filter:brightness(1.07)}form button:active{transform:translateY(3px);box-shadow:inset 0 1px #ffffff40,0 1px 0 var(--edge)}
button:disabled{opacity:.7;cursor:progress}
:focus-visible{outline:3px solid var(--cyan);outline-offset:2px}#language:focus-visible{outline-color:#fff}
.safe{padding-inline-start:12px;border-inline-start:3px solid var(--cyan)}
a{color:var(--link);text-underline-offset:3px}#error{color:var(--bad)}#error:empty{display:none}.done{visibility:hidden}
html[lang=en] main [lang=bn],html[lang=bn] main [lang=en]{display:none}
@media(prefers-color-scheme:dark){:root{--page:#0b1625;--card:#132134;--ink:#e6f0fb;--soft:#b9cbde;--line:#33485f;--tint:#0f1c2d;--link:#76d3ff;--bad:#ff9caa}.state{background:#3a2145;color:#f0c9fb}input{border-color:#5c7690}}
</style></head><body><main>
<header><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="3"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14.5v2.5"/></svg><span>${name}</span>
<button type="button" id="language">${both("বাংলা","English")}</button></header>
<section>
<p class="state">${both("Unlicensed Domain","লাইসেন্সবিহীন ডোমেইন")}</p>
<h1>${both("Activation Required","লাইসেন্স চালু করতে হবে")}</h1>
${domain ? `<p id="domain"><bdi>${domain}</bdi></p>` : ""}
<p>${both(`No active license was found for this domain. It may be new, expired or suspended. Enter the license key you received from ${name}.`,
  `এই ডোমেইনে চালু কোনো লাইসেন্স পাওয়া যায়নি। লাইসেন্সটি নতুন, মেয়াদ শেষ অথবা স্থগিত হতে পারে। ${name} থেকে পাওয়া লাইসেন্স কী দিন।`)}</p>
<form method="post" autocomplete="off"><label for="key">${both("Enter License Key","লাইসেন্স কী লিখুন")}</label>
<input type="password" id="key" placeholder="JOS-…" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" required>
<p id="error" role="alert"></p><button type="submit">${both("Activate","চালু করুন")}</button></form>
<p class="safe">${both("Your data is safe. Nothing is deleted, and it opens again after activation.",
  "আপনার ডাটা নিরাপদ আছে। কিছুই মুছবে না, লাইসেন্স চালু হলে আগের সবকিছু পাবেন।")}</p>
<p id="hint">${both("Redirecting in <b>12</b> seconds. Select the key field to stay here.",
  "<b>12</b> সেকেন্ড পরে ওয়েবসাইটে যাবে। এখানে থাকতে লাইসেন্স কী-র ঘরে চাপ দিন।")}</p>
<p><a href="${destination}" rel="noreferrer">${both(`Visit ${name} ↗`,`${name}-এর ওয়েবসাইট ↗`)}</a></p>
</section></main><script nonce="${nonce}">
const root=document.documentElement,form=document.querySelector('form'),input=document.querySelector('#key'),button=form.querySelector('button'),
  error=document.querySelector('#error'),hint=document.querySelector('#hint'),label=button.innerHTML,say=(en,bn)=>root.lang==='bn'?bn:en;
let remaining=12;
const timer=setInterval(()=>{remaining--;for(const b of hint.querySelectorAll('b'))b.textContent=String(remaining);if(!remaining){clearInterval(timer);location.replace('${destination}')}},1000);
function pause(){clearInterval(timer);hint.className='done'}
document.querySelector('#language').addEventListener('click',()=>{pause();error.textContent='';root.lang=say('bn','en')});
document.addEventListener('focusin',pause);form.addEventListener('input',pause);
form.addEventListener('submit',async event=>{
 event.preventDefault();pause();if(button.disabled)return;
 const licenseKey=input.value.trim();if(!licenseKey)return;
 button.disabled=true;error.textContent='';button.textContent=say('Activating…','চালু হচ্ছে…');
 const down=()=>say('Verification unavailable. Try again shortly.','এখন যাচাই করা যাচ্ছে না। একটু পরে আবার চেষ্টা করুন।');
 try{
  const res=await fetch('/api/license/activate',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({licenseKey}),credentials:'omit',cache:'no-store',redirect:'error'});
  if(res.ok&&(await res.json()).success===true){input.value='';location.replace('/');return}
  error.textContent=res.status===403?say('License invalid, expired or suspended. Check your key and domain.','লাইসেন্সটি সঠিক নয়, মেয়াদ শেষ অথবা স্থগিত। কী এবং ডোমেইন মিলিয়ে দেখুন।'):down();
 }catch{error.textContent=down()}
 button.disabled=false;button.innerHTML=label;input.focus();
});
</script></body></html>`;
  return new Response(html,{status:403,headers:{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store",
    "X-ERP-License":"locked","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",
    "Content-Security-Policy":`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`
  }});
}
