import "../styles/staff-entry.css";
import "../styles/login-reference.css";
import {useRouteLoaderData} from "react-router";
import {imageUrl,loginIdentity,defaultLoginDesign} from "../lib/ui-catalog";
import type {UiBrand} from "../lib/ui-types";
import {loginDesignVariables} from "../lib/login-design";
import {useSyncExternalStore,type ReactNode} from "react";
import origins from "../config/license-authority.json";
import {useUiLanguage} from "../lib/use-ui-language";

// The owner's own ERP keeps its website; every other installation points to the
// software's website. The address is only known after the page loads.
const noChange=()=>()=>{};
const connectAddress=()=>location.origin===origins.authority?origins.authorityConnect:new URL("/",origins.website).href;

export function PublicAuthFrame({title,styleKey,children,previewBrand}:{title?:string;styleKey:string;children:ReactNode;previewBrand?:UiBrand}){
 const publishedBrand=useRouteLoaderData<{brand:UiBrand|null}>("root")?.brand;


 const brand=previewBrand??publishedBrand;
 const design=brand?.loginDesign??defaultLoginDesign;
 const background=brand?.loginDesign?design.backdrop.backgroundStyle:brand?.bannerMode==="uploaded"?"image":brand?.bannerMode==="hidden"?"solid":design.backdrop.backgroundStyle;
 const {language,toggle}=useUiLanguage();
 const bn=language==="bn";
 const connect=useSyncExternalStore(noChange,connectAddress,()=>null);
 const {title:brandTitle,logo:brandLogo}=loginIdentity(brand,language);
 const heading=title??brandTitle;
 return <main className="login-reference" data-align={design.backdrop.alignment} data-background={background} data-logo-placement={design.panel.logoPlacement} style={loginDesignVariables(design)} aria-label={heading||(bn?"লগইন":"Sign in")}>
   {background==="image"&&brand?.bannerMode==="uploaded"?<img className="login-art" src={imageUrl(brand.bannerMode,brand.bannerAsset,"")} alt=""/>:<div className="login-art network-waves" aria-hidden="true"/>}
     <nav className="entry-nav" aria-label={bn?"গ্রাহক সেবা":"Customer services"}>
       {design.content.newConnectionLink&&connect&&<a data-menu-key="new-connection" href={connect}>{bn?"নতুন সংযোগের আবেদন":"Request New Connection"}</a>}
       {design.content.registrationLink&&<a data-menu-key="client-registration" href="/client/register">{bn?"ক্লায়েন্ট রেজিস্ট্রেশন":"Client Registration"}</a>}
       <div className="entry-lang" role="group" aria-label={bn?"ভাষা":"Language"}>
         <button type="button" aria-pressed={!bn} onClick={()=>bn&&toggle()}>EN</button>
         <button type="button" aria-pressed={bn} onClick={()=>!bn&&toggle()}>বাংলা</button>
       </div>
     </nav>
     <div className="login-stage"><section className="entry-card" data-erp-style={styleKey}>
       {brandLogo&&<div className="entry-logo" data-erp-style="login-brand"><img src={brandLogo} alt={brand?.companyName||"Jupiter Online Services"}/></div>}
       {heading&&<h1>{heading}</h1>}
       {children}
       {design.content.showFooter&&<footer>{design.content.footerLabel[language].trim()||("© "+new Date().getUTCFullYear()+" "+(brand?.companyName||"Jupiter Online Services"))}</footer>}
     </section></div>
 </main>;
}
