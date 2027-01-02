import {themes,type DesignView} from "../lib/expiry-design";
import {PaymentProviderLogo} from "../lib/payment-provider-logo";
import {useEffect} from "react";
import {useFetcher} from "react-router";
import type {PortalView,PublicBlock} from "../lib/expired-portal-view.server";
import {fieldLabels,type Kind} from "../lib/expired-portal";
const actionLabels:Partial<Record<Kind,string>>={grace:"Promise to pay",package:"Request a package change",voucher:"Apply discount code",trx:"Submit transaction ID"};
function PortalAction({block}:{block:PublicBlock}){
  const submit=useFetcher<{message?:string;error?:string}>();
  return <submit.Form method="post" action="/api/client/expired-portal">
    <input type="hidden" name="block" value={block.id}/>
    {block.kind!=="grace"&&<label>{block.kind==="trx"?"Transaction ID":block.kind==="voucher"?"Discount code":"Requested package"}<input name="value" required maxLength={80}/></label>}
    <button disabled={submit.state!=="idle"}>{actionLabels[block.kind]}{block.hours?" · "+block.hours+" h":""}</button>
    {submit.data&&<p role="status">{submit.data.message||submit.data.error}</p>}
  </submit.Form>;
}
export function ExpiredPortal({portal,preview=false}:{portal:PortalView;preview?:boolean}){
  const {identity,blocks,design}=portal;
  const color=design?.accent||identity.primary||undefined;
  const hero=design&&<header className="ep-hero" style={{backgroundImage:"linear-gradient(130deg,"+design.accent+", "+themes[design.theme][1]+")"}}>
    <div>{identity.logo&&<img src={identity.logo} alt="" width="46" referrerPolicy="no-referrer"/>}<strong>{identity.name}</strong>{preview&&<small>Preview</small>}</div>
    {identity.tagline&&<p>{identity.tagline}</p>}
    {design.notice&&<p className="ep-offer">{design.notice}</p>}
    <svg width="52" height="52" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" aria-hidden="true">
      <path d="M5 17Q8 14 11 13M18 10Q32 7 43 17M11 24Q14 21 18 20M25 18Q32 18 37 24M18 31Q23 26 29 30M24 38h.1M6 5l36 37"/>
    </svg>
    <h1>{design.title}</h1><p>{design.message}</p>
  </header>;
  const outstanding=blocks.some(b=>b.kind==="info"&&b.items?.some(i=>i.label===fieldLabels.due&&Number(i.value)>0));
  useEffect(()=>{
    if(preview)return;
    const icon=document.head.querySelector<HTMLLinkElement>('link[rel="icon"]')||document.head.appendChild(document.createElement("link"));
    const old=icon.getAttribute("href");icon.rel="icon";icon.href=identity.favicon||"data:,";
    return ()=>{if(old)icon.href=old;else icon.remove()};
  },[preview,identity.favicon]);
  return <section className="expired-card" data-ep-theme={design?.theme} style={{borderTopColor:color,color:design?undefined:identity.secondary||undefined}}>
    {hero||<>
    {identity.logo&&<img src={identity.logo} alt="" width="72" referrerPolicy="no-referrer"/>}
    {identity.name&&<strong className="expired-brand">{identity.name}</strong>}{identity.tagline&&<p>{identity.tagline}</p>}
    </>}
    {blocks.map(b=>design&&b.kind==="heading"&&(!b.en&&!b.bn||b.en==="Bill Due"&&b.bn==="বিল বকেয়া")?null:<section key={b.id} data-kind={b.kind} data-tone={b.kind==="notice"?b.style:undefined}>
      {b.kind==="heading"?<h1 role={outstanding?"alert":undefined}>{[b.en,b.bn].filter(Boolean).join(" · ")}</h1>:<>{b.en&&<h2>{b.en}</h2>}{b.bn&&<p lang="bn">{b.bn}</p>}</>}
      {b.items&&<dl>{b.items.map(i=><div key={i.label}><dt>{i.label}</dt><dd>{i.label===fieldLabels.mobile&&!i.value.includes("*")?"****":i.value}</dd></div>)}</dl>}
      {b.text&&<p>{b.text}</p>}
      {b.links?.map((l,i)=><a className="expired-link" key={i} href={preview?undefined:l.url} rel="noopener noreferrer" referrerPolicy="no-referrer" style={{background:color}}>{b.kind==="gateway"&&outstanding?"Pay now · বিল দিন · ":""}{l.label}</a>)}
      {actionLabels[b.kind]&&(preview?<span>{actionLabels[b.kind]}</span>:<PortalAction block={b}/>)}
    </section>)}
    {design?<ExpiryDetails design={design} preview={preview}/>:identity.helplines&&<p>{identity.helplines}</p>}
  </section>;
}
function ExpiryDetails({design:d,preview}:{design:DesignView;preview:boolean}){
  const phone=d.phone.replace(/[^+\d]/g,"");
  const chat=d.whatsapp.replace(/\D/g,"").replace(/^01(?=\d{9}$)/,"8801");
  return <>
    {d.lastPaid&&<p>শেষ পরিশোধ · {d.lastPaid}</p>}
    {d.invoices?.length?<section><h2>বকেয়া ইনভয়েস</h2><dl>{d.invoices.map(i=><div key={i.number}><dt>{i.number}</dt><dd>৳{i.amount}</dd></div>)}</dl></section>:null}
    {d.payment&&<section><h2>কীভাবে বিল দেবেন</h2>
      {["bKash","Nagad"].filter(p=>d.payment.toLowerCase().includes(p.toLowerCase())).map(provider=><span className="ep-provider" key={provider}><PaymentProviderLogo provider={provider} size={26}/>{provider}</span>)}
      <p>{d.payment}</p>
    </section>}
    {(phone||chat||d.reseller||d.hours)&&<section><h2>যোগাযোগ</h2>
      {d.reseller&&<p>{d.reseller}</p>}{d.hours&&<p>{d.hours}</p>}
      {phone&&<a className="expired-link" href={preview?undefined:"tel:"+phone}>কল করুন · {d.phone}</a>}
      {chat&&<a className="expired-link" href={preview?undefined:"https://wa.me/"+chat} rel="noreferrer">WhatsApp</a>}
    </section>}
    {d.footer&&<footer>{d.footer}</footer>}
  </>;
}
