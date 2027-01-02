import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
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
 'export * from "./app/lib/ui-navigation"',
].join("\n")},bundle:true,write:false,format:"cjs",platform:"node",packages:"external",jsx:"automatic"}).outputFiles[0].text
const m={}
new Function("module","require",code)(m,createRequire(import.meta.url))
const {defaultMenu,masterSettingsNavigation,PublishedMenu,destinations,sidebarMenuConfig,groupSidebar,dashboardRoleTitle,clientLifecycleStatus}=m.exports
const initial=defaultMenu(),snapshot=JSON.stringify(initial)
const workspace=masterSettingsNavigation(initial)
const groups=groupSidebar(workspace.sidebar,workspace.sections,destinations)
assert.deepEqual(groups.map(g=>g.en),["Overview","Client & POP","Billing & Accounts","Network & NOC","Communication & HR","System & ISP Settings"])
function keys(nodes){return nodes.flatMap(n=>!n.visible?[]:[...(n.routeKey?[n.key+"="+n.routeKey]:[]),...keys(n.children)])}
const inputKeys=keys([...workspace.sidebar,...workspace.sections]).sort()
assert.deepEqual(keys(groups.flatMap(g=>g.items)).sort(),inputKeys.filter(k=>!k.endsWith("=payments")&&!k.endsWith("=network-accounting")&&!k.endsWith("=modules-settings")))
assert.equal(JSON.stringify(initial),snapshot)
 assert.ok(inputKeys.some(k=>k.endsWith("=payments")),"authorization catalog entry preserved")
const find=(items,key)=>items.find(n=>n.routeKey===key)||items.flatMap(n=>n.children).length&&find(items.flatMap(n=>n.children),key)
for(const [route,section] of [["dashboard","overview"],["branches","clients"],["settings-list-layout-clients","clients"],
 ["settings-invoice-brand","billing"],["settings-network-connectors","network"],
 ["modules-mikrotik","network"],["modules-sms","communication"],["settings-attendance-shifts","communication"],
 ["settings-customizer","system"],["staff-permissions","system"],["settings-software-subscription","system"]])
 assert.ok(find(groups.find(g=>g.id===section).items,route),route)
