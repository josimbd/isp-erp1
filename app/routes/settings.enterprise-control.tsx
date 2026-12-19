import {inventoryPanelHref} from "../lib/inventory-navigation";
import {inventoryPolicy} from "../lib/inventory-usage-policy.server";
import {useState} from "react";
import {data,Form,Link,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {invoiceBrandPermission} from "../lib/invoice-presentation";
import {tenantSettingsAdmin} from "../lib/master-settings-access.server";
import {inventorySetupAccess,listTypes,parseInventorySetup,publishInventorySetup,readInventoryCatalog,readInventorySetup,writeInventoryCatalog} from "../lib/enterprise-inventory.server";
import "../components/expired-portal.css";
import {readReceiptBranding,saveReceiptBranding,type ReceiptBrand} from "../lib/inventory-receipt-brand.server";
import type {UiEnv} from "../lib/ui-settings.server";
import {hasIndustryAssignment} from "../lib/inventory-industry.server";
import {useUiLanguage} from "../lib/use-ui-language";

const headers={"Cache-Control":"private, no-store"};
async function setupContext(env:AuthEnv,request:Request){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor||!await tenantSettingsAdmin(env,actor))throw new Response("Settings access required",{status:actor?403:401,headers});
 const tenant=await inventorySetupAccess(env),setup=await readInventorySetup(env.DB,tenant);
 if(setup===undefined)throw new Response("Enterprise Inventory schema has not been installed",{status:503,headers});
 return {actor,tenant,setup};
}

export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{actor,tenant,setup}=await setupContext(env,request);
 const {settings}=await inventoryPolicy(env);
 const industryAssigned=settings.flags.inventory&&settings.flags.industryCatalog&&!!setup&&hasPermission(actor,"inventory.pos.manage")&&await hasIndustryAssignment(env,tenant,actor).catch(()=>false);
 return data({canManageInventory:hasPermission(actor,"inventory.manage"),setup,listTypes,catalog:setup?await readInventoryCatalog(env.DB,tenant):null,branding:setup&&hasPermission(actor,invoiceBrandPermission)?await readReceiptBranding(env.DB,tenant):undefined,industryAssigned},{headers});
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request",{status:403,headers});
 const env=context.cloudflare.env as AuthEnv,{actor,tenant,setup}=await setupContext(env,request);
 try{
   if(Number(request.headers.get("content-length")??0)>3*1024*1024)throw new Response("Form exceeds the size limit",{status:413});
   const form=await request.formData();
   if(form.get("intent")==="publish")await publishInventorySetup(env.DB,tenant,actor.staffId,parseInventorySetup(form));
   else if(form.get("intent")==="catalog"&&setup)await writeInventoryCatalog(env.DB,tenant,actor.staffId,form);
   else if(form.get("intent")==="receipt-brand"){
     if(!hasPermission(actor,invoiceBrandPermission))throw new Response("Receipt branding permission required",{status:403});
     if(!setup)throw new Response("Publish inventory setup first",{status:409});
     await saveReceiptBranding(env as UiEnv,tenant,actor.staffId,form);
   }
   else throw new Response("Invalid action",{status:400});
   return data({saved:true,error:null},{headers});
 }catch(error){
   if(!(error instanceof Response))throw error;
   return data({saved:false,error:await error.text()},{headers,status:error.status});
 }
}

const names={list:"Master lists",vendor:"Vendors",category:"Categories",warranty:"Warranty policies"} as const;
export default function EnterpriseControl(){
 const {canManageInventory,setup,catalog,listTypes,branding,industryAssigned}=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),{language}=useUiLanguage();
 return <main className="support-workspace" data-section-key="enterprise-control">{canManageInventory&&<Link to={inventoryPanelHref("settings")}>Inventory Settings</Link>}
   <Link to="/settings/master">Master Settings</Link><h1>Enterprise Control &amp; Setup</h1>
   {result?.saved&&<p role="status">Changes saved.</p>}{result?.error&&<p role="alert">{result.error}</p>}
   <SetupForm key={setup?.revision??0} setup={setup}/>
   {industryAssigned&&<Link to="/inventory/industry" data-menu-key="inventory-industry">{language==="bn"?"শিল্পভিত্তিক ক্যাটালগ":"Industry catalog"}</Link>}
   {branding!==undefined&&<ReceiptBrandForm key={branding?.revision??"new"} current={branding}/>}
   {catalog&&(Object.keys(names) as (keyof typeof names)[]).map(kind=><section className="expired-editor" key={kind} data-section-key={`enterprise-${kind}`}>
     <h2>{names[kind]}</h2>
     <Form method="post" className="expired-grid">
       <input type="hidden" name="intent" value="catalog"/><input type="hidden" name="op" value="create"/><input type="hidden" name="kind" value={kind}/>
       <label>Name<input name="name" maxLength={140} required/></label>
       {kind==="list"&&<label>Type<select name="list_type">{listTypes.map(value=><option key={value}>{value}</option>)}</select></label>}
       {kind==="vendor"&&<><label>Phone<input type="tel" name="phone" maxLength={40}/></label><label>Email<input type="email" name="email" maxLength={254}/></label></>}
       {kind==="warranty"&&<><label>Duration (days)<input type="number" name="days" min="1" max="36525" required/></label><label>Terms<textarea name="terms" maxLength={4000}/></label></>}
       {kind==="category"&&<><label><input type="checkbox" name="serialized"/> Track serials</label><label>Warranty policy<select name="policy"><option value="">None</option>{catalog.warranty.filter(row=>row.status===1).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label></>}
       <button>Add entry</button>
     </Form>
     <ul>{catalog[kind].map(row=><li key={row.id}><Form method="post">
       <input type="hidden" name="intent" value="catalog"/><input type="hidden" name="op" value="status"/><input type="hidden" name="kind" value={kind}/><input type="hidden" name="id" value={row.id}/><input type="hidden" name="status" value={row.status===1?0:1}/>
       {row.list_type&&`${row.list_type} · `}{row.name} · {row.status===1?"Active":"Inactive"} <button aria-label={`${row.status===1?"Deactivate":"Activate"} ${row.name}`}>{row.status===1?"Deactivate":"Activate"}</button>
     </Form></li>)}</ul>
   </section>)}
 </main>;
}

