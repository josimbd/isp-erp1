const limits={categories:100,units:100,features:32,warranties:30,products:250};
export const blankIndustryCode='FRESH_BLANK';
const text=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(v);
export const validIndustryCode=value=>typeof value==='string'&&/^[A-Z][A-Z0-9_]{1,47}$/.test(value);
export function parseIndustryPreset(raw){
 if(typeof raw!=='string'||raw.length>65000)throw Error('Preset size limit exceeded');
 const p=JSON.parse(raw);
 if(!p||typeof p!=='object'||Object.keys(p).length!==Object.keys(limits).length)throw Error('Invalid preset');
 for(const [key,max] of Object.entries(limits))if(!Array.isArray(p[key])||p[key].length>max)throw Error('Invalid '+key);
 for(const key of ['categories','units','features'])if(p[key].some(v=>!text(v,80))||new Set(p[key]).size!==p[key].length)throw Error('Invalid '+key);
 const warranties=p.warranties.map(w=>{
   if(!w||!text(w.name,100)||!Number.isInteger(w.days)||w.days<1||w.days>36525)throw Error('Invalid warranty');
   return {name:w.name,days:w.days};
 });
 const products=p.products.map(v=>{
   if(!v||!text(v.key,80)||!/^[a-z0-9][a-z0-9_-]*$/.test(v.key)||!text(v.name,140)||!p.categories.includes(v.category)||!p.units.includes(v.unit))throw Error('Invalid product');
   if(v.image_path!=null&&(typeof v.image_path!=='string'||v.image_path.length>500||!/^[Mm][MmLlHhVvCcSsQqTtZz0-9 ,.-]+$/.test(v.image_path)))throw Error('Invalid illustration');
   return {key:v.key,name:v.name,category:v.category,unit:v.unit,image_path:v.image_path??null};
 });
 if(new Set(products.map(v=>v.key)).size!==products.length||new Set(warranties.map(v=>v.name)).size!==warranties.length)throw Error('Duplicate product or warranty');
 return {categories:p.categories,units:p.units,features:p.features,warranties,products};
}