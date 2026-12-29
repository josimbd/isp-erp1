'use strict';
const el=id=>document.getElementById(id);
const dictionary={"Operator sign in": "অপারেটর লগইন", "Password": "পাসওয়ার্ড", "Sign in": "লগইন", "Collector dashboard": "কালেক্টর ড্যাশবোর্ড", "Sign out": "লগআউট", "Critical alerts": "গুরুত্বপূর্ণ সতর্কতা", "Alert chime (opt-in)": "সতর্কতার শব্দ (ঐচ্ছিক)", "Disk and ingestion": "ডিস্ক ও লগ সংগ্রহ", "Start receiver": "রিসিভার চালু", "Stop receiver": "রিসিভার বন্ধ", "Restart receiver": "রিসিভার পুনরায় চালু", "Authorized router sources": "অনুমোদিত রাউটার উৎস", "Profiles admit raw syslog from explicitly authorized IPv4 addresses. Disabling a router excludes new ingestion and silent-router alerts; old evidence remains. These are not verified API/SNMP sessions.": "প্রোফাইল শুধু অনুমোদিত IPv4 থেকে কাঁচা সিসলগ নেয়। বন্ধ করলে নতুন সংগ্রহ ও সতর্কতা বন্ধ হয়; পুরোনো প্রমাণ থাকে। এগুলো যাচাইকৃত API/SNMP সেশন নয়।", "Name": "নাম", "Source IPv4": "উৎস IPv4", "Expected interval (seconds; 0 off)": "প্রত্যাশিত বিরতি (সেকেন্ড; ০ বন্ধ)", "Enabled": "চালু", "Remove profile": "প্রোফাইল সরান", "Add router": "রাউটার যোগ করুন", "Save changes": "পরিবর্তন সংরক্ষণ করুন", "Raw syslog forensic search": "কাঁচা সিসলগ ফরেনসিক অনুসন্ধান", "Literal field match only. Not verified subscriber attribution. Maximum 24-hour window and 100 rows.": "শুধু ফিল্ডের আক্ষরিক মিল; যাচাইকৃত গ্রাহক শনাক্তকরণ নয়। সর্বোচ্চ ২৪ ঘণ্টা ও ১০০ রেকর্ড।", "From": "শুরু", "To": "শেষ", "IP": "আইপি", "Port": "পোর্ট", "PPPoE token": "PPPoE টোকেন", "Search": "অনুসন্ধান", "CSV export": "CSV এক্সপোর্ট", "Download PDF": "PDF ডাউনলোড", "Remove": "সরান", "Router profiles saved": "রাউটার প্রোফাইল সংরক্ষিত", "Request failed; check authorization and settings": "অনুরোধ ব্যর্থ; অনুমতি ও সেটিংস যাচাই করুন", "Logout could not be confirmed. Close this browser tab.": "লগআউট নিশ্চিত হয়নি। ব্রাউজার ট্যাব বন্ধ করুন।"};
let language='en';try{if(localStorage.getItem('jupiter-log-language')==='bn')language='bn';}catch{}
const t=s=>language==='bn'?(dictionary[s]||s):s;
function translate(){document.documentElement.lang=language;for(const e of document.querySelectorAll('[data-i18n]'))e.textContent=t(e.dataset.i18n);}
el('language').onclick=()=>{language=language==='bn'?'en':'bn';try{localStorage.setItem('jupiter-log-language',language);}catch{}translate();renderRouters();};
let csrf='',poll,seen=new Set(),audio,routerRevision=null,routers=[],routerDirty=false,refreshing=false,generation=0;
async function api(path,value){
 const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(15000),...(value===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(value)})});
 if(!response.ok)throw Error('Request failed; check authorization and settings');return response;
}
function error(e){el('message').textContent=t(e.message);}
function clearPrivate(){generation++;clearInterval(poll);csrf='';routers=[];routerRevision=null;routerDirty=false;seen.clear();el('results').textContent='';el('status').textContent='';el('alerts').replaceChildren();el('router-rows').replaceChildren();el('workspace').hidden=true;el('login').hidden=false;}
function renderRouters(){
 const rows=routers.map((row,i)=>{const tr=document.createElement('tr');
 for(const [key,type] of [['name','text'],['source','text'],['expectedInterval','number'],['enabled','checkbox']]){
  const td=document.createElement('td'),input=document.createElement('input');
  input.type=type;input.setAttribute('aria-label',key+' router '+(i+1));
  if(type==='checkbox')input.checked=row[key];else input.value=row[key];
  if(type==='number'){input.min=0;input.max=86400;}
  input.oninput=()=>{row[key]=type==='checkbox'?input.checked:type==='number'?Number(input.value):input.value;routerDirty=true;};
  td.append(input);tr.append(td);
 }
 const action=document.createElement('td'),remove=document.createElement('button');remove.type='button';remove.textContent=t('Remove');remove.onclick=()=>{routers.splice(i,1);routerDirty=true;renderRouters();};action.append(remove);tr.append(action);return tr;});el('router-rows').replaceChildren(...rows);
}
el('router-add').onclick=()=>{if(routers.length>=32)return;routers.push({name:'',source:'',expectedInterval:0,enabled:false});routerDirty=true;renderRouters();};
el('router-save').onclick=async()=>{try{const saved=await (await api('/routers',{revision:routerRevision,routers})).json();routerRevision=saved.revision;routers=saved.routers;routerDirty=false;renderRouters();el('message').textContent=t('Router profiles saved');}catch(e){error(e);}};
async function refresh(){
 if(refreshing)return false;refreshing=true;const own=generation;
 try{
  const data=await (await api('/status')).json();if(own!==generation)return false;csrf=data.csrf;delete data.csrf;
  const alerts=data.alerts??[];delete data.alerts;
  const profiles=data.routerProfiles;delete data.routerProfiles;
  el('router-editor').hidden=!profiles;
  if(profiles&&!routerDirty&&(routerRevision!==profiles.revision)){routerRevision=profiles.revision;routers=profiles.routers;renderRouters();}
  el('status').textContent=JSON.stringify(data,null,2);
  el('alerts').replaceChildren(...alerts.map(a=>{const li=document.createElement('li');li.textContent=a.label+' — '+a.at;return li;}));
  if(el('chime').checked&&audio&&alerts.some(a=>!seen.has(a.at+a.key))){const tone=audio.createOscillator(),gain=audio.createGain();tone.connect(gain);gain.connect(audio.destination);gain.gain.value=.1;tone.start();tone.stop(audio.currentTime+.25);}
  seen=new Set(alerts.map(a=>a.at+a.key));el('login').hidden=true;el('workspace').hidden=false;return true;
 }catch(e){if(own===generation){clearPrivate();error(e);}return false;}finally{refreshing=false;}
}
el('chime').onchange=()=>{if(el('chime').checked){audio??=new AudioContext();audio.resume().catch(()=>{});}};
el('login').onsubmit=async e=>{e.preventDefault();try{const password=el('password').value;el('password').value='';await api('/login',{password});if(await refresh()){clearInterval(poll);poll=setInterval(refresh,10000);}}catch(e){error(e);}};
el('logout').onclick=async()=>{try{await api('/logout',{});clearPrivate();location.reload();}catch{clearPrivate();error(new Error('Logout could not be confirmed. Close this browser tab.'));}};
el('controls').onclick=async e=>{const action=e.target.dataset.action;if(action)try{await api('/control',{action});await refresh();}catch(e){error(e);}};
const criteria=()=>{const q=Object.fromEntries([...new FormData(el('search'))].filter(([,v])=>v));q.from=new Date(q.from).toISOString();q.to=new Date(q.to).toISOString();if(q.port)q.port=Number(q.port);return q;};
el('search').onsubmit=async e=>{e.preventDefault();try{el('results').textContent=JSON.stringify(await (await api('/search',criteria())).json(),null,2);}catch(e){error(e);}};
el('export').onclick=async()=>{try{const url=URL.createObjectURL(await (await api('/export',criteria())).blob());const a=document.createElement('a');a.href=url;a.download='raw-syslog.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error(e);}};
el('print').onclick=async()=>{try{const url=URL.createObjectURL(await (await api('/pdf',criteria())).blob());const a=document.createElement('a');a.href=url;a.download='raw-syslog.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){error(e);}};

translate();
