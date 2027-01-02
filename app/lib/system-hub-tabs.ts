import type {HubSection} from "./system-hub-projections.server";
/** Command-center tabs. Every section belongs to exactly one tab; the first section opens the tab. */
export const hubTabs=[
 {id:"branding",label:"White-label Branding",sections:["branding"]},
 {id:"billing",label:"Billing & VAT Defaults",sections:["billing"]},
 {id:"collectors",label:"MikroTik / SNMP / OLT Collectors",sections:["collector"]},
 {id:"pop-policy",label:"POP Global Policy",sections:["pop-policy"]},
 {id:"gateways",label:"Gateways, SMS & WhatsApp",sections:["gateway-center","sms-resale","gateways"]},
 {id:"hrm",label:"HRM & Kiosk Defaults",sections:["hrm"]},
 {id:"license",label:"License & Audit Logs",sections:["overview","audit","sessions","vault","backup","storage","security-monitor","module-health","isp-packages","release-tracker"]},
 {id:"ai",label:"AI Training & Rules",sections:["ai-training","constitution"]},
] as const satisfies readonly {id:string;label:string;sections:readonly HubSection[]}[];
export type HubTab=typeof hubTabs[number];
export const hubTabOf=(section:HubSection):HubTab=>hubTabs.find(tab=>(tab.sections as readonly HubSection[]).includes(section))??hubTabs[6];
