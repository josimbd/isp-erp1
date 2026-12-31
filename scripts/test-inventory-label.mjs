import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import * as zxing from '@zxing/library';
import {runInNewContext} from 'node:vm';
const run=(path,dependencies={},globals={})=>{
 const exports={};const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 runInNewContext(code,{...globals,exports,require:name=>{if(!Object.hasOwn(dependencies,name))throw Error(name);return dependencies[name];}});
 return exports;
};
const barcode=run('app/lib/device-barcode.ts');
const {createInventoryLabelReader,inventoryDetector}=run('src/modules/inventory-pos/label-decoder.client.ts');
const {parseInventoryLabel}=createInventoryLabelReader(barcode);
const local=x=>JSON.parse(JSON.stringify(x));
assert.deepEqual(local(parseInventoryLabel('SN: abc12345\nMAC Address: 00-1a-2b-3c-4d-5e\nModel: Test-200')), {serial:'ABC12345',mac:'00:1A:2B:3C:4D:5E',model:'Test-200'});
assert.deepEqual(local(parseInventoryLabel('SERIAL: abc12345\nSN: def12345\nMAC: 00-1a:2b-3c-4d-5e\nMODEL=Safe')), {model:'Safe'});
assert.deepEqual(local(parseInventoryLabel('https://example.invalid/label?serial=123456')), {});
assert.deepEqual(local(parseInventoryLabel('SN: abc12345', 69)), {});
assert.equal(inventoryDetector(),null);
console.log('Inventory label: normalized serial/MAC, model, conflicts, invalid input, OCR confidence and no-detector fallback passed.');

const matrix=new zxing.QRCodeWriter().encode('FIXTURE-ONU-QR-123',zxing.BarcodeFormat.QR_CODE,240,240,new Map());
const rgba=new Uint8ClampedArray(240*240*4);
for(let y=0;y<240;y++)for(let x=0;x<240;x++){const i=(y*240+x)*4;rgba[i]=rgba[i+1]=rgba[i+2]=matrix.get(x,y)?0:255;rgba[i+3]=255;}
const fallback=run('src/modules/inventory-pos/label-decoder.client.ts',{'@zxing/library':zxing},{document:{createElement:()=>({width:0,height:0,getContext:()=>({drawImage(){},getImageData:()=>({data:rgba})})})}});
const decoder=await fallback.inventoryScanner();
assert.deepEqual(local(await decoder.detect({width:240,height:240})),[{rawValue:'FIXTURE-ONU-QR-123'}]);
console.log('PASS bundled QR decoder with native BarcodeDetector unavailable.');
