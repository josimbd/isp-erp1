import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
function load(path, deps = {}) {
  const code = ts.transpileModule(read(path), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  }, reportDiagnostics: true });
  assert.deepEqual(code.diagnostics, [], path);
  const exports = {};
  new vm.Script(code.outputText, { filename: path }).runInNewContext({
    exports, React, Response, Request, crypto, require(id) {
      if (!Object.hasOwn(deps, id)) throw Error("Unexpected dependency " + id);
      return deps[id];
    },
  });
  return exports;
}
const a = load("app/lib/erp-appearance.ts");
const { DEFAULT_APPEARANCE_CONFIG: defaults, SHORTCUT_PLACEMENTS: pins } = a;
assert.equal(defaults.fontScale, 100);
assert.equal(defaults.primary, "#0088CC");
assert.equal(defaults.accent, "#5B1B6B");
const { connectionButton: defaultSwitch, ...legacyStudio } = defaults;
assert.equal(a.validAppearanceStudio(legacyStudio), true, "Old Studio records stay valid");
assert.equal(defaultSwitch.size, "standard");
assert.equal(defaultSwitch.style, "rounded");
assert.equal(a.connectionButtonTokens()["--connection-switch-width"], "56px");
for (const [size, width, height, knob, font] of [["compact",44,20,14,9],["standard",56,26,20,11],["large",70,32,26,12]]) {
  for (const style of ["rounded","square","tactile"]) {
    const connectionButton = {size,style,onColor:"#FFFF00",offColor:"#112233"};
    assert.equal(a.validAppearanceStudio({...defaults,connectionButton}),true);
    const tokens=a.connectionButtonTokens(connectionButton);
    assert.deepEqual(["width","height","knob","font"].map(k=>tokens["--connection-switch-"+k]),[width,height,knob,font].map(n=>n+"px"));
    assert.equal(tokens["--connection-switch-radius"],style==="square"?"4px":"999px");
    assert.equal(tokens["--connection-switch-shadow"]==="none",style!=="tactile");
    assert.equal(tokens["--connection-switch-on-ink"],"#000000");
    assert.equal(tokens["--connection-switch-off-ink"],"#FFFFFF");
    assert.equal(tokens["--connection-switch-on"],"#FFFF00");
    assert.equal(tokens["--connection-switch-off"],"#112233");
    for(const mode of ["light","dark"]) {
      const nonSwitch = input => Object.fromEntries(Object.entries(a.appearanceTokens(input,mode)).filter(([key])=>!key.startsWith("--connection-switch-")));
      assert.deepEqual(nonSwitch({...defaults,connectionButton}),nonSwitch(defaults));
    }
  }
}
for(const invalid of [null,[],{...defaultSwitch,size:"huge"},{...defaultSwitch,style:"css"},{...defaultSwitch,onColor:"red;display:none"},{...defaultSwitch,offColor:"#fff"},{...defaultSwitch,pendingColor:"#000000"}]) {
  assert.equal(a.validAppearanceStudio({...defaults,connectionButton:invalid}),false);
}
const overrides = { width: 84, height: 36, circleSize: 28, fontSize: 13, onTextColor: "#D1FAE5", offTextColor: "#FEE2E2" };
const customSwitch = { ...defaultSwitch, onColor: "#064E3B", offColor: "#7F1D1D", ...overrides };
assert.equal(a.validConnectionButtonDesign(customSwitch), true);
assert.equal(a.lowConnectionContrast(customSwitch), false);
assert.equal(a.lowConnectionContrast({...customSwitch,offTextColor:customSwitch.offColor}), true);
for (const mode of ["light","dark"]) {
  const tokens = a.appearanceTokens({...defaults,connectionButton:customSwitch}, mode);
  assert.deepEqual(["width","height","knob","font","on","on-ink","off","off-ink"].map(k=>tokens["--connection-switch-"+k]),
    ["84px","36px","28px","13px","#064E3B","#D1FAE5","#7F1D1D","#FEE2E2"]);
}
const badOverrides = [
  {width:43}, {width:97}, {width:"56"}, {width:51.5}, {height:19}, {height:41},
  {circleSize:13}, {circleSize:35}, {height:20,circleSize:15}, {width:44,circleSize:15},
  {fontSize:8}, {fontSize:15}, {width:44,fontSize:10}, {fontSize:"11px"},
  {onTextColor:"var(--text)"}, {offTextColor:"#fff"}, {onTextColor:null}, {onTextColor:"#ff00ff;display:none"}
];
for(const invalid of badOverrides) {
  assert.equal(a.validConnectionButtonDesign({...defaultSwitch,...invalid}),false,JSON.stringify(invalid));
  assert.equal(a.validAppearance({...a.emptyAppearance,connectionButton:defaultSwitch,connectionButtonOverrides:invalid}),false);
}
for(const width of [44,51,56,70,96]) for(const height of [20,22,26,32,40]) {
  const base = {...defaultSwitch,width,height};
  const {maxCircle} = a.connectionButtonDimensions(base);
  const {maxFont} = a.connectionButtonDimensions({...base,circleSize:maxCircle});
  assert.equal(a.validConnectionButtonDesign({...base,circleSize:maxCircle,fontSize:maxFont}),true);
  assert.ok(maxCircle+6<=height && maxCircle+8+2.4*maxFont<=width);
}
const brand=a.appearanceTokens(defaults,"light");
assert.deepEqual([brand["--bg-sidebar"],brand["--nav-end"],brand["--bg-app"],brand["--bg-surface"],brand["--surface-border"],brand["--radius-card"]],["#FFFFFF","#FFFFFF","#F4F7FB","#FFFFFF","#E2E8F0","0.75rem"]);
assert.equal(brand["--color-sidebar-text"],defaults.text,"White sidebar uses the readable default ink");
const darkMenu=a.appearanceTokens({...defaults,sidebarTheme:"dark"},"light");
assert.equal(darkMenu["--color-sidebar-text"],"#E2E8F0","Light workspace dark sidebar preference retains approved ink");
assert.notEqual(darkMenu["--bg-sidebar"],"#FFFFFF","A saved dark sidebar stays dark");
const earlier={...defaults,accent:"#7A2382",sidebarTheme:"dark",buttonStyle:"flat"};
assert.deepEqual([a.currentStudioDefaults(earlier).accent,a.currentStudioDefaults(earlier).sidebarTheme,a.currentStudioDefaults(earlier).buttonStyle],["#5B1B6B","light","tactile"],"Untouched earlier defaults follow the approved theme");
for(const edit of [{accent:"#992200"},{primary:"#116622"},{sidebarTheme:"light"},{buttonStyle:"tactile"}])
  assert.deepEqual(a.currentStudioDefaults({...earlier,...edit}),{...earlier,...edit},"A deliberately edited theme stays as saved");
