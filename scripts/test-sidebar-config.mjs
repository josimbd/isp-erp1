import assert from "node:assert/strict"
import {buildSync} from "esbuild"
import {createRequire} from "node:module"
import React from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {MemoryRouter} from "react-router"

const code=buildSync({stdin:{resolveDir:process.cwd(),contents:[
 'export * from "./app/lib/ui-catalog"',
 'export * from "./app/lib/master-settings-menu"',
 'export * from "./app/components/PublishedUi"',
 'export * from "./src/config/sidebarMenuConfig"',
].join("\n")},bundle:true,write:false,format:"cjs",platform:"node",packages:"external",jsx:"automatic"}).outputFiles[0].text
const m={}
new Function("module","require",code)(m,createRequire(import.meta.url))
const {defaultMenu,masterSettingsNavigation,PublishedMenu,destinations,sidebarMenuConfig,groupSidebar}=m.exports
const initial=defaultMenu(),snapshot=JSON.stringify(initial)
const workspace=masterSettingsNavigation(initial)
const groups=groupSidebar(workspace.sidebar,workspace.sections,destinations)
assert.deepEqual(groups.map(g=>g.en),["Overview","Client & POP","Billing & Accounts","Network & NOC","Communication & HR","System & Master Control"])
function keys(nodes){return nodes.flatMap(n=>!n.visible?[]:[...(n.routeKey?[n.key+"="+n.routeKey]:[]),...keys(n.children)])}
const inputKeys=keys([...workspace.sidebar,...workspace.sections]).sort()
assert.deepEqual(keys(groups.flatMap(g=>g.items)).sort(),inputKeys)
assert.equal(JSON.stringify(initial),snapshot)
const find=(items,key)=>items.find(n=>n.routeKey===key)||items.flatMap(n=>n.children).length&&find(items.flatMap(n=>n.children),key)
for(const [route,section] of [["dashboard","overview"],["branches","clients"],["settings-list-layout-clients","clients"],
 ["payments","billing"],["settings-invoice-brand","billing"],["settings-network-connectors","network"],
 ["modules-mikrotik","network"],["modules-sms","communication"],["settings-attendance-shifts","communication"],
 ["settings-customizer","system"],["staff-permissions","system"],["settings-software-subscription","system"]])
 assert.ok(find(groups.find(g=>g.id===section).items,route),route)
function render(items,lang,grant,location="/billing/list"){
 const {sidebar,sections}=masterSettingsNavigation(items)
 const directory={sections,analyzer:grant,health:grant,licenses:grant,payments:grant}
 return renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[location]},
   React.createElement(PublishedMenu,{items:sidebar,lang,directory})))
}
for(const lang of ["en","bn"]){
 const html=render(initial,lang,true)
 for(const group of sidebarMenuConfig){
   assert.ok(html.includes(group[lang].replaceAll("&","&amp;")),group.id+" "+lang)
   if(group.settings)assert.ok(html.includes(group.settings[lang].replaceAll("&","&amp;")),group.id+" settings")
 }
 const hrefs=[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1])
 assert.equal(new Set(hrefs).size,hrefs.length)
 const bwBuy=["items","categories","providers","bills"].map(tab=>"/modules/bandwidth-buy?tab="+tab)
 const bwSale=["pops","invoices","collections","recurring"].map(tab=>"/modules/bandwidth-sale?tab="+tab)
 for(const href of [...bwBuy,...bwSale])assert.ok(hrefs.includes(href),href)
 const noBuy=structuredClone(initial);find(noBuy,"modules-bandwidth-buy").visible=false
 assert.doesNotMatch(render(noBuy,lang,true),/href="\/modules\/bandwidth-(buy|sale)\?tab=/)
 const noSale=structuredClone(initial);find(noSale,"modules-bandwidth-sale").visible=false
 const noSaleHtml=render(noSale,lang,true)
 assert.ok(noSaleHtml.includes(bwBuy[0]))
 assert.doesNotMatch(noSaleHtml,/href="\/modules\/bandwidth-sale\?tab=/)
 const current=render(initial,lang,true,"/modules/bandwidth-sale?tab=collections")
 assert.match(current,/<a[^>]*aria-current="page"[^>]*href="\/modules\/bandwidth-sale\?tab=collections"[^>]*>/)
 assert.ok(hrefs.includes("/payments?tab=gateways"))
 assert.ok(hrefs.includes("/modules/sms#master-sms"))
 assert.ok(hrefs.includes("/#overview-heading"))
 assert.ok(hrefs.includes("/settings/software-subscription#license-manager"))
 assert.equal(html.match(/class="module-health"/g)?.length,1)
 assert.equal(html.match(/data-network-section=/g)?.length,5)
 assert.ok(!render(initial,lang,false).match(/module-health|#license-manager|#overview-heading|tab=gateways/))
 const hidden=structuredClone(initial)
 for(const key of ["modules-settings","modules-sms","dashboard","payments"])find(hidden,key).visible=false
 const restricted=render(hidden,lang,true)
 assert.doesNotMatch(restricted,/module-health|#license-manager|#overview-heading|href="\/modules\/sms|href="\/payments|settings\/customizer|staff-permissions/)
 assert.equal(render([],lang,true),"")
}
console.log("PASS six groups, BN/EN, "+inputKeys.length+" original key/route pairs, contextual workspaces, ancestor OFF and restricted controls")

