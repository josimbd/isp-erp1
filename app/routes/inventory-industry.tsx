import {data,Form,Link,redirect,useActionData,useLoaderData,useSearchParams,type ActionFunctionArgs,type LoaderFunctionArgs} from 'react-router';
import {entitledIndustryCatalog,importIndustryDefaults,saveStandaloneIndustryPreset} from '../lib/inventory-industry.server';
import {crmAccess,crmHeaders} from '../lib/inventory-crm.server';
import {isSameOrigin,type AuthEnv} from '../lib/auth.server';
import {useUiLanguage} from '../lib/use-ui-language';
import {editPresetProduct,importPresetProducts,parsePresetPriceSheet,readPresetProducts} from '../lib/inventory-products.server';
import {useState} from 'react';
import '../components/expired-portal.css';

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await crmAccess(env,request);
 const catalog=await entitledIndustryCatalog(env,tenant,new URL(request.url).searchParams.get('industry'),actor);
 if(!catalog)throw new Response(null,{status:404,headers:crmHeaders});
 const selection=new URL(request.url).searchParams.get('industry');
 const products=catalog.preset?await readPresetProducts(env.DB,tenant,selection??catalog.code):null;
 const branches=products?(await env.DB.prepare('SELECT id,name FROM jos_inventory_branches WHERE active=1 ORDER BY name LIMIT 250').all<{id:number;name:string}>()).results:[];
 return data({...catalog,products,branches,editRevision:'editRevision' in catalog?catalog.editRevision:null},{headers:crmHeaders});
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=='POST'||!isSameOrigin(request))throw new Response(null,{status:403,headers:crmHeaders});
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await crmAccess(env,request);
 const form=await request.formData(),intent=form.get('intent');
 if(intent==='edit-preset'){
   const selection=new URL(request.url).searchParams.get('industry');
   await saveStandaloneIndustryPreset(env,tenant,actor,selection,form);
   return redirect(`/inventory/industry?industry=${encodeURIComponent(selection??'')}`,{headers:crmHeaders});
 }
 if(intent==='import-defaults'||intent==='import-products'||intent==='edit-product'||intent==='import-price-sheet'){
   const selection=new URL(request.url).searchParams.get('industry');
   const catalog=await entitledIndustryCatalog(env,tenant,selection,actor);
   if(!catalog?.preset||catalog.blank)throw new Response(null,{status:404,headers:crmHeaders});
   const code=selection??catalog.code;
   if(intent==='import-products')return data(await importPresetProducts(env.DB,tenant,actor.staffId,code,catalog.preset,form),{headers:crmHeaders});
   if(intent==='import-price-sheet'){
     const sheet=parsePresetPriceSheet(form.get('sheet'),catalog.preset,form.get('branch'));
     return data(await importPresetProducts(env.DB,tenant,actor.staffId,code,sheet.preset,sheet.form),{headers:crmHeaders});
   }
   if(intent==='edit-product'){
     await editPresetProduct(env.DB,tenant,actor.staffId,code,form);
     return redirect(selection?`/inventory/industry?industry=${encodeURIComponent(selection)}`:'/inventory/industry',{headers:crmHeaders});
   }
   return data(await importIndustryDefaults(env.DB,tenant,actor.staffId,code,catalog.preset),{headers:crmHeaders});
 }
 if(intent!=='sync')throw new Response(null,{status:400,headers:crmHeaders});
 const assignment=await entitledIndustryCatalog(env,tenant,null,actor);
 if(!assignment)throw new Response(null,{status:404,headers:crmHeaders});
 const [saved]=await env.DB.batch([env.DB.prepare(`UPDATE inv_settings SET assigned_industry_code=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
   WHERE tenant_id=? AND assigned_industry_code IS NOT ?`).bind(assignment.code,tenant,assignment.code),
   env.DB.prepare(`INSERT INTO inv_audit_logs(id,tenant_id,user_id,action,entity_type,entity_id)
   SELECT ?,?,?,'sync','industry_assignment',? WHERE changes()=1`).bind(crypto.randomUUID(),tenant,actor.staffId,assignment.code)]);
 if(!saved.success)throw new Response(null,{status:503,headers:crmHeaders});
 return redirect('/inventory/industry',{headers:crmHeaders});
}

export default function IndustryCatalog(){
 const catalog=useLoaderData<typeof loader>(),imported=useActionData<typeof action>();
 return <IndustryCatalogView catalog={catalog} imported={imported}/>;
}

