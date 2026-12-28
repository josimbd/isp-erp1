// Prepare same-origin OCR assets at build time; never send a KYC image to an external API.
// Generated /public/ocr files must not be checked into GitHub.
import {mkdir,copyFile,readdir,readFile,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
const require=createRequire(import.meta.url);
const packageRoot=name=>dirname(require.resolve(name+'/package.json'));
const out=resolve('public/ocr');
await mkdir(out,{recursive:true});
const jsRoot=packageRoot('tesseract.js');
const coreRoot=packageRoot('tesseract.js-core');
const worker=join(jsRoot,'dist','worker.min.js');
if(!existsSync(worker))throw new Error('Missing local Tesseract worker at '+worker);
const workerSource=await readFile(worker,'utf8');
await writeFile(join(out,'worker.min.js'),workerSource.replace(/\r?\n\/\/# sourceMappingURL=worker\.min\.js\.map\s*$/,'\n'));
const coreFiles=(await readdir(coreRoot)).filter(name=>/^tesseract-core.*\.(?:js|wasm)$/.test(name));
for(const name of coreFiles)await copyFile(join(coreRoot,name),join(out,name));
if(coreFiles.length<4)throw new Error('No Tesseract.js local WASM cores found');
for(const lang of ['eng','ben']){
 const root=packageRoot('@tesseract.js-data/'+lang);
 const options=[
  join(root,'4.0.0_best_int',lang+'.traineddata.gz'),
  join(root,'4.0.0',lang+'.traineddata.gz')
 ];
 const candidate=options.find(existsSync);
 if(!candidate)throw new Error('Missing local '+lang+' language pack');
 await copyFile(candidate,join(out,lang+'.traineddata.gz'));
}
console.log('KYC OCR same-origin language/worker/WASM assets staged for Cloudflare static hosting');
