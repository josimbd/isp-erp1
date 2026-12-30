import type {UiNavItem} from "../../app/lib/ui-types"

export const sidebarMenuConfig = [
  {id:"overview",en:"Overview",bn:"সারসংক্ষেপ"},
  {id:"clients",en:"Client & POP",bn:"গ্রাহক ও পপ",settings:{en:"Client & POP Settings",bn:"গ্রাহক ও পপ সেটিংস"}},
  {id:"billing",en:"Billing & Accounts",bn:"বিল ও হিসাব",settings:{en:"Billing & Payment Settings",bn:"বিল ও পেমেন্ট সেটিংস"}},
  {id:"network",en:"Network & Fiber",bn:"নেটওয়ার্ক ও ফাইবার",settings:{en:"Network & Router Settings",bn:"নেটওয়ার্ক ও রাউটার সেটিংস"}},
  {id:"communication",en:"Communication & HR",bn:"যোগাযোগ ও মানবসম্পদ",settings:{en:"SMS, WhatsApp & HR Settings",bn:"এসএমএস, হোয়াটসঅ্যাপ ও মানবসম্পদ সেটিংস"}},
  {id:"system",en:"System & Master Control",bn:"সিস্টেম ও মাস্টার নিয়ন্ত্রণ"},
] as const


// Workspace tabs reuse the already-projected module route identity. No new
// menu grant, ancestor bypass, or duplicated destination is introduced.
export const bandwidthSidebarMenus = [
  {routeKey:"modules-bandwidth-buy",path:"/modules/bandwidth-buy",en:"Bandwidth Buy",bn:"ব্যান্ডউইথ ক্রয়",panels:[
    {tab:"items",en:"Item",bn:"আইটেম"},
    {tab:"categories",en:"Item Category",bn:"আইটেম ক্যাটাগরি"},
    {tab:"providers",en:"Provider",bn:"প্রোভাইডার"},
    {tab:"bills",en:"Purchase Bill",bn:"ক্রয় বিল"}
  ]},
  {routeKey:"modules-bandwidth-sale",path:"/modules/bandwidth-sale",en:"Bandwidth Sale",bn:"ব্যান্ডউইথ বিক্রয়",panels:[
    {tab:"pops",en:"POP",bn:"পপ"},
    {tab:"invoices",en:"Sales Invoice",bn:"বিক্রয় ইনভয়েস"},
    {tab:"collections",en:"Bill Collection",bn:"বিল আদায়"},
    {tab:"recurring",en:"Recurring Invoice",bn:"রিকরিং ইনভয়েস"}
  ]}
] as const;

type Group = typeof sidebarMenuConfig[number]["id"]
type Catalog = Readonly<Record<string,{path:string}>>
type Bucket = {items:UiNavItem[],settings:UiNavItem[]}
export const btrcReportItems=[
  {path:"/reports/btrc-dis",en:"BTRC Monthly DIS Report",bn:"বিটিআরসি মাসিক ডিআইএস রিপোর্ট",permission:"btrc.dis.view"},
  {path:"/reports/btrc-upstream",en:"Upstream",bn:"আপস্ট্রিম",permission:"btrc.upstream.view"},
  {path:"/reports/btrc-client-detail",en:"Downstream",bn:"ডাউনস্ট্রিম",permission:"btrc.dis.view"},
  {path:"/reports/btrc-traffic-graph",en:"Traffic Graph",bn:"ট্রাফিক গ্রাফ",permission:"btrc.traffic_graph.view"},
  {path:"/reports/btrc-ip-log",en:"IP Log",bn:"আইপি লগ",permission:"btrc.accounting.view"},
  {path:"/btrc/settings",en:"Settings",bn:"সেটিংস",permission:"btrc.accounting.manage"}
] as const;

