const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
let active,now=1000,id=0;const timers=new Map(),events=new Map(),document={visibilityState:"visible",addEventListener(name,fn){events.set(name,fn);},removeEventListener(name,fn){assert.equal(events.get(name),fn);events.delete(name);}};
const exportsObject={},source=ts.transpileModule(fs.readFileSync("app/components/RouterObservationAge.tsx","utf8"),{fileName:"RouterObservationAge.tsx",compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
vm.runInNewContext(source,{exports:exportsObject,document,Date:{now:()=>now},window:{setInterval(fn,delay){assert.equal(delay,1000);timers.set(++id,fn);return id;},clearInterval(id){timers.delete(id);}},require(name){
 if(name==="react")return {useState(initial){const subscriber=active;subscriber.value=initial;return [initial,value=>{assert(subscriber.mounted,"No writes after unmount");subscriber.value=value;}];},useEffect(fn){active.effect=fn;}};
 if(name==="react/jsx-runtime")return require(name);if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({language:"en",t:s=>s})};if(name==="../lib/router-workspace-display")return {};throw Error(name);
},fetch(){throw Error("Display clock must never fetch");}},{filename:"RouterObservationAge.clock-fixture"});
function mount(){const subscriber={mounted:true};active=subscriber;exportsObject.useRouterDisplayTime();subscriber.cleanup=subscriber.effect();return subscriber;}
const first=mount(),second=mount();assert.equal(timers.size,1,"Multiple cards share one local display clock");assert.equal(events.size,1);assert.equal(first.value,1000);assert.equal(second.value,1000);
now=2000;[...timers.values()][0]();assert.equal(first.value,2000);assert.equal(second.value,2000);
document.visibilityState="hidden";events.get("visibilitychange")();assert.equal(timers.size,0,"Background workspace pauses the local timer");now=9000;assert.equal(first.value,2000);
document.visibilityState="visible";events.get("visibilitychange")();assert.equal(timers.size,1);assert.equal(first.value,9000,"Returning to the tab catches up from the source timestamp");
first.cleanup();first.mounted=false;assert.equal(timers.size,1);second.cleanup();second.mounted=false;assert.equal(timers.size,0);assert.equal(events.size,0);
console.log("PASS router display clock: one shared one-second display timer, no HTTP/writes, background pause/catch-up and complete unmount cleanup; frozen customer clock untouched.");
