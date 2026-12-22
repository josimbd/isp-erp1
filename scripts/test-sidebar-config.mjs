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
 'export * from "./app/lib/ui-navigation"',
].join("\n")},bundle:true,write:false,format:"cjs",platform:"node",packages:"external",jsx:"automatic"}).outputFiles[0].text
const m={}
new Function("module","require",code)(m,createRequire(import.meta.url))
const {defaultMenu,masterSettingsNavigation,PublishedMenu,destinations,sidebarMenuConfig,groupSidebar,dashboardRoleTitle,clientLifecycleStatus}=m.exports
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
function render(items,lang,grant,current="/billing/list"){
 const {sidebar,sections}=masterSettingsNavigation(items)
 const directory={sections,analyzer:grant,health:grant,licenses:grant,payments:grant}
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
 assert.equal(new Set(hrefs).size,hrefs.length)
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

for(const [role,assigned,title] of [["super_admin",[],"Admin Dashboard"],["staff",["HR Manager"],"HRM Dashboard"],["technician",[],"Technician Dashboard"],["staff",["Billing Staff"],"Billing Dashboard"],["staff",["Support"],"Support Dashboard"],["manager",["POP Manager"],"POP Dashboard"],["staff",["Billing","Support"],"Staff Dashboard"]]){
 assert.equal(dashboardRoleTitle(role,assigned,"en"),title)
 assert.notEqual(dashboardRoleTitle(role,assigned,"bn"),title)
}