function ReceiptBrandForm({current}:{current:ReceiptBrand|null}){
 const [draft,setDraft]=useState({primary_color:current?.primary_color??"",header_text:current?.header_text??"",footer_text:current?.footer_text??""});
 const [preview,setPreview]=useState(false),[logo,setLogo]=useState(""),[remove,setRemove]=useState(false);
 return <Form method="post" encType="multipart/form-data" className="expired-editor" data-section-key="inventory-receipt-brand" onChange={()=>setPreview(false)} onSubmit={e=>{if(!preview)e.preventDefault();}}>
   <h2>POS receipt branding</h2><input type="hidden" name="intent" value="receipt-brand"/><input type="hidden" name="brand_revision" value={current?.revision??""}/>
   <label>Primary color (optional, #RRGGBB)<input name="primary_color" data-field-key="receipt-primary-color" pattern="#[0-9a-fA-F]{6}" value={draft.primary_color} onChange={e=>setDraft({...draft,primary_color:e.target.value})}/></label>
   <label>Receipt header<textarea name="header_text" data-field-key="receipt-header" maxLength={400} value={draft.header_text} onChange={e=>setDraft({...draft,header_text:e.target.value})}/></label>
   <label>Receipt footer<textarea name="footer_text" data-field-key="receipt-footer" maxLength={600} value={draft.footer_text} onChange={e=>setDraft({...draft,footer_text:e.target.value})}/></label>
   <label>Logo (PNG, JPEG or WebP)<input name="logo" data-field-key="receipt-logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const file=e.target.files?.[0];setLogo("");if(!file||file.size>2*1024*1024)return;const reader=new FileReader();reader.onload=()=>setLogo(String(reader.result??""));reader.readAsDataURL(file);}}/></label>
   {current?.logo_asset&&<label><input type="checkbox" name="remove_logo" checked={remove} onChange={e=>setRemove(e.target.checked)}/> Remove logo</label>}
   <button type="button" onClick={e=>{if(e.currentTarget.form?.reportValidity())setPreview(true);}}>Preview receipt</button>
   {preview&&<><section style={{borderTop:/^#[0-9a-f]{6}$/i.test(draft.primary_color)?`4px solid ${draft.primary_color}`:undefined}} aria-label="Receipt preview">
     {!remove&&(logo||current?.logo_asset)&&<img alt="Receipt logo preview" width={120} src={logo||`/ui-assets/${current?.logo_asset}`}/>}
     <p style={{whiteSpace:"pre-wrap"}}>{draft.header_text}</p><p>Sample receipt</p><p style={{whiteSpace:"pre-wrap"}}>{draft.footer_text}</p>
   </section><button>Publish receipt branding</button></>}
 </Form>;
}

function SetupForm({setup}:{setup:Awaited<ReturnType<typeof readInventorySetup>>}){
 const [draft,setDraft]=useState({business_name:setup?.business_name??"",currency_symbol:setup?.currency_symbol??"",timezone:setup?.timezone??"",enable_pos_profile:setup?.enable_pos_profile===1?"on":"off"});
 const [preview,setPreview]=useState(false);
 const fields={business_name:["Business name",140],currency_symbol:["Currency symbol",12],timezone:["Time zone (IANA)",80]} as const;
 return <Form method="post" className="expired-editor" onSubmit={event=>{if(!preview)event.preventDefault();}}>
   <input type="hidden" name="intent" value="publish"/><input type="hidden" name="revision" value={setup?.revision??0}/>
   <div className="expired-grid">{(Object.keys(fields) as (keyof typeof fields)[]).map(key=><label key={key}>{fields[key][0]}<input data-field-key={`enterprise-${key}`} name={key} maxLength={fields[key][1]} required value={draft[key]} onChange={event=>{setDraft({...draft,[key]:event.target.value});setPreview(false);}}/></label>)}
   <label>Show business name on the existing POS<select name="enable_pos_profile" data-field-key="enterprise-pos-profile" value={draft.enable_pos_profile} onChange={event=>{setDraft({...draft,enable_pos_profile:event.target.value});setPreview(false);}}><option value="off">OFF</option><option value="on">ON</option></select></label></div>
   <p>Currency and time zone are profile values only. Publishing does not change the currency or timestamps of existing POS documents.</p>
   <button type="button" onClick={event=>{if(event.currentTarget.form?.reportValidity())setPreview(true);}}>Preview</button>
   {preview&&<><p role="status">{draft.business_name} · {draft.currency_symbol} · {draft.timezone} · POS profile {draft.enable_pos_profile.toUpperCase()}</p><button>Publish</button></>}
 </Form>;
}