assert.equal(a.appearanceTokens(defaults,"dark")["--color-sidebar-text"],"#E2E8F0");
assert.equal(a.appearanceTokens(defaults,"dark")["--nav-end"],"#17243A");
assert.equal(a.appearanceTokens(defaults,"dark")["--bg-app"],"#0F172A","Dark workspace stays unchanged");
const whiteLabel=a.appearanceTokens({...defaults,primary:"#116622",accent:"#992200",sidebarTheme:"light"},"light");
assert.equal(whiteLabel["--bg-sidebar"],"#FFFFFF");
assert.equal(whiteLabel["--color-sidebar-text"],defaults.text,"Explicit light sidebar preference remains supported");
assert.deepEqual([whiteLabel["--color-primary"],whiteLabel["--color-accent"]],["#116622","#992200"]);
assert.match(whiteLabel["--brand-gradient"],/var\(--color-primary\).*var\(--color-accent\)/);
assert.equal(Object.values(defaults.button_placements_json).some(Boolean), false);
const studio = {...defaults, connectionButton:{size:"large",style:"square",onColor:"#FFFF00",offColor:"#112233"}, fontScale:120, fontWeight:700, fontStyle:"corporate", buttonStyle:"tactile", tableDensity:"compact",
  button_placements_json:Object.fromEntries(pins.map(p => [p, true])) };
