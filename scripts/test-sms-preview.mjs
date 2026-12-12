// Execute the existing disabled SMS preview with isolated React hooks/JSX.
// No provider, network request, credentials, database or send action is used.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source=readFileSync("app/routes/module-placeholder.tsx","utf8");
const parsed=ts.createSourceFile("module-placeholder.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=parsed.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="SmsServicePreview");
assert.ok(component,"Test must execute the existing SMS Service component");
const compiled=ts.transpileModule("export "+component.getText(parsed),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
 reportDiagnostics:true,
});
assert.equal(compiled.diagnostics?.length||0,0);

const textOf=node=>Array.isArray(node)?node.map(textOf).join(""):node&&typeof node==="object"?textOf(node.props?.children):node==null||typeof node==="boolean"?"":String(node);
const nodes=tree=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==="object"?[tree,...nodes(tree.props?.children)]:[];
function preview(message,recipients,configuring=false){
 const exports={};
 const states=["Individual SMS","Khudebarta (v2.0)",message,recipients];
 let cursor=0;
 const jsx=(type,props)=>({type,props});
 vm.runInNewContext(compiled.outputText,{
  exports,
  useLocalSettingsControls:()=>configuring,
  useState:initial=>[cursor<states.length?states[cursor++]:initial,()=>{}],
  require:name=>{assert.equal(name,"react/jsx-runtime");return{jsx,jsxs:jsx};},
  fetch:()=>{throw Error("SMS preview must never send a network request");},
 });
 const tree=exports.SmsServicePreview();
 const all=nodes(tree);
 for(const label of ['SMS Gateway','SMS Template','SMS Group'])
  assert.equal(all.some(node=>node.type==='button'&&textOf(node)===label),configuring);
 const stats=all.find(node=>node.type==="p"&&textOf(node).startsWith("Characters:"));
 const estimated=all.find(node=>node.type==="p"&&textOf(node).startsWith("Estimated SMS units:"));
 assert.ok(all.some(node=>node.type==="button"&&node.props.disabled===true&&textOf(node).includes("Sending disabled")),"Sending stays disabled");
 assert.ok(textOf(tree).includes("no API keys are saved and no messages are sent"));
 return{stats:textOf(stats),estimated:textOf(estimated)};
}

let result=preview("Hello","01712345678 01912345678",true);
assert.match(result.stats,/Unique valid recipients: 2 · Invalid entries: 0/);
assert.match(result.estimated,/Estimated SMS units: 2\./);
result=preview("Hello","01712345678\t01912345678\n+8801812345678;8801512345678,01712345678 invalid 01112345678");
assert.match(result.stats,/Unique valid recipients: 4 · Invalid entries: 2/);
for(const [message,segments] of [["",0],["H".repeat(160),1],["H".repeat(161),2],["অ".repeat(70),1],["অ".repeat(71),2]]){
 result=preview(message,"01712345678");
 assert.ok(result.stats.includes("SMS segments per recipient: "+segments+" ·"),"Basic ASCII/Bangla preview boundary: "+message.length);
}
result=preview("Hello","0171234567 017123456789 01112345678 +8801112345678 123");
assert.match(result.stats,/Unique valid recipients: 0 · Invalid entries: 5/);
assert.match(preview("Hello","").estimated,/Estimated SMS units: 0\./);
console.log("PASS: existing disabled SMS preview splits recipients, validates Bangladesh numbers and uses basic ASCII/Bangla segment boundaries; no sends");
