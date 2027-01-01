import assert from "node:assert/strict";
import {stripTypeScriptTypes} from "node:module";
import {readFileSync} from "node:fs";
const read=p=>readFileSync(p,"utf8");
const shell=read("app/components/StudioShell.tsx");
const nav=stripTypeScriptTypes(shell.slice(shell.indexOf("const studio="),shell.indexOf("export function StudioShell")).replace("export function","function"));
const visible=Function(nav+";return studioSections")();
const admin={platformOwner:true,canManageTeam:true,sessionPermissions:["*"]};
const labels=visible("brand",admin);
assert.deepEqual(labels.map(row=>row[0]),["brand","menu","card","field","access"]);
assert.ok(labels.every(row=>row[1]&&/[\u0980-\u09ff]/.test(row[2])));
assert.equal(visible("brand",admin,true).length,0);
assert.equal(visible("access",{canManageTeam:true}).length,1);
assert.deepEqual(visible("brand",{...admin,hiddenMenuPaths:["/settings/nocode-studio","/team-access"]}).map(r=>r[0]),["brand"]);
assert.equal(visible("brand",{...admin,canManageTeam:false,sessionPermissions:["ui.customize"]}).length,1);
const payment=read("app/routes/settings-payments.tsx"),css=read("app/styles/studio-shell.css").replaceAll(".pg-page:where(.studio-shell)",".pg-page").replaceAll(":where(.studio-shell) ","").replaceAll(":where(.studio-shell)","");
for(const selector of [".pg-page",".pg-split",".pg-detail",".pg-master",".pg-master-title",".pg-page .pg-list-item",".pg-page .pg-primary"]){
 const at=payment.indexOf(selector+"{");
 assert.ok(at>0&&css.includes(payment.slice(at,payment.indexOf("}",at)+1)),selector);
}
for(const row of labels)assert.match(row[3],/^\/(settings\/(customizer|nocode-studio\?tab=(menu|card|field))|team-access)$/);
const restore=read("app/components/RestoreSectionDefaults.tsx");
assert.ok(restore.includes('type="button"')&&restore.indexOf("window.confirm")<restore.indexOf("await restore()"));
assert.ok(!restore.includes("fetch("));
for(const name of ["team-access","settings-customizer","settings.nocode-studio","settings.payments.bkash-v2","settings.payments.bkash-paybill-v14","module-placeholder"])
 assert.ok(read("app/routes/"+name+".tsx").includes("<RestoreSectionDefaults"),name);
console.log("PASS studio navigation, narrow editor, hidden routes, bilingual labels, gateway layout parity and scoped restore bindings");

// Desktop Payment Gateways uses the native vertical provider list, not a card grid.
const referenceWorkspaces=read("app/styles/reference-workspaces.css");
assert.doesNotMatch(referenceWorkspaces,/\.j-shell \.pg-page \.pg-master\s*\{[^}]*grid-template-columns/);
assert.doesNotMatch(referenceWorkspaces,/\.j-shell \.pg-page \.pg-split\s*\{[^}]*grid-template-columns/);
assert.match(payment,/@media\(min-width:1024px\)\{\.pg-split\{flex-direction:row;align-items:flex-start\}\.pg-master\{flex:0 0 20%;min-width:210px;max-width:250px\}\}/);
