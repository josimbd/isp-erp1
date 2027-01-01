import index from "../config/access-resources.json";
export const resources:Record<string,{label:string;parent:string;path:string}>=index;
export const presets=["None (Hide)","Read","Write","Full Access"];
export const denial=[
 "403 Access Denied: এই মডিউল বা পেজটি দেখার অনুমতি আপনার নেই।",
 "Read-Only Access: আপনার শুধুমাত্র তথ্য দেখার (Read) অনুমতি আছে। পরিবর্তন বা এক্সপোর্ট করার অনুমতি নেই।",
 "Write Permission Limited: আপনি তথ্য যোগ বা এডিট করতে পারবেন, কিন্তু ডিলিট, এক্সপোর্ট বা সেটিংস পরিবর্তনের অনুমতি নেই।"
];
export function forbidden(message=denial[0],requiredPermission?:string){
 return Response.json({success:false,error:message,message,...(requiredPermission?{required_permission:requiredPermission}:{})},{status:403,headers:{"Cache-Control":"private, no-store"}});
}
const byPath=new Map(Object.entries(resources).filter(([,r])=>r.path).map(([k,v])=>[v.path.toLowerCase(),k]));
const aliases:Record<string,string>={
 "/api/cache/download":"/settings/cache-enrollment","/api/superadmin/cache-enrollment":"/settings/cache-enrollment",
 "/api/cache/storage":"/network/cache-server",
 "/api/cache/nodes":"/network/cache-server","/api/cache/rules":"/network/cache-server","/api/cache/stats":"/network/cache-server","/api/cache/router-script":"/network/cache-server","/api/cache/client-bypass":"/customers","/api/superadmin/cache-licenses":"/settings/cache-licenses",
 "/api/ai-command":"/settings/ai-command-center",
 "/network/optical-distribution":"/network/ftth-gis","/settings/optical-distribution":"/network/ftth-gis","/api/optical":"/network/ftth-gis",
 "/payments/bkash-v2":"/settings/payments/bkash-v2","/payments/bkash-paybill-v14":"/settings/payments/bkash-paybill-v14",
 "/api/payment-reassignments":"/billing/payment-matching",
 "/api/payment-reassignment-approvals":"/billing/payment-matching",
 "/api/payments":"/billing/collections","/api/invoices":"/billing/list","/api/monthly-billing-settings":"/billing/list",
 "/api/hrm/payroll-advances":"/modules/hrm-payroll-payments",
 "/api/hrm/staff-account":"/staff-permissions","/api/hrm/staff-activity":"/staff-permissions",
 "/api/roles/permissions":"/staff-permissions","/api/staff/roles":"/staff-permissions","/api/hrm/staff-permissions":"/staff-permissions",
 "/api/dashboard":"/","/api/dashboard-layout":"/","/api/customers-bulk-preview":"/customers/bulk-import",
 "/api/jos-inventory":"/modules/inventory","/api/sms-send":"/modules/sms","/api/sms-logs":"/modules/sms",
 "/api/bkash-paybill-v14/settings":"/settings/payments/bkash-paybill-v14","/api/backup-settings":"/backup-settings",
 "/api/backup-preflight":"/backup-settings","/api/olt-switches":"/network/olt-switch","/api/collector":"/network/collector",
 "/api/mikrotik":"/modules/mikrotik","/api/payments/bkash-v2":"/settings/payments/bkash-v2",
 "/api/payments/provider-profile":"/settings/payments","/api/payments/approvals":"/payments/approvals"
};
export function resourceOf(url:string){
 let path=decodeURIComponent(url.split(/[?#]/)[0]).toLowerCase().replace(/\/+/g,"/").replace(/\/+$/,"").replace(/\.data$/,"")||"/";
 if(path==="/_root")return "page.dashboard";
 do{
  const canonical=Object.hasOwn(aliases,path)?aliases[path]:path.replace(/^\/api\//,"/");
  const id=byPath.get(canonical);
  if(id)return id;
  path=path.slice(0,path.lastIndexOf("/"));
 }while(path);
 return "";
}
export function allowedLevel(level:(k:string)=>number,key:string){
 let n=3;
 for(let k=key;k&&Object.hasOwn(resources,k);k=resources[k].parent)n=Math.min(n,level(k));
 return n;
}
export function actionLevel(permission:string){
 const last=permission.split(".").at(-1)||"";
 if(permission==="cache.server.bypass")return 2;
 if(/^(view|read|list|history|search|status)$/.test(last))return 1;
 if(/^(create|add|edit|update|create_invoice)$/.test(last)&&!/(settings|credential|permission|roles|config)/.test(permission))return 2;
 return 3;
}


/** Menu that owns an action. An area without an entry stays unassigned, so callers can still list it. */
export const actionAreas:Record<string,string>={
 customers:"/customers",payments:"/billing/collections",payment:"/settings/payments",billing:"/billing/list",
 ai:"/settings/ai-command-center",network:"/network",backup:"/backup-settings",inventory:"/modules/inventory",hrm:"/modules/hr-payroll",
 sms:"/modules/sms",roles:"/staff-permissions",branches:"/branches"
};
export function actionPage(permission:string){
 const area=permission.split(".")[0];
 return area==="dashboard"?"page.dashboard":Object.hasOwn(actionAreas,area)?resourceOf(actionAreas[area]):"";
}
export const levelAllows=(permission:string,level:number)=>level>=3||level>0&&actionLevel(permission)<=level;

export function checkAction(level:number,method:string,permission:string|null){
 if(method==="GET"||method==="HEAD")return level>=1;
 if(method==="DELETE"||!permission)return level>=3;
 return level>=Math.max(2,actionLevel(permission));
}
