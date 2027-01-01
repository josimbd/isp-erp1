// Regenerate when adding navigation routes or built-in dashboard renderers.
import {readFileSync,writeFileSync} from "node:fs";
import {navGroups,branchContextualLinks,networkContextualLinks,networkEngineSettings,networkSections,mikrotikDestinations} from "../app/lib/ui-navigation.ts";
import {SALARY_ADVANCE_PERMISSIONS} from "../app/lib/hrm-salary-advance-permissions.ts";
import {AI_COMMAND_PERMISSIONS} from "../app/lib/ai-command/permissions.ts";
import {billingVatPermission} from "../app/lib/billing-discount.ts";
const entries={};
const itemKey=path=>"page."+(path==="/"?"dashboard":path.slice(1).replace(/[^a-zA-Z0-9_.:-]/g,"-"));
function add(items,parent=""){
 for(const item of items){
  const key=itemKey(item.to);
  entries[key]??={label:item.label,path:item.to,parent:parent===key?"":parent};
  if(item.children)add(item.children,key);
 }
}
for(const group of navGroups)add(group.items);
add(branchContextualLinks,"page.branches");
for(const section of networkSections)add(section.items);
add([...networkContextualLinks,...networkEngineSettings,...mikrotikDestinations]);
const read=p=>readFileSync(new URL(p,import.meta.url),"utf8");
const dashboard=read("../app/routes/_index.tsx");
const pageNames=JSON.parse(read("../app/config/access-page-names.json"));
for(const [,path] of read("../app/routes.ts").matchAll(/route\("([^"]+)"/g)){
 if(/^(api|client|downloads|verify|login|forgot-password|install|ui-assets|team-access)(\/|$)/.test(path)||/[:*]/.test(path))continue;
 add([{to:"/"+path,label:pageNames[path]??path.replaceAll("-"," ")}]);
}
for(const [,key,label] of dashboard.matchAll(/\{id:"([^"]+)",label:"([^"]+)",allowed:/g))entries["widget."+key]={label,path:"",parent:"page.dashboard"};
for(const match of dashboard.matchAll(/const (?:cards|financeCards)=\[([\s\S]*?)\n  \]/g)){
 for(const [,title] of match[1].matchAll(/^\s*\["([^"]+)"/gm))card(title);
}
function card(title){
 entries["card."+title.toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"")]={label:title,path:"",parent:"page.dashboard"};
}
card("Overdue Clients");card("Expiring Clients");
entries["widget.central-overview"]={label:"Central overview",path:"",parent:"page.dashboard"};
writeFileSync(new URL("../app/config/access-resources.json",import.meta.url),JSON.stringify(entries,null,2)+"\n");

const permissionSource=read("../workers/app.ts");
const gateway=permissionSource.split("function requiredPermission(")[1].split("\n}")[0];
const permissionKeys=new Set(Array.from(gateway.matchAll(/["']([a-z_]+(?:\.[a-z_]+)+)["']/g),match=>match[1]).filter(k=>!k.endsWith(".data")));
for(const file of ["../app/routes/settings.nocode-studio.tsx","../app/routes/settings-customizer.tsx","../app/routes/team-access.tsx","../app/routes/_index.tsx","../app/routes/billing-list.tsx","../app/routes/daily-collection.tsx","../app/routes/customers._index.tsx","../app/routes/settings-payments.tsx","../app/routes/module-placeholder.tsx","../app/routes/branches.tsx","../app/routes/api.sms-send.tsx"]){
 for(const [,key] of read(file).matchAll(/hasPermission\([^,]+,\s*["']([a-z_]+(?:\.[a-z_]+)+)["']/g))permissionKeys.add(key);
}
for(const key of [...AI_COMMAND_PERMISSIONS,...SALARY_ADVANCE_PERMISSIONS,billingVatPermission])permissionKeys.add(key);
writeFileSync(new URL("../app/config/access-actions.json",import.meta.url),JSON.stringify([...permissionKeys].sort(),null,2)+"\n");