assert.equal(a.validAppearanceStudio(studio), true);
for (const invalid of [{...studio, fontScale:400},{...studio, fontWeight:"700"},{...studio, primary:"red;display:none"},
  {...studio, button_placements_json:{...studio.button_placements_json,pin_top_header:"false"}},{...studio, extra:true}]) {
  assert.equal(a.validAppearanceStudio(invalid), false);
  assert.equal(a.appearanceTokens(invalid,"light")["--color-primary"],defaults.primary);
}
assert.equal(a.appearanceTokens(studio,"light")["--font-size-scale"],"1.2");
assert.equal(a.appearanceTokens(studio,"dark")["--bg-sidebar"],"#0F172A");
assert.match(a.appearanceTokens(studio,"light")["--font-family-base"],/Inter/);
assert.notEqual(a.appearanceTokens(studio,"light")["--button-shadow"],"none");
assert.notEqual(a.appearanceTokens(studio,"light")["--table-row-density"],a.appearanceTokens(defaults,"light")["--table-row-density"]);

const shell=load("app/components/ThemeAppearanceProvider.tsx", {react:React,"../lib/erp-appearance":a});
function render(cfg,canEdit,placement) {
  return renderToStaticMarkup(React.createElement(shell.UnifiedAppShell,{appearance:cfg,mode:"light",canEdit},React.createElement(shell.AppearanceShortcut,{label:"Appearance",placement})));
}
for (const pin of pins) {
  assert.doesNotMatch(render(defaults,true,pin),/data-appearance-shortcut/);
  assert.doesNotMatch(render(studio,false,pin),/data-appearance-shortcut/);
  assert.match(render(studio,true,pin),new RegExp('data-appearance-shortcut="'+pin+'"'));
  for (const other of pins.filter(k=>k!==pin)) assert.doesNotMatch(render({...defaults, button_placements_json:{...defaults.button_placements_json,[pin]:true}},true,other),/data-appearance-shortcut/);
}
assert.match(render(defaults,true),/data-appearance-shortcut="settings"/);
assert.doesNotMatch(render(studio,false),/data-appearance-shortcut/);

