export type NavItem = { to: string; label: string; bn?:string; menuKey?:string; icon?: string; catalogIndex?:number; end?: boolean; children?: NavItem[] };

export const mikrotikDestinations = [
  {to:"/modules/mikrotik", label:"Router Agent Create / Manage"},
  {to:"/modules/mikrotik/telemetry/setup", label:"Router Telemetry Setup", anchor:"#mikrotik-agent-setup"},
  {to:"/modules/mikrotik/telemetry/live", label:"Live Telemetry & Ping", anchor:"#mikrotik-operations"},
  {to:"/network/packet-loss", label:"Packet Loss History", catalogIndex:2}
] as const;

export const mikrotikMenuItems=mikrotikDestinations.filter(link=>"catalogIndex" in link);

type NetworkLink = {key:string;to:string;label:string;bn:string};
export const inactivePendingClientsLink:NetworkLink={key:"nav0.1.inactive-pending",to:"/customers/inactive-pending",label:"Pending & Inactive List",bn:"à¦…à¦ªà§‡à¦•à§à¦·à¦®à¦¾à¦£ à¦“ à¦¨à¦¿à¦·à§à¦•à§à¦°à¦¿à§Ÿ à¦—à§à¦°à¦¾à¦¹à¦• à¦¤à¦¾à¦²à¦¿à¦•à¦¾"};
export const clientMonitoringLink:NetworkLink={key:"nav0.4.3",to:"/network/online-clients",label:"Client Monitoring List",bn:"à¦—à§à¦°à¦¾à¦¹à¦• à¦®à¦¨à¦¿à¦Ÿà¦°à¦¿à¦‚ à¦¤à¦¾à¦²à¦¿à¦•à¦¾"};
// The Worker requires network.view and the page loader also checks client access.
export function canVisitClientMonitoring(role:string|null|undefined,permissions:readonly string[]){
  return Boolean(role)&&(permissions.includes("*")||permissions.includes("network.view")&&
    (role==="admin"||role==="super_admin"||permissions.includes("customers.view")||permissions.includes("customers.list")));
}
export const networkSections:{key:string;label:string;bn:string;items:NetworkLink[]}[]=[
  {key:"nav0.4.graphs",label:"Graphs",bn:"à¦—à§à¦°à¦¾à¦«",items:[
    {key:"nav0.4.1.0",to:"/network/traffic-graphs",label:"Traffic graphs",bn:"à¦Ÿà§à¦°à¦¾à¦«à¦¿à¦• à¦—à§à¦°à¦¾à¦«"},
    {key:"nav0.4.1",to:"/network/traffic-analytics",label:"Traffic analytics",bn:"à¦Ÿà§à¦°à¦¾à¦«à¦¿à¦• à¦¬à¦¿à¦¶à§à¦²à§‡à¦·à¦£"},
    clientMonitoringLink
  ]},
  {key:"nav0.4.ping",label:"Ping",bn:"à¦ªà¦¿à¦‚",items:[
    {key:"nav0.4.4.2",to:"/network/packet-loss",label:"Packet loss & ping targets",bn:"à¦ªà§à¦¯à¦¾à¦•à§‡à¦Ÿ à¦²à¦¸ à¦“ à¦ªà¦¿à¦‚ à¦Ÿà¦¾à¦°à§à¦—à§‡à¦Ÿ"}
  ]},
  {key:"nav0.4.monitoring",label:"Monitoring",bn:"à¦®à¦¨à¦¿à¦Ÿà¦°à¦¿à¦‚",items:[
    {key:"nav0.4.5.1",to:"/network/olt-dashboard",label:"OLT Manager",bn:"OLT à¦®à§à¦¯à¦¾à¦¨à§‡à¦œà¦¾à¦°"},
    {key:"nav0.4.5.2",to:"/network/olt-snmp-monitoring",label:"OLT optical signals",bn:"OLT à¦…à¦ªà¦Ÿà¦¿à¦•à§à¦¯à¦¾à¦² à¦¸à¦¿à¦—à¦¨à§à¦¯à¦¾à¦²"},
    {key:"nav0.4.5.0",to:"/network/nms",label:"Live NMS & ONU health",bn:"à¦²à¦¾à¦‡à¦­ NMS à¦“ ONU à¦¹à§‡à¦²à¦¥"}
  ]},
  {key:"nav0.4.maps",label:"FTTH GIS Map",bn:"FTTH GIS à¦®à§à¦¯à¦¾à¦ª",items:[
    {key:"nav0.4.5.5",to:"/network/ftth-gis",label:"GIS map & fiber routes",bn:"GIS à¦®à§à¦¯à¦¾à¦ª à¦“ à¦«à¦¾à¦‡à¦¬à¦¾à¦° à¦°à§à¦Ÿ"},
    {key:"nav0.4.0",to:"/network",label:"Network diagram",bn:"à¦¨à§‡à¦Ÿà¦“à§Ÿà¦¾à¦°à§à¦• à¦¡à¦¾à§Ÿà¦¾à¦—à§à¦°à¦¾à¦®"},
    {key:"nav0.4.5.3.0",to:"/network/router-topology",label:"Router topology",bn:"à¦°à¦¾à¦‰à¦Ÿà¦¾à¦° à¦Ÿà¦ªà§‹à¦²à¦œà¦¿"}
  ]},
  {key:"nav0.4.devices",label:"All Devices",bn:"à¦¸à¦¬ à¦¡à¦¿à¦­à¦¾à¦‡à¦¸",items:[
    {key:"nav0.4.7",to:"/network/devices",label:"All devices",bn:"à¦¸à¦¬ à¦¡à¦¿à¦­à¦¾à¦‡à¦¸"},
    {key:"nav0.4.4",to:"/modules/mikrotik",label:"MikroTik routers",bn:"MikroTik à¦°à¦¾à¦‰à¦Ÿà¦¾à¦°"},
    {key:"nav0.4.6",to:"/modules/switches",label:"Switch inventory",bn:"à¦¸à§à¦‡à¦š à¦¤à¦¾à¦²à¦¿à¦•à¦¾"},
    {key:"nav0.4.5",to:"/modules/olts",label:"OLT devices",bn:"OLT à¦¡à¦¿à¦­à¦¾à¦‡à¦¸"},
    {key:"nav0.4.5.7",to:"/network/olt-switch",label:"Ports & ONU inspector",bn:"à¦ªà§‹à¦°à§à¦Ÿ à¦“ ONU à¦ªà¦°à¦¿à¦¦à¦°à§à¦¶à¦¨"},
    {key:"nav0.4.5.3",to:"/network/olt-router-discovery",label:"Discovery",bn:"à¦¡à¦¿à¦¸à¦•à¦­à¦¾à¦°à¦¿"},
    {key:"network.vpn-nodes",to:"/network/vpn-nodes",label:"VPN Nodes",bn:"VPN à¦¨à§‹à¦¡"}
  ]}
];
// Network engines live in Settings; their operating views stay in the five workspaces.
export const networkEngineSettings:NetworkLink[]=[
  {key:"ubuntu-collector",to:"/network/collector/ubuntu",label:"Collector",bn:"à¦•à¦¾à¦²à§‡à¦•à§à¦Ÿà¦°"},
  {key:"vendor-mib",to:"/network/collector",label:"Vendor MIB",bn:"à¦­à§‡à¦¨à§à¦¡à¦° MIB"}
];
// Context links retain their existing menu identities and policies; Collector
// renders them inside its relevant views rather than adding sidebar entries.
export const networkContextualLinks:NetworkLink[]=[
  {key:"nav0.4.2",to:"/network/ip-management",label:"IP management",bn:"IP à¦¬à§à¦¯à¦¬à¦¸à§à¦¥à¦¾à¦ªà¦¨à¦¾"},
  {key:"link.settings-upstream-failover",to:"/settings/upstream-failover",label:"Upstream failover",bn:"à¦†à¦ªà¦¸à§à¦Ÿà§à¦°à¦¿à¦® à¦«à§‡à¦‡à¦²à¦“à¦­à¦¾à¦°"}
];