export function moduleFor(href:string):Group {
  const path=href.split(/[?#]/,1)[0]
  if(path==="/")return "overview"
  if(path==="/network/online-clients")return "clients"
  if(/^\/(?:customers?|clients?|branches|pop|customer-retention|configuration|modules\/(?:configuration|client-portal-manage|vas)|settings\/list-layout\/clients)(?:\/|$)/.test(path))return "clients"
  if(/^\/(?:billing|payments?|finance|inventory|modules\/(?:inventory|accounting|expense|income|daily-account|reports)|settings\/(?:automatic-activity|payments|invoice-brand|billing-grace|list-layout\/billing))(?:\/|$)/.test(path))return "billing"
  if(/^\/(?:network|btrc|reports\/btrc[^/]*|storage-governance|backup-settings|modules\/(?:mikrotik|olts|switches|bandwidth-buy|bandwidth-sale)|settings\/(?:disaster-recovery|network-connectors|upstream-failover))(?:\/|$)/.test(path))return "network"
  if(/^\/(?:support|field|portal-notices|security-geofence|settings\/(?:attendance-shifts|sms-management)|modules\/(?:hr[^/]*|staff|leave|events|affiliation|tasks|sms|whatsapp))(?:\/|$)/.test(path))return "communication"
  return "system"
}

// Input is the staff projection, never the default catalog. Preserve persisted keys,
// aliases, labels, route targets, and the five contextual Network workspaces.
export function groupSidebar(items:UiNavItem[], sections:UiNavItem[], destinations:Catalog) {
  const buckets=new Map<Group,Bucket>()
  let hasPayments=false
  for(const {id} of sidebarMenuConfig)buckets.set(id,{items:[],settings:[]})
  const link=(n:UiNavItem)=>n.routeKey?destinations[n.routeKey]?.path:undefined
  function identify(node:UiNavItem):Group|undefined {
    if(!node.visible)return
    const href=link(node)
    if(href)return moduleFor(href)
    for(const child of node.children){const id=identify(child);if(id)return id}
  }
  function place(node:UiNavItem,section:boolean,parent?:{id:Group,settings:boolean,children:UiNavItem[]}){
    if(!node.visible)return
    const href=link(node), id=identify(node)
    if(!id)return
    const settings=id!=="system"&&id!=="overview"&&(section||
      !!href&&(/^\/(?:settings|configuration|btrc\/settings|backup-settings|storage-governance)(?:\/|$)/.test(href)
      ||href==="/modules/configuration"||href==="/security-geofence"||href==="/modules/inventory?tab=settings"))
    // Payments remains an authorized catalog entry for the existing gated
    // Payment Gateways settings link; suppress only its redundant staff menu.
    if(href==="/payments"){
      hasPayments=true
      for(const child of node.children)place(child,section,parent)
      return
    }
    const copy:UiNavItem={...node,children:[]}
    for(const child of node.children)place(child,section,{id,settings,children:copy.children})
    if(!href&&!copy.children.length)return
    const bucket=buckets.get(id)!
    const list=parent&&parent.id===id&&parent.settings===settings?parent.children:settings?bucket.settings:bucket.items
    list.push(copy)
  }
  items.forEach(n=>place(n,false))
  sections.forEach(n=>place(n,true))
  // Presentation only: collect already-visible BTRC destinations after the
  // staff projection and settings partition. Never synthesize a missing grant.
  const collected=new Map<string,UiNavItem>()
  const reportPaths=new Set<string>(btrcReportItems.map(row=>row.path))
  function extractReports(nodes:UiNavItem[]):UiNavItem[]{
    return nodes.flatMap(node=>{
      if(!node.visible)return []
      const href=link(node)
      const children=extractReports(node.children)
      if(href&&reportPaths.has(href)){
        if(!collected.has(href))collected.set(href,{...node,children:[]})
        return children
      }
      // Accounting and log-control are distinct working destinations, not
      // duplicate reports. They remain accessible by their existing routes
      // and contextual links, without a separate report sidebar entry.
      if(href==="/network/accounting"||href==="/btrc/log-control")return children
      return href||children.length?[{...node,children}]:[]
    })
  }
  for(const bucket of buckets.values()){
    bucket.items=extractReports(bucket.items)
    bucket.settings=extractReports(bucket.settings)
  }
  const btrcChildren=btrcReportItems.flatMap(({path:href,en,bn})=>{
    const existing=collected.get(href)
    return existing?[{...existing,label:{en,bn}}]:[]
  })
  if(btrcChildren.length)buckets.get("network")!.items.push({
    key:"presentation.btrc-report",routeKey:null,label:{en:"BTRC Reports",bn:"বিটিআরসি রিপোর্ট"},
    icon:"chart",visible:true,children:btrcChildren
  })
  // Move only projected leaves. An absent route or disabled ancestor cannot
  // be restored by a presentation folder or a shortcut.
  function take(nodes:UiNavItem[],paths:string[]){
    const found=new Map<string,UiNavItem>()
    function walk(list:UiNavItem[]):UiNavItem[]{
      return list.flatMap(node=>{
        const href=link(node)
        if(href&&paths.includes(href)&&!node.children.length){
          found.set(href,node)
          return []
        }
        const children=walk(node.children)
        return href||children.length?[{...node,children}]:[]
      })
    }
    const rest=walk(nodes)
    return {rest,children:paths.flatMap(path=>found.get(path)??[])}
  }
  function folder(key:string,en:string,bn:string,icon:string,children:UiNavItem[]):UiNavItem[]{
    return children.length?[{key:"presentation."+key,label:{en,bn},icon,children,visible:true,routeKey:null}]:[]
  }
  const clients=buckets.get("clients")!,network=buckets.get("network")!
  const services=take(clients.settings,["/configuration/zone","/configuration/sub-zone","/configuration/box","/configuration/package"])
  clients.settings=services.rest
  const popNames:Record<string,[string,string,string]>={
    "/pop/package":["Branch Package","POP Packages","পপ প্যাকেজ"],
    "/pop/funding":["Branch Funding","POP Funding","পপ ফান্ডিং"],
    "/pop/notice":["Branch Notice","POP Notice","পপ নোটিশ"]
  }
  clients.items=clients.items.flatMap(node=>{
    if(link(node)!=="/branches")return [node]
    const children=node.children.filter(n=>!link(n)?.startsWith("/pop/"))
    const pops=node.children.filter(n=>link(n)?.startsWith("/pop/")).map(n=>{
      const names=popNames[link(n)!]
      return names&&n.label.en===names[0]?{...n,label:{en:names[1],bn:names[2]}}:n
    })
    const label=node.label.en==="Branch & POPs"?{en:"Branches",bn:"শাখা"}:node.label
    return [{...node,label,children},...folder("pop","POP","পপ","pop",pops)]
  })
  const routers=take(network.items,["/modules/mikrotik","/network/router-topology","/network/traffic-analytics"])
  const optical=take(routers.rest,["/modules/olts","/network/nms","/network/olt-snmp-monitoring","/network/olt-switch",
    "/network/olt-router-discovery","/network/optical-distribution","/network"])
  const devices=take(optical.rest,["/modules/switches","/network/vpn-nodes"])
  network.items=[
    ...folder("services","Services & Packages","সেবা ও প্যাকেজ","services",services.children),
    ...devices.rest.filter(n=>link(n)==="/modules/bandwidth-buy"||n.key==="presentation.btrc-report"),
    ...folder("mikrotik","MikroTik","মিক্রোটিক","router",routers.children),
    ...folder("olt","OLT & ONU","ওএলটি ও ওএনইউ","fiber",optical.children),
    ...devices.rest.filter(n=>link(n)!=="/modules/bandwidth-buy"&&n.key!=="presentation.btrc-report"),
    ...devices.children
  ]
  return sidebarMenuConfig.flatMap(group=>{
    const {items,settings}=buckets.get(group.id)!
    if("settings" in group && (settings.length||group.id==="billing"&&hasPayments))items.push({key:"section."+group.id+".settings",
      routeKey:null,label:group.settings,icon:"settings",visible:true,children:settings})
    return items.length?[{...group,items}]:[]
  })
}