export function IndustryCatalogView({catalog,imported,workspace}:{catalog:Awaited<ReturnType<typeof loader>>['data'];imported:ReturnType<typeof useActionData<typeof action>>;workspace?:string}){
 const {options,preset,products,branches,blank,editRevision}=catalog,{language,toggle}=useUiLanguage();
 const [query]=useSearchParams(),selection=query.get('industry');
 const [filter,setFilter]=useState('');
 const Root=workspace?'section':'main';
 const selectionUrl=(code:string)=>workspace?workspace+'&industry='+encodeURIComponent(code):'?industry='+encodeURIComponent(code);
 const formAction=selection?selectionUrl(selection):workspace??'/inventory/industry';
 const text=(en:string,bn:string)=>language==='bn'?bn:en;
 return <Root className="support-workspace" data-section-key="inventory-industry-catalog">
  <header><Link to="/settings/enterprise-control">{text('Enterprise Control & Setup','এন্টারপ্রাইজ সেটআপ')}</Link>{' '}
   <button type="button" onClick={toggle} aria-label={text('Switch to Bangla','ইংরেজিতে বদলান')}>বাংলা / English</button>
   {workspace?<h2>{text('Industry catalog preview','শিল্পভিত্তিক ক্যাটালগ প্রিভিউ')}</h2>:<h1>{text('Industry catalog preview','শিল্পভিত্তিক ক্যাটালগ প্রিভিউ')}</h1>}
   {workspace&&options.some(row=>row.product_count>0)&&<p>
     {options.filter(row=>row.product_count>0).length.toLocaleString(language)} {text("industries","শিল্প")} · {options.reduce((n,row)=>n+row.product_count,0).toLocaleString(language)} {text("preset items","প্রিসেট পণ্য")}
   </p>}
  </header>
  <Form method="post" action={workspace?formAction:undefined}><button name="intent" value="sync">{text('Sync assigned industry to setup','নির্ধারিত শিল্প সেটআপে সংরক্ষণ করুন')}</button></Form>
  {!!options.length&&<nav aria-label={text('Industries','শিল্পের তালিকা')}>{options.map(row=><p key={row.code}><Link to={selectionUrl(row.code)}>{row.title}</Link></p>)}</nav>}
  {preset&&<section className="expired-editor"><h2>{preset.title}</h2><p>{text("Preset products","প্রিসেট পণ্য")}: {preset.products.length.toLocaleString(language)}</p>
    {editRevision!=null&&<details data-section-key="standalone-industry-editor"><summary>{text('Edit standalone preset','স্ট্যান্ডঅ্যালোন প্রিসেট সম্পাদনা')}</summary>
      <Form method="post" action={formAction} key={`${selection}:${editRevision}`}>
        <input type="hidden" name="revision" value={editRevision}/>
        <label>{text('Title','শিরোনাম')}<input name="title" defaultValue={preset.title} maxLength={120} required/></label>
        <label>{text('Preset JSON','প্রিসেট JSON')}<textarea name="specification" rows={12} maxLength={65000} defaultValue={JSON.stringify({categories:preset.categories,units:preset.units,features:preset.features,warranties:preset.warranties,products:preset.products},null,2)} required/></label>
        <button name="intent" value="edit-preset">{text('Save preset','প্রিসেট সংরক্ষণ করুন')}</button>
      </Form>
    </details>}
    {blank&&<p>{text('Start with an empty catalog. No sample products are installed.','খালি ক্যাটালগ দিয়ে শুরু করুন। কোনো নমুনা পণ্য ইনস্টল করা হয়নি।')}</p>}
    <p>{text('Preview only. These examples are not sellable stock.','শুধু প্রিভিউ। নমুনা পণ্য বিক্রয়যোগ্য স্টক নয়।')}</p>
    <p>{text('Categories','ক্যাটাগরি')}: {preset.categories.join(', ')}</p><p>{text('Units','ইউনিট')}: {preset.units.join(', ')}</p>
    {!!preset.warranties.length&&<p>{text('Warranty policies','ওয়ারেন্টি নীতি')}: {preset.warranties.map(w=>`${w.name} (${w.days})`).join(', ')}</p>}
    {!blank&&<Form method="post" action={formAction}><button name="intent" value="import-defaults">{text('Add missing categories, units and warranty policies','অনুপস্থিত ক্যাটাগরি, ইউনিট ও ওয়ারেন্টি নীতি যোগ করুন')}</button></Form>}
    {imported&&('products' in imported?<p role="status">{text('Products added','যোগ হওয়া পণ্য')}: {imported.products}</p>:<p role="status">{text('Added categories / units / warranty policies','যোগ হয়েছে: ক্যাটাগরি / ইউনিট / ওয়ারেন্টি নীতি')}: {imported.categories} / {imported.units} / {imported.warranties}</p>)}
    {!!preset.products.length&&<label>{text('Search by product, category, or SKU','পণ্য, ক্যাটাগরি বা SKU দিয়ে খুঁজুন')}<input type="search" value={filter} onChange={e=>setFilter(e.target.value)}/></label>}
    <ul className="expired-grid">{preset.products.filter(row=>[row.name,row.category,row.key].some(value=>value.toLowerCase().includes(filter.trim().toLowerCase()))).map(row=><li key={row.key}>
      {row.image_path&&<svg width="72" height="56" viewBox="0 0 72 56" fill="none" stroke="currentColor" aria-hidden="true"><path d={row.image_path} strokeWidth="2"/></svg>}
      <div><strong>{row.name}</strong><p>{row.category} · {row.unit} · {row.key}</p></div>
    </li>)}</ul>
    {products&&branches.length>0&&preset.products.length>0&&<Form method="post" action={formAction} className="expired-editor" data-section-key="industry-product-import">
      <h3>{text('Add sample products to POS','নমুনা পণ্য POS-এ যোগ করুন')}</h3>
      <label>{text('Opening stock branch','স্টকের শাখা')}<select name="branch" required><option value="">—</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      {preset.products.map(row=><fieldset key={row.key} className="expired-grid"><legend>{row.name}</legend>
        <label>{text('Purchase price','ক্রয়মূল্য')}<input name={`purchase:${row.key}`} type="number" min="0" step=".01" defaultValue="0" required/></label>
        <label>{text('Selling price','বিক্রয়মূল্য')}<input name={`selling:${row.key}`} type="number" min="0" step=".01" defaultValue="0" required/></label>
        <label>{text('Opening stock','প্রারম্ভিক স্টক')}<input name={`opening:${row.key}`} type="number" min="0" step=".001" defaultValue="0" required/></label>
      </fieldset>)}
      <button name="intent" value="import-products">{text('Import missing products','অনুপস্থিত পণ্য ইমপোর্ট করুন')}</button>
    </Form>}
    {products&&branches.length>0&&preset.products.length>0&&<PresetPriceSheet key={formAction} action={formAction} branches={branches} keys={preset.products.map(p=>p.key)}/>}
    {!!products?.length&&<section><h3>{text('Imported products','ইমপোর্ট করা পণ্য')}</h3>{products.map(p=><details key={p.id}>
      <summary>{p.name} · {text('Branch stock','শাখার স্টক')} {p.available_quantity}</summary>
      <Form key={p.revision} method="post" encType="multipart/form-data" action={formAction} className="expired-grid">
        <input type="hidden" name="product" value={p.id}/><input type="hidden" name="revision" value={p.revision}/>
        <label>{text('Name','নাম')}<input name="name" defaultValue={p.name} maxLength={140} required/></label>
        <label>{text('Category','ক্যাটাগরি')}<input name="category" defaultValue={p.category} maxLength={140} required/></label>
        <label>{text('Unit','ইউনিট')}<input name="unit" defaultValue={p.unit} maxLength={80} required/></label>
        <label>{text('Purchase price','ক্রয়মূল্য')}<input name="purchase" type="number" min="0" step=".01" defaultValue={p.purchase_minor/100} required/></label>
        <label>{text('Selling price','বিক্রয়মূল্য')}<input name="selling" type="number" min="0" step=".01" defaultValue={p.selling_minor/100} required/></label>
        <label>{text('Product image (up to 40 KB)','পণ্যের ছবি (৪০ KB পর্যন্ত)')}<input name="image" type="file" accept="image/png,image/jpeg,image/webp"/></label>
        {p.image_url&&<><img src={p.image_url} alt="" width="72"/><label><input name="remove_image" type="checkbox"/>{text('Remove image','ছবি সরান')}</label></>}
        <button name="intent" value="edit-product">{text('Save product','পণ্য সংরক্ষণ করুন')}</button>
      </Form>
    </details>)}</section>}
  </section>}
 </Root>;
}

