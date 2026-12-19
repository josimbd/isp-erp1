import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const run=(path,dependencies={})=>{
 const exports={};const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 runInNewContext(code,{exports,require:name=>{if(!Object.hasOwn(dependencies,name))throw Error(name);return dependencies[name];}});
 return exports;
};
const {parseInventoryLabel,inventoryDetector}=run('app/lib/inventory-label.client.ts',{'./device-barcode':run('app/lib/device-barcode.ts')});
const local=x=>JSON.parse(JSON.stringify(x));
assert.deepEqual(local(parseInventoryLabel('SN: abc12345\nMAC Address: 00-1a-2b-3c-4d-5e\nModel: Test-200')), {serial:'ABC12345',mac:'00:1A:2B:3C:4D:5E',model:'Test-200'});
assert.deepEqual(local(parseInventoryLabel('SERIAL: abc12345\nSN: def12345\nMAC: 00-1a:2b-3c-4d-5e\nMODEL=Safe')), {model:'Safe'});
assert.deepEqual(local(parseInventoryLabel('https://example.invalid/label?serial=123456')), {});
assert.deepEqual(local(parseInventoryLabel('SN: abc12345', 69)), {});
assert.equal(inventoryDetector(),null);
console.log('Inventory label: normalized serial/MAC, model, conflicts, invalid input, OCR confidence and no-detector fallback passed.');
