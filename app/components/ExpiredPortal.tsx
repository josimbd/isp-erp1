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
  const {identity,blocks}=portal;
  const outstanding=blocks.some(b=>b.kind==="info"&&b.items?.some(i=>i.label===fieldLabels.due&&Number(i.value)>0));
  useEffect(()=>{
    if(preview)return;
    const icon=document.head.querySelector<HTMLLinkElement>('link[rel="icon"]')||document.head.appendChild(document.createElement("link"));
    const old=icon.getAttribute("href");icon.rel="icon";icon.href=identity.favicon||"data:,";
    return ()=>{if(old)icon.href=old;else icon.remove()};
  },[preview,identity.favicon]);
  return <section className="expired-card" style={{borderTopColor:identity.primary||undefined,color:identity.secondary||undefined}}>
    {identity.logo&&<img src={identity.logo} alt="" width="72" referrerPolicy="no-referrer"/>}
    {identity.name&&<strong className="expired-brand">{identity.name}</strong>}{identity.tagline&&<p>{identity.tagline}</p>}
    {blocks.map(b=><section key={b.id} data-kind={b.kind} data-tone={b.kind==="notice"?b.style:undefined}>
      {b.kind==="heading"?<h1 role={outstanding?"alert":undefined}>{[b.en,b.bn].filter(Boolean).join(" · ")}</h1>:<>{b.en&&<h2>{b.en}</h2>}{b.bn&&<p lang="bn">{b.bn}</p>}</>}
      {b.items&&<dl>{b.items.map(i=><div key={i.label}><dt>{i.label}</dt><dd>{i.label===fieldLabels.mobile&&!i.value.includes("*")?"****":i.value}</dd></div>)}</dl>}
      {b.text&&<p>{b.text}</p>}
      {b.links?.map((l,i)=><a className="expired-link" key={i} href={l.url} rel="noopener noreferrer" referrerPolicy="no-referrer" style={{background:identity.primary||undefined}}>{b.kind==="gateway"&&outstanding?"Pay now · বিল দিন · ":""}{l.label}</a>)}
      {actionLabels[b.kind]&&(preview?<span>{actionLabels[b.kind]}</span>:<PortalAction block={b}/>)}
    </section>)}
    {identity.helplines&&<p>{identity.helplines}</p>}
  </section>;
}
