export const masterGroups = [
 {id:"company",en:"Company & General",bn:"প্রতিষ্ঠান ও সাধারণ"},
 {id:"billing",en:"Billing & Payments",bn:"বিলিং ও পেমেন্ট"},
 {id:"server",en:"Server, Collector, Proxy & Storage",bn:"সার্ভার, কালেক্টর, প্রক্সি ও স্টোরেজ"},
 {id:"network",en:"Network & Area Configuration",bn:"নেটওয়ার্ক ও এলাকা"},
 {id:"notifications",en:"Notifications, Lists & Reports",bn:"নোটিফিকেশন, তালিকা ও রিপোর্ট"},
 {id:"staff",en:"Staff, Security & UI Studio",bn:"স্টাফ, নিরাপত্তা ও ডিজাইন"},
] as const;
export type MasterGroupId=(typeof masterGroups)[number]["id"];
export type PlatformSettingsArea="subscription"|"collector"|"storage"|"recovery"|"server_console"|"ai_operations"|"ui_studio";
export const mobileSettingsPaths=["/mobile-app","/downloads/android","/settings/mobile-presentation"] as const;
export function isMobileSettingsLink(to:string){
 const path=to.split(/[?#]/,1)[0].replace(/\/$/,"");
 return mobileSettingsPaths.some(x=>path===x||path.startsWith(x+"/"))||/\/[^/]+\.apk$/i.test(path);
}
export const platformSettingsRoutes:Readonly<Record<string,PlatformSettingsArea>>={
 "/settings/software-subscription":"subscription",
 "/network/collector/ubuntu":"collector",
 "/settings/server-console":"server_console",
 "/settings/ai-operations":"ai_operations",
 "/storage-governance":"storage",
 "/settings/disaster-recovery":"recovery",
 "/settings/customizer":"ui_studio",
 "/settings/nocode-studio":"ui_studio",
};
export function settingsAreaForPath(pathname:string):PlatformSettingsArea|undefined{
 let path=pathname;
 try{path=decodeURIComponent(path);}catch{return;}
 path=path.replace(/\/+$/,"").replace(/\.data$/,"").toLowerCase();
 return platformSettingsRoutes[path];
}
export const masterGroupTargets:Readonly<Record<MasterGroupId,readonly string[]>>={
 company:["/settings","/modules/settings","/settings/software-subscription","/settings/software-subscription#license-manager","/portal-notices","/modules/vas"],
 billing:["/settings/payments","/settings/payments/bkash-paybill-v14","/settings/payments#nagad","/settings/payments?tab=mfs","/billing/payment-settlements","/settings/invoice-brand","/settings/billing-grace","/settings/automatic-activity","/finance/reseller-wallets","/finance/journal"],
 server:["/settings/network-connectors","/network/collector/ubuntu","/network/collector/ubuntu?view=vms","/network/collector/ubuntu?view=docker","/settings/server-console","/storage-governance","/btrc/settings","/backup-settings","/settings/disaster-recovery"],
 network:["/settings/upstream-failover","/network/collector","/configuration/zone","/configuration/sub-zone","/configuration/box","/configuration/district","/configuration/upazila","/configuration/package","/configuration/protocol-type","/configuration/connection-type","/configuration/client-type","/configuration/billing-status","/network/ip-management"],
 notifications:["/modules/sms","/settings/sms-management","/settings/list-layout/clients","/settings/list-layout/billing","/settings/master#report-export-controls"],
 staff:["/staff-permissions","/settings/ai-operations","/settings/attendance-shifts","/security-geofence","/settings/master#login-location","/security-activity","/field/tasks","/settings/customizer?tab=menu","/settings/nocode-studio?tab=menu","/settings/nocode-studio?tab=card","/settings/nocode-studio?tab=inspect","/settings/nocode-studio?tab=field","/modules/settings#appearance-display","/settings/nocode-studio?tab=theme","/settings/nocode-studio?tab=text","/settings/nocode-studio"],
};
export function groupMasterRows<T extends {href:string}>(rows:readonly T[]){
 const byHref=new Map<string,T>();
 for(const row of rows)if(!isMobileSettingsLink(row.href)&&!byHref.has(row.href))byHref.set(row.href,row);
 if(byHref.has("/settings"))byHref.delete("/modules/settings");
 const known=new Set(Object.values(masterGroupTargets).flat());
 return masterGroups.map(group=>({...group,rows:[
  ...masterGroupTargets[group.id].flatMap(href=>byHref.has(href)?[byHref.get(href)!]:[]),
  ...(group.id==="staff"?[...byHref.values()].filter(row=>!known.has(row.href)&&row.href!=="/modules/configuration"):[]),
 ]})).filter(group=>group.rows.length);
}

/** Machine callbacks and scoped read-only telemetry keep their current auth. */
export function protectedPlatformRequest(pathname:string,method:string,query:URLSearchParams){
 let path=pathname;
 try{path=decodeURIComponent(path);}catch{return false;}
 path=path.toLowerCase().replace(/\/+$/,"").replace(/\.data$/,"");
 const area=settingsAreaForPath(path);
 if(area&&area!=="ui_studio")return true;
 const read=method==="GET"||method==="HEAD";
 if(path==="/api/collector/hosts")return !(read&&query.has("telemetry")&&!query.has("origins")&&!query.has("retention"));
 return path==="/api/backup-preflight"||path==="/api/collector/automation"||path==="/api/collector/evidence"||path==="/api/collector/profiles"&&!read;
}
