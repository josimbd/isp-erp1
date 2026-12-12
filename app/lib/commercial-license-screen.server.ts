import { website } from "./commercial-license-config.server";

// Render before the normal ERP shell. The key is never sent in a URL or
// stored by the browser, and the destination never receives a referrer.
export function lockedPage(): Response {
  const nonce = crypto.randomUUID().replaceAll("-","");
  const destination = new URL("/",website).href;
  if (!/^https:\/\/[a-z0-9.-]+\/$/.test(destination)) throw Error("Invalid licensing site");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>License activation · Jupiter Online Services</title>
<noscript><meta http-equiv="refresh" content="12;url=${destination}"></noscript>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f3f7fa;color:#182d44;font:16px/1.55 system-ui,sans-serif;min-height:100svh;display:grid;place-items:center;padding:18px}
main{width:min(100%,464px);min-width:0;background:white;padding:clamp(21px,6vw,38px);border:1px solid #d8e4ee;border-radius:20px;box-shadow:0 14px 52px #23456a10}
header{display:flex;align-items:center;gap:10px;color:#006ea6;font-size:14px;font-weight:700}
svg{width:38px;flex-shrink:0;padding:7px;background:#e6f4fa;border-radius:11px}
h1{font-size:17px;line-height:1.52;font-weight:500;margin:22px 0 26px;color:#405870}
strong{display:block;font-size:clamp(24px,6vw,30px);color:#172e47;letter-spacing:-.6px;margin-bottom:3px}
form{display:grid;gap:10px;min-width:0}label{font-weight:650;font-size:14px}
input,button{font:inherit;min-width:0;max-width:100%;width:100%;padding:12px 14px;border:1px solid #b7cbda;border-radius:9px;background:white;color:inherit}
button{color:white;background:#0075aa;border-color:#0075aa;cursor:pointer;font-weight:650}
button:disabled{opacity:.7;cursor:progress}button:hover{background:#00628f}
:focus-visible{outline:3px solid #7a2382;outline-offset:2px}
p{font-size:14px;color:#50647a;margin:17px 0 0}a{color:#00699c;text-underline-offset:3px}#error{color:#ac203a;margin:0}#error:empty{display:none}
@media(prefers-color-scheme:dark){body{background:#0b1625;color:#e2efff}main,input{background:#142235;border-color:#395068}header,a{color:#76dcff}h1,p{color:#c1d6e8}strong{color:white}#error{color:#ff9caa}}
</style></head><body><main>
<header><svg viewBox="0 0 24 24" fill="none" stroke="#0075aa" stroke-width="1.8" aria-hidden="true"><rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v3" stroke-linecap="round"/></svg>Jupiter Online Services</header>
<h1><strong>Unlicensed Copy</strong> — Please activate your license from Jupiter Online Services</h1>
<form method="post" autocomplete="off"><label for="key">Enter License Key</label>
<input type="password" id="key" placeholder="JOS-…" maxlength="64" autocomplete="off" spellcheck="false" required>
<p id="error" role="alert"></p><button type="submit">Activate</button></form>
<p id="hint">Redirecting in <span>12</span> seconds. Select the field to stay here.</p>
<p><a href="${destination}" rel="noreferrer">Visit Jupiter Online Services ↗</a></p>
</main><script nonce="${nonce}">
const form=document.querySelector('form'),input=document.querySelector('#key'),button=form.querySelector('button'),
  error=document.querySelector('#error'),hint=document.querySelector('#hint');
let remaining=12;
const timer=setInterval(()=>{hint.querySelector('span').textContent=String(--remaining);if(!remaining){clearInterval(timer);location.replace('${destination}')}},1000);
function pause(){clearInterval(timer);hint.hidden=true}
form.addEventListener('focusin',pause);form.addEventListener('input',pause);
form.addEventListener('submit',async event=>{
 event.preventDefault();pause();if(button.disabled)return;
 const licenseKey=input.value.trim();if(!licenseKey)return;
 button.disabled=true;error.textContent='';button.textContent='Activating…';
 try{
  const res=await fetch('/api/license/activate',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({licenseKey}),credentials:'omit',cache:'no-store',redirect:'error'});
  if(res.ok&&(await res.json()).success===true){input.value='';location.replace('/');return}
  error.textContent=res.status===403?'License invalid, expired or suspended. Check your key and domain.':'Verification unavailable. Try again shortly.';
 }catch{error.textContent='Verification unavailable. Try again shortly.'}
 button.disabled=false;button.textContent='Activate';input.focus();
});
</script></body></html>`;
  return new Response(html,{status:403,headers:{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store",
    "X-ERP-License":"locked","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",
    "Content-Security-Policy":`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`
  }});
}
