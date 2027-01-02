import {inventoryPanels} from "./inventory-navigation.ts";

export type NavItem = { to: string; label: string; bn?:string; menuKey?:string; icon?: string; catalogIndex?:number; end?: boolean; children?: NavItem[] };

export const mikrotikDestinations = [
  {to:"/modules/mikrotik", label:"Router Agent Create / Manage"},
  {to:"/modules/mikrotik/telemetry/setup", label:"Router Telemetry Setup", anchor:"#mikrotik-agent-setup"},
  {to:"/modules/mikrotik/telemetry/live", label:"Live Telemetry & Ping", anchor:"#mikrotik-operations"},
  {to:"/network/packet-loss", label:"Packet Loss History", catalogIndex:2}
] as const;

export const mikrotikMenuItems=mikrotikDestinations.filter(link=>"catalogIndex" in link);

type NetworkLink = {key:string;to:string;label:string;bn:string};
export const systemHubLink:NetworkLink={key:"system.hub",to:"/system-hub",label:"System Hub",bn:"সিস্টেম হাব"};
export const inactivePendingClientsLink:NetworkLink={key:"nav0.1.inactive-pending",to:"/customers/inactive-pending",label:"Pending & Inactive List",bn:"অপেক্ষমাণ ও নিষ্ক্রিয় গ্রাহক তালিকা"};
export const clientLifecycleLinks = {
  pending:{to:inactivePendingClientsLink.to+"?billing_status=pending",label:"Pending Client",bn:"অপেক্ষমাণ গ্রাহক"},
  inactive:{to:inactivePendingClientsLink.to+"?billing_status=inactive",label:"Inactive Client",bn:"নিষ্ক্রিয় গ্রাহক"}
} as const;
export function clientLifecycleStatus(path:string,search:string){
  if(path.replace(/\/$/,"")!==inactivePendingClientsLink.to)return null;
  const status=new URLSearchParams(search).get("billing_status")?.trim().toLowerCase();
  return status==="pending"||status==="inactive"?status:null;
}
export type DashboardHeaderPill={id:string;to:string;label:string;title?:string};
export type DashboardHeaderReceipt={staffId:number;permissions:string;pills:DashboardHeaderPill[]};
export function dashboardRoleTitle(role:string|null|undefined,assigned:readonly string[],lang:"en"|"bn"){
  const labels={admin:["Admin Dashboard","অ্যাডমিন ড্যাশবোর্ড"],hrm:["HRM Dashboard","মানবসম্পদ ড্যাশবোর্ড"],technician:["Technician Dashboard","টেকনিশিয়ান ড্যাশবোর্ড"],billing:["Billing Dashboard","বিলিং ড্যাশবোর্ড"],support:["Support Dashboard","সাপোর্ট ড্যাশবোর্ড"],pop:["POP Dashboard","পপ ড্যাশবোর্ড"],staff:["Staff Dashboard","স্টাফ ড্যাশবোর্ড"]} as const;
  const identify=(value:string)=>{
    const words=value.toLowerCase().split(/[^a-z]+/);
    if(words.includes("hr")||words.includes("hrm")||words.includes("payroll"))return "hrm";
    if(words.includes("technician")||words.includes("noc"))return "technician";
    if(words.includes("billing")||words.includes("accounts")||words.includes("accounting"))return "billing";
    if(words.includes("support")||words.includes("ticket"))return "support";
    if(words.includes("pop")||words.includes("branch")||words.includes("reseller"))return "pop";
    return null;
  };
  const categories=[...new Set(assigned.map(identify).filter(v=>v!==null))];
  const category=role==="admin"||role==="super_admin"?"admin":identify(role||"")??(categories.length===1?categories[0]:"staff");
  return labels[category][lang==="bn"?1:0];
}
export const clientMonitoringLink:NetworkLink={key:"nav0.4.3",to:"/network/online-clients",label:"Client Monitoring List",bn:"গ্রাহক মনিটরিং তালিকা"};
// The Worker requires network.view and the page loader also checks client access.
export function canVisitClientMonitoring(role:string|null|undefined,permissions:readonly string[]){
  return Boolean(role)&&(permissions.includes("*")||permissions.includes("network.view")&&
    (role==="admin"||role==="super_admin"||permissions.includes("customers.view")||permissions.includes("customers.list")));
}
export const networkSections:{key:string;label:string;bn:string;items:NetworkLink[]}[]=[
  {key:"nav0.4.graphs",label:"Graphs",bn:"গ্রাফ",items:[
    {key:"nav0.4.1.0",to:"/network/traffic-graphs",label:"Traffic graphs",bn:"ট্রাফিক গ্রাফ"},
    {key:"nav0.4.1",to:"/network/traffic-analytics",label:"Traffic analytics",bn:"ট্রাফিক বিশ্লেষণ"},
    clientMonitoringLink
  ]},
  {key:"nav0.4.ping",label:"Ping",bn:"পিং",items:[
    {key:"nav0.4.4.2",to:"/network/packet-loss",label:"Packet loss & ping targets",bn:"প্যাকেট লস ও পিং টার্গেট"}
  ]},
  {key:"nav0.4.monitoring",label:"Monitoring",bn:"মনিটরিং",items:[
    {key:"nav0.4.5.1",to:"/network/olt-dashboard",label:"OLT Manager",bn:"OLT ম্যানেজার"},
    {key:"nav0.4.5.2",to:"/network/olt-snmp-monitoring",label:"OLT optical signals",bn:"OLT অপটিক্যাল সিগন্যাল"},
    {key:"nav0.4.5.0",to:"/network/nms",label:"Live NMS & ONU health",bn:"লাইভ NMS ও ONU হেলথ"}
  ]},
  {key:"nav0.4.maps",label:"FTTH GIS Map",bn:"FTTH GIS ম্যাপ",items:[
    {key:"nav0.4.5.5",to:"/network/ftth-gis",label:"GIS map & fiber routes",bn:"GIS ম্যাপ ও ফাইবার রুট"},
    {key:"nav0.4.optical-distribution",to:"/network/optical-distribution",label:"Optical Distribution",bn:"অপটিক্যাল ডিস্ট্রিবিউশন"},
    {key:"nav0.4.0",to:"/network",label:"Network diagram",bn:"নেটওয়ার্ক ডায়াগ্রাম"},
    {key:"nav0.4.5.3.0",to:"/network/router-topology",label:"Router topology",bn:"রাউটার টপোলজি"}
  ]},
  {key:"nav0.4.devices",label:"All Devices",bn:"সব ডিভাইস",items:[
    {key:"nav0.4.7",to:"/network/devices",label:"All devices",bn:"সব ডিভাইস"},
    {key:"nav0.4.4",to:"/modules/mikrotik",label:"MikroTik routers",bn:"MikroTik রাউটার"},
    {key:"nav0.4.6",to:"/modules/switches",label:"Switch inventory",bn:"সুইচ তালিকা"},
    {key:"nav0.4.5",to:"/modules/olts",label:"OLT devices",bn:"OLT ডিভাইস"},
    {key:"nav0.4.5.7",to:"/network/olt-switch",label:"Ports & ONU inspector",bn:"পোর্ট ও ONU পরিদর্শন"},
    {key:"nav0.4.5.3",to:"/network/olt-router-discovery",label:"Discovery",bn:"ডিসকভারি"},
    {key:"network.vpn-nodes",to:"/network/vpn-nodes",label:"VPN Nodes",bn:"VPN নোড"}
  ]}
];
// Network engines live in Settings; their operating views stay in the five workspaces.
export const networkEngineSettings:NetworkLink[]=[
  {key:"ubuntu-collector",to:"/network/collector/ubuntu",label:"Collector",bn:"কালেক্টর"},
  {key:"vendor-mib",to:"/network/collector",label:"Vendor MIB",bn:"ভেন্ডর MIB"}
];
// Context links retain their existing menu identities and policies; Collector
// renders them inside its relevant views rather than adding sidebar entries.
export const networkContextualLinks:NetworkLink[]=[
  {key:"nav0.4.2",to:"/network/ip-management",label:"IP management",bn:"IP ব্যবস্থাপনা"},
  {key:"link.settings-upstream-failover",to:"/settings/upstream-failover",label:"Upstream failover",bn:"আপস্ট্রিম ফেইলওভার"}
];