function PresetPriceSheet({action,branches,keys}:{action:string;branches:{id:number;name:string}[];keys:string[]}){
 const [rows,setRows]=useState<string[][]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const template=['preset_key,purchase_price,selling_price,opening_stock',...keys.map(key=>`${key},0,0,0`)].join('\r\n');
 return <section className="expired-editor" data-section-key="industry-price-sheet">
  <h3>Product price and opening stock sheet</h3>
  <a download="preset-product-import.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(template)}`}>Download template</a>
  <p>Upload a CSV, Excel workbook or text-based PDF with the four template columns in order. Only products from this preset can be imported.</p>
  <label>Price sheet<input type="file" accept=".csv,.xlsx,.xls,.pdf" disabled={loading} onChange={async event=>{
    const file=event.target.files?.[0];setRows([]);setError('');if(!file)return;
    setLoading(true);
    try{
     if(file.size>4*1024*1024)throw Error('Choose a file up to 4 MiB.');
     const {readImportFile}=await import('../lib/client-import-files.client');
     const table=await readImportFile(file,250,true,false);
     const expected=['preset_key','purchase_price','selling_price','opening_stock'];
     if(table.headers.length!==4||table.headers.some((h,i)=>h.trim().toLowerCase().replace(/\s+/g,'_')!==expected[i]))throw Error('Use the four template headers in order.');
     setRows(table.rows.map(row=>row.map(cell=>cell.trim())));
    }catch(error){setError(error instanceof Error?error.message:'Could not read the sheet.');}
    finally{setLoading(false);}
  }}/></label>
  {error&&<p role="alert">{error}</p>}
  {!!rows.length&&<><p role="status">Preview: {rows.length} rows</p><ul>{rows.slice(0,15).map((row,i)=><li key={i}>{row.join(' · ')}</li>)}</ul>
   <Form method="post" action={action}><input type="hidden" name="sheet" value={JSON.stringify(rows)}/>
    <label>Opening stock branch<select name="branch" required><option value="">—</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
    <button name="intent" value="import-price-sheet">Import reviewed rows</button>
   </Form>
  </>}
 </section>;
}