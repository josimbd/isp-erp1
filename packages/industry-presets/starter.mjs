import {parseIndustryPreset,blankIndustryCode} from './validate.mjs';
import marketCatalog,{marketTitles,marketFeatures,marketWarrantyExamples} from './market-catalog.mjs';
const extensions={GROCERY:['batch_expiry'],PHARMACY:['batch_expiry'],COSMETICS_GIFT:['batch_expiry'],FASHION:['size_color'],REPAIR_CENTER:['repair_jobs'],DISTRIBUTION:['unit_conversion'],CONSTRUCTION_SANITARY:['unit_conversion']};
// Starter category icons, not individual product photos.
const device='M11 9h50v31H11ZM28 40v8m16-8v8m-22 0h28';
const box='M36 7l25 11v23L36 51 11 41V18ZM11 18l25 10 25-10M36 28v23';
const bottle='M24 8h24v8H24ZM22 16h28v32H22ZM30 31h12m-6-6v12';
const shirt='M27 8l-16 8 6 11 8-4v25h22V23l8 4 6-11-16-8c-2 8-16 8-18 0Z';
const phone='M24 5h24v46H24ZM29 11h14m-9 34h4';
const icons=[device,device,box,phone,device,device,box,bottle,shirt,box,box,box,box,device,box,bottle];
export function starterPresets(rows){
 if(!Array.isArray(rows)||rows.length!==16)throw Error('Starter catalog is incomplete');
 const presets=rows.map(([code,title,category,unit,names],index)=>({code,title,specification:JSON.stringify(parseIndustryPreset(JSON.stringify({
   categories:[category],units:[unit],features:extensions[code]??[],warranties:[],
   products:names.map((name,i)=>({key:`sample-${i+1}`,name,category,unit,image_path:icons[index]})),
 })))}));
 return [...presets,{code:'ALL_ACCESS',title:'All industries',specification:JSON.stringify({categories:[],units:[],features:[],warranties:[],products:[]})}];
}

const slug=value=>value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');

export function marketPresets(rows){
 const previous=starterPresets(rows),codes=new Set(rows.map(row=>row[0]));
 const market=Object.entries(marketCatalog).map(([code,lines])=>{
   const index=rows.findIndex(row=>row[0]===code),prior=index>=0?previous[index]:null;
   const old=prior?parseIndustryPreset(prior.specification):{categories:[],units:[],features:[],warranties:[],products:[]};
   const groups=lines.trim().split('\n').map(line=>line.split('|'));
   if(groups.length<8||groups.length>12||groups.some(group=>group.length!==3||group[2].split(';').length!==5))throw Error('Incomplete market preset: '+code);
   const additions=groups.flatMap(([category,unit,names])=>names.split(';').map(name=>({
     key:`${slug(category)}-${slug(name)}`.slice(0,80),name,category,unit,image_path:icons[index]??box,
   })));
   const originalNames=new Set(old.products.map(p=>p.name.toLowerCase()));
   // Keep legacy product keys and values. Add only enough new products for 50 examples per existing industry.
   const products=[...old.products,...additions.filter(p=>!originalNames.has(p.name.toLowerCase())).slice(0,50-old.products.length)];
   const specification=JSON.stringify(parseIndustryPreset(JSON.stringify({
     categories:[...new Set([...old.categories,...groups.map(g=>g[0])])],units:[...new Set([...old.units,...groups.map(g=>g[1])])],
     features:[...new Set([...old.features,...(marketFeatures[code]??[])])],warranties:(marketWarrantyExamples[code]??[]).map(days=>({name:`Sample limited warranty (${days} days)`,days})),products,
   })));
   codes.delete(code);
   return {code,title:prior?.title??marketTitles[code],specification};
 });
 if(codes.size||market.some(p=>!p.title))throw Error('Missing legacy industry or title');
 return [...market,previous.at(-1),{code:blankIndustryCode,title:'Fresh / Blank Start',specification:previous.at(-1).specification}];
}