const panel = load("app/components/AppearanceStudioPanel.tsx", {"../lib/erp-appearance":a,"./customer-connection-control.css":{}});
const panelHtml=renderToStaticMarkup(React.createElement(panel.AppearanceStudioPanel,{config:legacyStudio,mode:"light",onChange:()=>{},t:x=>x}));
assert.match(panelHtml,/Internet ON\/OFF button/);
assert.match(panelHtml,/value="standard" selected=""/);
assert.match(panelHtml,/Reset ON\/OFF design/);
assert.equal((panelHtml.match(/class="connection-pill"/g)||[]).length,2);
const fieldsHtml=renderToStaticMarkup(React.createElement(panel.ConnectionButtonFields,{value:customSwitch,bn:true,onChange:()=>{},t:x=>x}));
for (const field of Object.keys(customSwitch)) assert.ok(fieldsHtml.includes('data-connection-field="'+field+'"'),field);
assert.match(fieldsHtml,/লেখার মাপ/);
assert.match(fieldsHtml,/--connection-switch-font:13px/);
assert.match(fieldsHtml,/--connection-switch-off-ink:#FEE2E2/);
assert.doesNotMatch(fieldsHtml,/<form|type="submit"/);
const route = load("app/routes/api.erp-appearance.tsx", {"../lib/erp-appearance":a,"../lib/auth.server":{
  getStaffSession: async env=>env.actor, hasPermission:actor=>actor.manage,
  isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,
}});
function tenant(actor) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)");
  return {actor, DB:{prepare:sql=>({bind:(...p)=>({
    first:async()=>db.prepare(sql).get(...p), run:async()=>({meta:{changes:db.prepare(sql).run(...p).changes}})
  })})}};
}
const sample = {revision:"",light:{menu:{text:"#112233"}},dark:{},hiddenHelp:["test"],studio};
const left=tenant({manage:true}), right=tenant({manage:true}), denied=tenant({manage:false});
const post=(env,body,origin="https://appearance.test.invalid")=>route.action({context:{cloudflare:{env}},request:new Request("https://appearance.test.invalid/api/erp-appearance",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)})});
assert.equal((await post(denied,sample)).status,403);
assert.equal((await post(left,sample,"https://other.test.invalid")).status,403);
assert.equal((await post(left,{...sample,studio:{...studio,fontScale:500}})).status,400);
const response=await post(left,sample);
assert.equal(response.status,200);
assert.equal(response.headers.get("Cache-Control"),"private,no-store");
const saved=(await response.json()).appearance;
assert.equal(saved.studio.fontScale,120);
assert.deepEqual(saved.studio.connectionButton,studio.connectionButton);
const raw = async () => JSON.parse((await left.DB.prepare("SELECT value FROM settings WHERE key=?").bind(a.appearanceKey).first()).value);
const stored = await raw();
assert.deepEqual(stored.connectionButton,studio.connectionButton);
assert.equal(Object.hasOwn(stored.studio,"connectionButton"),false,"Rollback keeps the strict legacy Studio shape");
assert.deepEqual(Object.keys(stored.studio).sort(),Object.keys(legacyStudio).sort());
// The transpiled implementation runs in a separate VM realm; compare its data, not realm-specific prototypes.
assert.deepEqual(structuredClone(a.hydrateConnectionAppearance(stored).studio),saved.studio);
assert.equal((await post(left,{...saved,studio:legacyStudio,connectionButton:{...defaultSwitch,onColor:"url(bad)"}})).status,400);
assert.equal((await post(right,saved)).status,409);
assert.equal((await post(left,sample)).status,409);
const {studio:ignored,connectionButton:ignoredSwitch,...legacy}=saved;
const legacyResponse=await post(left,legacy);
assert.equal(legacyResponse.status,200);
const updated=(await legacyResponse.json()).appearance;
assert.equal(updated.studio.fontScale,120);
assert.deepEqual(updated.studio.connectionButton,studio.connectionButton);
const {connectionButton: omittedTop, studio: updatedStudio, ...oldEnvelope}=updated;
const {connectionButton: omittedNested, ...oldStudio}=updatedStudio;
const oldSave=await post(left,{...oldEnvelope,studio:{...oldStudio,fontScale:110}});
assert.equal(oldSave.status,200);
const kept=(await oldSave.json()).appearance;
assert.equal(kept.studio.fontScale,110);
assert.deepEqual(kept.studio.connectionButton,studio.connectionButton);
assert.equal(Object.hasOwn((await raw()).studio,"connectionButton"),false);
const reset=await post(left,{...kept,light:{},dark:{},studio:defaults});
assert.equal(reset.status,200);
const restored=(await reset.json()).appearance;
assert.equal(restored.studio.fontScale,100);
assert.deepEqual(restored.studio.connectionButton,structuredClone(defaultSwitch));
assert.deepEqual((await raw()).connectionButton,structuredClone(defaultSwitch));
assert.equal(Object.hasOwn((await raw()).studio,"connectionButton"),false);
assert.deepEqual(restored.hiddenHelp,["test"]);
assert.ok(Object.values(restored.studio.button_placements_json).every(pin=>pin===false));
assert.equal((await post(left,updated)).status,409);
assert.equal((await post(right,sample)).status,200);
for(const invalid of badOverrides) {
  assert.equal((await post(left,{...restored,studio:{...defaults,connectionButton:{...defaultSwitch,...invalid}}})).status,400);
}
assert.equal((await post(left,{...restored,connectionButtonOverrides:overrides})).status,400);
const customResponse=await post(left,{...restored,studio:{...defaults,connectionButton:customSwitch}});
assert.equal(customResponse.status,200);
const customSaved=(await customResponse.json()).appearance;
assert.deepEqual(customSaved.studio.connectionButton,customSwitch);
const customRaw=await raw();
assert.deepEqual(customRaw.connectionButtonOverrides,overrides);
assert.deepEqual(Object.keys(customRaw.connectionButton).sort(),Object.keys(defaultSwitch).sort());
assert.equal(a.validAppearance(customRaw),true);
assert.equal(a.validAppearance({...customRaw,connectionButtonOverrides:{size:"large"}}),false);
assert.deepEqual(structuredClone(a.hydrateConnectionAppearance(customRaw)),customSaved);
const paletteOnly=await post(left,{...legacy,revision:customSaved.revision});
assert.equal(paletteOnly.status,200);
const afterPalette=(await paletteOnly.json()).appearance;
assert.deepEqual(afterPalette.studio.connectionButton,customSwitch);
assert.equal((await post(left,{...afterPalette,studio:defaults})).status,200);
assert.equal(Object.hasOwn(await raw(),"connectionButtonOverrides"),false);
console.log("PASS custom ON/OFF dimensions, font, background and text, preview, legacy reads and round-trip reset");
console.log("PASS appearance studio: strict tokens; all five OFF placements absent; RBAC, CSRF, tenant DB isolation, revision conflicts, and restore");