export const navGroups: { title: string; items: NavItem[] }[] = [
  { title: "MAIN MENU", items: [
    { to: "/", label: "Dashboard", icon: "âŒ‚", end: true },
    { to: "/customers", label: "Clients", icon: "â™™", children: [
      { to: "/customers/requests", label: "New Request" },
      { to: "/customers/new", label: "Add New Client" },
      { to: "/customers", label: "Client List" },
      { to: "/customers/left", label: "Left Client" },
      { to: "/customers/scheduler", label: "Scheduler" },
      { to: "/customers/change-requests", label: "Change Request" },
      { to: "/modules/client-portal-manage", label: "Portal Manage" },
      { to:inactivePendingClientsLink.to,label:inactivePendingClientsLink.label,bn:inactivePendingClientsLink.bn,menuKey:inactivePendingClientsLink.key,end:true }
    ] },
    { to: "/billing/list", label: "Billing", icon: "à§³", children: [
      { to: "/billing/list", label: "Billing List" },
      { to: "/billing/collections", label: "Daily Bill Collection" },
      { to: "/billing/payment-settlements", label: "Payment Settlements" },
    ] },
    { to: "/modules/hr-payroll", label: "HRM & Payroll", icon: "â™§", children: [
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
    { to: "/network", label: "Network", icon: "âŒ˜", children: networkSections.flatMap(section=>section.items) },
    { to: "/branches", label: "Branch & POPs", icon: "â–¥", children: [
      {to:"/branches",label:"Branch"},
      {to:"/pop/package",label:"Branch Package"},
      {to:"/pop/tariff-config",label:"Package Tariff Matrix"},
      {to:"/pop/add",label:"Add Branch"},
      {to:"/pop/list",label:"Branch List"},
      {to:"/pop/funding",label:"Branch Funding"},
      {to:"/pop/payments",label:"Client PGW Payments"},
      {to:"/pop/settlement",label:"PGW Transaction Settlement"},
      {to:"/pop/notice",label:"Branch Notice"},
      {to:"/finance/reseller-wallets",label:"Prepaid/Postpaid Minus Balance"}
    ] },
    { to: "/support", label: "Support & Ticketing", icon: "âœ‰", children: [
      { to: "/modules/tasks", label: "Task Management" }
    ] },
    { to: "/modules/bandwidth-buy", label: "Bandwidth Management", icon: "â‡…", children: [
      { to: "/modules/bandwidth-buy", label: "Bandwidth Buy" },
      { to: "/modules/bandwidth-sale", label: "Bandwidth Sale" }
    ] },
    { to: "/modules/inventory", label: "Inventory & POS", bn:"à¦‡à¦¨à¦­à§‡à¦¨à§à¦Ÿà¦°à¦¿ à¦“ POS", icon: "â–¦", children: [
      { to: "/inventory/industry", label: "Industry Catalog (25)", bn: "২৫-ইন্ডাস্ট্রি ক্যাটালগ" },
      { to: "/inventory/pos", label: "Walk-in & Client Sales", bn:"à¦“à§Ÿà¦¾à¦•-à¦‡à¦¨ à¦“ à¦—à§à¦°à¦¾à¦¹à¦• à¦¬à¦¿à¦•à§à¦°à¦¿", menuKey:"link.inventory-pos" },
      { to: "/modules/inventory", label: "Stock-In & Serials", bn:"à¦¸à§à¦Ÿà¦• à¦“ à¦¸à¦¿à¦°à¦¿à§Ÿà¦¾à¦²", menuKey:"inventory.stock-serials" },
      { to: "/inventory/vendors", label: "Vendors & Suppliers", bn: "ভেন্ডর ও সরবরাহকারী", menuKey:"inventory.vendors" },
      { to: "/inventory/customers", label: "Customers & Campaigns", bn:"à¦—à§à¦°à¦¾à¦¹à¦• à¦“ à¦ªà§à¦°à¦šà¦¾à¦°à¦£à¦¾", menuKey:"inventory.customer-crm" },
      { to: "/settings/enterprise-control", label: "Enterprise Control & Setup", bn:"à¦à¦¨à§à¦Ÿà¦¾à¦°à¦ªà§à¦°à¦¾à¦‡à¦œ à¦¨à¦¿à§Ÿà¦¨à§à¦¤à§à¦°à¦£ à¦“ à¦¸à§‡à¦Ÿà¦†à¦ª", menuKey:"inventory.enterprise-setup" }
    ] },
    { to: "/modules/accounting", label: "Accounting & Ledger", icon: "à§³", children: [
      { to: "/modules/accounting", label: "Accounting Overview" },
      { to: "/modules/income", label: "Income" },
      { to: "/modules/expense", label: "Expense" },
      { to: "/modules/daily-account", label: "Daily Account" }
    ] },
    { to: "/modules/reports", label: "Report", icon: "â–¥" },
    { to: "/modules/settings", label: "Settings", icon: "âš™", children: [
      // Preserve the original menu IDs used by published layouts and role grants.
      {to:"/settings",label:"General Settings"},
      {to:"/settings/master",label:"Master Settings",bn:"à¦®à¦¾à¦¸à§à¦Ÿà¦¾à¦° à¦¸à§‡à¦Ÿà¦¿à¦‚à¦¸",menuKey:"settings.master"},
      {to:"/settings/customizer",catalogIndex:1,label:"Menu Organizer"},
      {to:"/settings/invoice-brand",catalogIndex:2,label:"Invoice settings"},
      {to:"/settings/billing-grace",catalogIndex:3,label:"Default grace period"},
      {to:"/settings/software-subscription",catalogIndex:4,label:"Software Subscription"},
      {to:"/settings/payments",catalogIndex:5,label:"Payment Gateways"},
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
      {to:"/modules/sms",catalogIndex:9,label:"SMS Service"},
      {to:"/portal-notices",catalogIndex:10,label:"Customer Portal Notices"},
      {to:"/staff-permissions",catalogIndex:11,label:"Staff & Permissions"},
      {to:"/security-activity",catalogIndex:12,label:"Security Activity"},
      {to:"/security-geofence",catalogIndex:13,label:"Employee Geo Security"},
      {to:"/settings/list-layout/clients",label:"Client List Settings",catalogIndex:30},
      {to:"/settings/list-layout/billing",label:"Billing List Settings",catalogIndex:31},
      ...networkEngineSettings.map(link=>({...link,menuKey:link.key})),
    ] },


  ]},
];