function render(items,lang,grant,current="/billing/list",analyzer=grant){
 const {sidebar,sections}=masterSettingsNavigation(items)
 const directory={sections,analyzer,health:grant,licenses:grant,payments:grant}
 return renderToStaticMarkup(React.createElement(MemoryRouter,{initialEntries:[current]},
   React.createElement(PublishedMenu,{items:sidebar,lang,directory})))
}
for(const lang of ["en","bn"]){
 const html=render(initial,lang,true)
 for(const group of sidebarMenuConfig){
   assert.ok(html.includes(group[lang].replaceAll("&","&amp;")),group.id+" "+lang)
   if(group.settings)assert.ok(html.includes(group.settings[lang].replaceAll("&","&amp;")),group.id+" settings")
 }
 const hrefs=[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1])
 const btrc=["/reports/btrc-dis","/reports/btrc-upstream","/reports/btrc-client-detail","/reports/btrc-traffic-graph","/reports/btrc-ip-log","/btrc/settings"]
 assert.deepEqual(hrefs.filter(h=>btrc.includes(h)),btrc,lang)
 assert.equal(hrefs.includes("/network/accounting"),false,"legacy accounting link remains inside IP Log, not duplicate menu")
 const btrcOff=structuredClone(initial);find(btrcOff,"reports-btrc-upstream").visible=false
 assert.doesNotMatch(render(btrcOff,lang,true),/href="\/reports\/btrc-upstream"/)
 const trafficOff=structuredClone(initial);find(trafficOff,"reports-btrc-traffic-graph").visible=false
 const trafficHidden=render(trafficOff,lang,true)
 assert.doesNotMatch(trafficHidden,/href="\/reports\/btrc-traffic-graph"/)
 assert.ok(trafficHidden.includes('href="/reports/btrc-dis"')&&trafficHidden.includes('href="/reports/btrc-ip-log"'),"Independent traffic leaf OFF preserves sibling BTRC reports")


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
 // All seven authorized lifecycle destinations, unique and ordered. Both
 // status links inherit the same projected policy as the combined bookmark.
 const lifecycle=["/customers/requests","/customers/new","/customers/inactive-pending?billing_status=pending","/customers","/network/online-clients","/customers/inactive-pending?billing_status=inactive","/customers/left"]
 const start=hrefs.indexOf(lifecycle[0])
 assert.deepEqual(hrefs.slice(start,start+7),lifecycle,lang)
 assert.ok(hrefs.indexOf("/customers/scheduler")>start+6)
 assert.ok(hrefs.indexOf("/configuration/package")>start+6)
 for(const status of ["pending","inactive"]){
   const active=render(initial,lang,true,"/customers/inactive-pending?billing_status="+status)
   assert.equal((active.match(/aria-current="page"/g)||[]).length,1,lang+" "+status+" active exactly once")
   assert.ok(active.match(/<a[^>]*aria-current="page"[^>]*>/)?.[0].includes("data-client-lifecycle="+JSON.stringify(status)),lang+" "+status)
 }
 assert.equal(clientLifecycleStatus("/customers/inactive-pending","?billing_status=active"),null)
 const system=html.slice(html.indexOf('data-sidebar-section="system"'))
 assert.ok(system.includes('href="/#overview-heading"'),"Analyzer belongs to System")
 assert.ok(!html.slice(0,html.indexOf('data-sidebar-section="system"')).includes('href="/#overview-heading"'))
 const pendingOff=structuredClone(initial)
 find(pendingOff,"customers-inactive-pending").visible=false
 const pendingOffHtml=render(pendingOff,lang,true)
 assert.doesNotMatch(pendingOffHtml,/href="\/customers\/inactive-pending(?:\?[^"]*)?"/)
 assert.ok(pendingOffHtml.includes('href="/customers"'))
 assert.ok(hrefs.includes("/settings"),"Authorized General Settings stays visible");
 assert.ok(!hrefs.includes("/modules/settings"),"Generic duplicate Settings shortcut is omitted");
 const generalOff=structuredClone(initial);find(generalOff,"settings").visible=false;
 const fallback=render(generalOff,lang,true);
 assert.ok(fallback.includes('href="/modules/settings"'),"Keep distinct native Settings when General is OFF");
 assert.doesNotMatch(fallback,/href="\/settings"/);
 const custom=structuredClone(initial);
 find(custom,"modules-settings").label={en:"My Security Setup",bn:"আমার নিরাপত্তা সেটআপ"};
 assert.ok(render(custom,lang,true).includes('href="/modules/settings"'),"Keep the published custom shortcut");
 const noMaster=structuredClone(initial);find(noMaster,"settings-master").visible=false;
 assert.ok(render(noMaster,lang,true).includes('href="/settings"'),"General route remains when ISP Settings is OFF");
 assert.doesNotMatch(render(noMaster,lang,true),/href="\/modules\/settings"/,"No redundant shortcut in the non-Master grouped path");
 assert.ok(hrefs.includes("/payments?tab=gateways"))
 assert.ok(!hrefs.includes("/payments"),"redundant Payments link removed")
 assert.equal((html.match(/data-menu-key="section\.system\.settings"/g)||[]).length,1)
 assert.doesNotMatch(html.slice(0,html.indexOf('data-sidebar-section="system"')),/section\.[a-z]+\.settings/)
 const billing=system
 assert.ok(billing.indexOf("section.billing.settings")>=0 && billing.indexOf("/payments?tab=gateways")>billing.indexOf("section.billing.settings"),"Gateway remains under Billing & Payment Settings")
 assert.ok(hrefs.includes("/modules/sms#master-sms"))
 assert.ok(hrefs.includes("/#overview-heading"))
 assert.ok(!hrefs.includes("/settings/software-subscription#license-manager"))
 const overviewOff=render(initial,lang,true,"/",false);assert.doesNotMatch(overviewOff,/href="\/#overview-heading"/);assert.ok(overviewOff.includes('href="/"'),"Core dashboard remains visible when optional overview is OFF")
 assert.doesNotMatch(html,/class="module-health"|1-Click System Health/,"Module health belongs inside PIN-protected System Hub only")
 assert.equal(html.match(/data-network-section=/g)?.length,5)
 assert.ok(!render(initial,lang,false).match(/module-health|#license-manager|#overview-heading|tab=gateways/))
 const hidden=structuredClone(initial)
 for(const key of ["modules-settings","modules-sms","dashboard","payments"])find(hidden,key).visible=false
 const restricted=render(hidden,lang,true)
 // Gateway menu visibility is distinct from the separately authorized Billing transfer page.
 assert.doesNotMatch(restricted,/module-health|#license-manager|#overview-heading|href="\/modules\/sms|href="\/payments(?:["?#])|settings\/customizer|staff-permissions/)
 assert.ok(restricted.includes('href="/payments/transfers"'))
 find(hidden,"payments-transfers").visible=false
 assert.doesNotMatch(render(hidden,lang,true),/href="\/payments\/transfers"/)
 assert.equal(render([],lang,true),"")
}
assert.match(readFileSync("app/root.tsx","utf8"),/btrcTrafficAvailable\(\)\)\.catch\(\(\)=>false\),/)
assert.match(readFileSync("app/root.tsx","utf8"),/if\(!btrcTrafficVisible\)hiddenEnterpriseRoutes\.add\("\/reports\/btrc-traffic-graph"\)/)
console.log("PASS six groups, BN/EN, "+inputKeys.length+" original key/route pairs (Payments/legacy accounting and generic Settings omitted only from staff display), contextual workspaces, ancestor OFF and restricted controls")

for(const [role,assigned,title] of [["super_admin",[],"Admin Dashboard"],["staff",["HR Manager"],"HRM Dashboard"],["technician",[],"Technician Dashboard"],["staff",["Billing Staff"],"Billing Dashboard"],["staff",["Support"],"Support Dashboard"],["manager",["POP Manager"],"POP Dashboard"],["staff",["Billing","Support"],"Staff Dashboard"]]){
 assert.equal(dashboardRoleTitle(role,assigned,"en"),title)
 assert.notEqual(dashboardRoleTitle(role,assigned,"bn"),title)
}