/** Earlier Branch & POPs pages. They keep their menu identity, role grants and
 * bookmarks, and open from links inside the module instead of the sidebar. */
export const branchContextualLinks:NavItem[]=[
 {to:"/pop/package",catalogIndex:1,label:"Branch Package"},
 {to:"/pop/add",catalogIndex:3,label:"Add POP"},
 {to:"/pop/list",catalogIndex:4,label:"POP List"},
 {to:"/pop/funding",catalogIndex:5,label:"Branch Funding"},
 {to:"/pop/payments",catalogIndex:6,label:"Client PGW Payments"},
 {to:"/pop/settlement",catalogIndex:7,label:"PGW Transaction Settlement"},
 {to:"/pop/notice",catalogIndex:8,label:"Branch Notice"},
 {to:"/finance/reseller-wallets",catalogIndex:9,label:"Prepaid/Postpaid Minus Balance"}
];
export const navGroups: { title: string; items: NavItem[] }[] = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "⌂", end: true },
    { to: "/customers", label: "Clients", icon: "♙", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New Client" },
      { to: "/customers", label: "Client List" },
      { to: "/customers/left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" },
      { to:inactivePendingClientsLink.to,label:inactivePendingClientsLink.label,bn:inactivePendingClientsLink.bn,menuKey:inactivePendingClientsLink.key,end:true }
    ] },
    { to: "/billing/list", label: "Billing", icon: "৳", children: [
      { to: "/billing/list", label: "Billing List" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/billing/payment-settlements", label: "Payment Settlements" },
      { to:"/payments/transfers",label:"Payment Account Transfers",bn:"পেমেন্ট অ্যাকাউন্ট ট্রান্সফার",menuKey:"billing.payment-transfers" },
    ] },
    { to: "/modules/hr-payroll", label: "HRM & Payroll", icon: "♧", children: [
      { to: "/modules/hrm-my-attendance", label: "My Mobile Attendance" },
      { to: "/modules/hrm-my-payslips", label: "My Payslips" },
      { to: "/modules/hrm-payroll-payments", label: "Salary Payment Ledger" },
      { to: "/modules/hrm-final-settlements", label: "Final Settlement" },
      { to: "/modules/leave", label: "Leave Management" },
      { to: "/modules/hrm-attendance-report", label: "Attendance Report" },
      { to: "/modules/hrm-weekly-offs", label: "Weekly Off & Comp Off" },
      { to: "/modules/hrm-staff", label: "Staff Directory" },
      { to: "/modules/hrm-locations", label: "Attendance Locations" },
      { to: "/modules/hrm-attendance-devices", label: "Attendance Devices" },
      { to: "/modules/hrm-device-enrollment", label: "Biometric Device Enrollment" },

      { to: "/modules/events", label: "Events & Holidays" },
      { to: "/modules/affiliation", label: "Affiliation" }
    ] },
    { to: "/network", label: "Network", icon: "⌘", children: networkSections.flatMap(section=>section.items) },
    { to: "/branches", label: "Branch & POPs", icon: "▥", children: [
      {to:"/branches",label:"All Branches & POPs",bn:"সব শাখা ও POP"},
      {to:"/pop/tariff-config",catalogIndex:2,label:"Commission & Tariff Plans",bn:"কমিশন ও ট্যারিফ প্ল্যান"},
      {to:"/pop/customers",menuKey:"branch.customers",label:"POP / Reseller Customers",bn:"POP / রিসেলার গ্রাহক"},
      {to:"/pop/transfers",menuKey:"branch.transfers",label:"Customer Transfers",bn:"গ্রাহক স্থানান্তর"},
      {to:"/pop/bandwidth",menuKey:"branch.bandwidth",label:"Bandwidth Usage",bn:"ব্যান্ডউইথ ব্যবহার"},
      {to:"/pop/wallets",menuKey:"branch.wallets",label:"Wallets & Recharge",bn:"ওয়ালেট ও রিচার্জ"},
      {to:"/pop/renewals",menuKey:"branch.renewals",label:"Day Renew & Auto Commissions",bn:"দিনভিত্তিক রিনিউ ও অটো কমিশন"},
      {to:"/pop/sms",menuKey:"branch.sms",label:"SMS Wallet & Pricing",bn:"SMS ওয়ালেট ও মূল্য"}
    ] },
    { to: "/support", label: "Support & Ticketing", icon: "âœ‰", children: [
      { to: "/modules/tasks", label: "Task Management" }
    ] },
    { to: "/modules/bandwidth-buy", label: "Bandwidth Management", icon: "â‡…", children: [
      { to: "/modules/bandwidth-buy", label: "Bandwidth Buy" },
      { to: "/modules/bandwidth-sale", label: "Bandwidth Sale" }
    ] },
    { to: "/modules/inventory", label: "Inventory & POS", bn:"ইনভেন্টরি ও POS", icon:"▦", children:
      inventoryPanels.map(panel=>({to:panel.policyPath,label:panel.label,bn:panel.bn,menuKey:panel.menuKey,end:true}))
    },
    { to: "/modules/accounting", label: "Accounting & Ledger", icon: "৳", children: [
      { to: "/modules/accounting", label: "Accounting Overview" },
      { to: "/modules/income", label: "Income" },
      { to: "/modules/expense", label: "Expense" },
      { to: "/modules/daily-account", label: "Daily Account" },
      { to:"/finance-controls",label:"Finance Ledger & Archive Controls",bn:"ফাইন্যান্স লেজার ও আর্কাইভ নিয়ন্ত্রণ",menuKey:"accounting.finance-controls" }
    ] },
    { to: "/modules/reports", label: "Report", icon: "▥" },
    { to: "/modules/settings", label: "Settings", icon: "âš™", children: [
      // Preserve the original menu IDs used by published layouts and role grants.
      {to:"/settings",label:"General Settings"},
      {to:"/settings/ai-command-center",label:"AI Command Center",bn:"এআই কমান্ড সেন্টার",menuKey:"settings.ai-command-center"},
      {to:"/settings/master",label:"ISP Settings",bn:"আইএসপি সেটিংস",menuKey:"settings.master"},
      {to:"/settings/ai-constitution",label:"AI & System Rules",bn:"এআই ও সিস্টেম নিয়ম",menuKey:"settings.ai-constitution"},
      {to:"/settings/customizer",catalogIndex:1,label:"Menu Organizer"},
      {to:"/settings/invoice-brand",catalogIndex:2,label:"Invoice settings"},
      {to:"/settings/billing-grace",catalogIndex:3,label:"Billing & Client Form Presets",bn:"বিলিং ও ক্লায়েন্ট প্রিসেট"},
      {to:"/settings/expired-access",menuKey:"settings.expiry-portal",label:"Expiry Portal",bn:"এক্সপায়ারি পোর্টাল"},
      {to:"/settings/software-subscription",catalogIndex:4,label:"Software Subscription"},
      {to:"/settings/automatic-activity",catalogIndex:6,label:"Automatic Activity"},
      {to:"/modules/configuration",catalogIndex:7,label:"Configuration",children:[
        {to:"/configuration/zone",label:"Zone"},
        {to:"/configuration/sub-zone",label:"Sub Zone"},
        {to:"/configuration/box",label:"Box"},
        {to:"/configuration/connection-type",label:"Connection Type"},
        {to:"/configuration/client-type",label:"Client Type"},
        {to:"/configuration/protocol-type",label:"Protocol Type"},
        {to:"/configuration/billing-status",label:"Billing Status"},
        {to:"/configuration/package",label:"Package"},
        {to:"/configuration/district",label:"District"},
        {to:"/configuration/upazila",label:"Upazila"}
      ]},
      {to:"/modules/vas",catalogIndex:8,label:"VAS"},
      {to:"/portal-notices",catalogIndex:10,label:"Customer Portal Notices"},
      {to:"/staff-permissions",catalogIndex:11,label:"App Users & Access"},
      {to:"/security-activity",catalogIndex:12,label:"Security Activity"},
      {to:"/settings/security-audit-monitor",label:"Platform Security Audit Monitor",bn:"প্ল্যাটফর্ম নিরাপত্তা অডিট",menuKey:"settings.security_audit"},
      {to:"/security-geofence",catalogIndex:13,label:"Employee Geo Security"},
      {to:"/settings/list-layout/clients",label:"Client List Settings",catalogIndex:30},
      {to:"/settings/list-layout/billing",label:"Billing List Settings",catalogIndex:31},
      ...networkEngineSettings.map(link=>({...link,menuKey:link.key})),
      {to:"/settings/cache-server",label:"Cache Server Settings",bn:"ক্যাশ সার্ভার সেটিংস",menuKey:"settings.cache-server"},
      {to:"/settings/cache-licenses",label:"Cache Licenses",bn:"ক্যাশ লাইসেন্স",menuKey:"settings.cache-licenses"},
      {to:"/settings/cache-enrollment",label:"Cache Node Enrollment",bn:"ক্যাশ নোড এনরোলমেন্ট",menuKey:"settings.cache-enrollment"},
    ] },
    {to:"/payments",label:"Payments",icon:"৳",menuKey:"payments.workspace",end:true},
    {to:"/modules/sms",label:"SMS",bn:"এসএমএস",icon:"✉",menuKey:"nav0.11.9",end:true},
    { to: "/network/cache-server", label: "Cache Server", bn:"ক্যাশ সার্ভার", icon:"▤", menuKey:"cache.server" },

  ]},
];

