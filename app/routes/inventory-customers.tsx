import {inventoryPolicy,inventoryUnavailable} from "../lib/inventory-usage-policy.server";
import {useState} from "react";
import {data,Form,Link,redirect,useActionData,useLoaderData,type ActionFunctionArgs,type LoaderFunctionArgs} from "react-router";
import {hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {createCrmCustomer,crmAccess,crmCustomer,crmHeaders,crmHistory,lookupCrm,updateCrmConsent} from "../lib/inventory-crm.server";
import {campaignPreview,sendCampaign} from "../lib/inventory-campaign.server";
import "../components/expired-portal.css";

const canCampaign=(actor:Awaited<ReturnType<typeof crmAccess>>["actor"])=>hasPermission(actor,"inventory.campaign.manage")&&hasPermission(actor,"roles.manage")&&hasPermission(actor,"billing.create_invoice");
const idPattern=/^[a-f0-9-]{36}$/;
const cash=(amount:number|null)=>amount===null?"Not recorded":(amount/100).toFixed(2);
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await crmAccess(env,request),url=new URL(request.url);
 if(!(await inventoryPolicy(env)).settings.flags.inventory)throw inventoryUnavailable();
 const id=url.searchParams.get("customer")??"",before=Number(url.searchParams.get("before")??Number.MAX_SAFE_INTEGER);
 const query=(url.searchParams.get("q")??"").slice(0,140),campaign=url.searchParams.get("tab")==="promotional";
 const allowed=canCampaign(actor);
 if(campaign&&!allowed)throw new Response(null,{status:403,headers:crmHeaders});
 if(id&&(!idPattern.test(id)||!Number.isSafeInteger(before)||before<1))throw new Response(null,{status:400,headers:crmHeaders});
 const profile=id?await crmCustomer(env.DB,tenant,id):null;
 if(id&&!profile)throw new Response(null,{status:404,headers:crmHeaders});
 const history=profile?await crmHistory(env.DB,tenant,profile.id,before):[];
 const items=campaign?(await env.DB.prepare(`SELECT DISTINCT l.item_id AS id,l.item_name AS name FROM inv_customer_sales x
    JOIN inventory_pos_documents d ON d.id=x.document_id AND d.tenant_id=x.tenant_id
    JOIN inventory_pos_lines l ON l.document_id=d.id WHERE x.tenant_id=? ORDER BY l.item_name LIMIT 300`).bind(tenant).all<{id:number;name:string}>()).results:[];
 const visibleProfile=profile&&{
   id:profile.id,name:profile.name,phone:profile.phone,address:profile.address,customer_type:profile.customer_type,
   total_purchased:profile.total_purchased,total_paid:profile.total_paid,total_due:profile.total_due,
   consent:allowed?{sms:profile.sms_consent===1,whatsapp:profile.whatsapp_consent===1}:null,
 };
 return data({profile:visibleProfile,history,query,campaign,allowed,items,campaignId:campaign?crypto.randomUUID():null,matches:query?await lookupCrm(env.DB,tenant,query):[]},{headers:crmHeaders});
}

export async function action({context,request}:ActionFunctionArgs){
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response(null,{status:403,headers:crmHeaders});
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await crmAccess(env,request);
 if(!(await inventoryPolicy(env)).settings.flags.inventory)throw inventoryUnavailable();
 try{
   const form=await request.formData(),intent=form.get("intent");
   const allowed=canCampaign(actor);
   if(!allowed&&(intent==="consent"||intent==="preview"||intent==="send"||
      (intent==="create"&&["sms_consent","whatsapp_consent","consent_recorded"].some(key=>form.has(key)))))
     throw new Response("Campaign permission required",{status:403});
   if(intent==="create"){
     const id=await createCrmCustomer(env.DB,tenant,actor.staffId,form);
     return redirect(`/inventory/customers?customer=${id}`,{headers:crmHeaders});
   }
   if(intent==="consent"){
     const id=String(form.get("id")??""),sms=form.get("sms_consent")==="on",whatsapp=form.get("whatsapp_consent")==="on";
     if(!idPattern.test(id))throw new Response("Invalid customer",{status:400});
     if((sms||whatsapp)&&form.get("consent_recorded")!=="on")throw new Response("Confirm that the customer gave permission.",{status:400});
     await updateCrmConsent(env.DB,tenant,actor.staffId,id,Number(sms),Number(whatsapp));
     return redirect(`/inventory/customers?customer=${id}`,{headers:crmHeaders});
   }
   if(intent==="preview"){
     const {targets,consent:_,...preview}=await campaignPreview(env.DB,tenant,form);
     return data({preview:{...preview,count:targets.length},sent:null,error:null},{headers:crmHeaders});
   }
   if(intent==="send"){
     const sent=await sendCampaign(env,tenant,actor.staffId,form);
     const continuation=Object.fromEntries(["campaign","channel","provider","audience","product","message"].map(key=>[key,String(form.get(key)??"")]));
     return data({sent:{...sent,continuation},preview:null,error:null},{headers:crmHeaders});
   }
   throw new Response("Invalid action",{status:400});
 }catch(error){if(!(error instanceof Response))throw error;return data({error:await error.text(),preview:null,sent:null},{headers:crmHeaders,status:error.status});}
}

function CampaignForm({id,items}:{id:string;items:{id:number;name:string}[]}){
 const [channel,setChannel]=useState("sms"),[audience,setAudience]=useState("all");
 return <Form method="post" className="expired-editor" data-section-key="inventory-promotional-campaign">
   <input type="hidden" name="intent" value="preview"/><input type="hidden" name="campaign" value={id}/>
   <input type="hidden" name="provider" value={channel==="sms"?"custom_bd_http":"whatsapp_qr_api"}/>
   <p>Only customers who opted in to this channel are included. Review and send up to five recipients per batch. Unknown outcomes are not retried automatically.</p>
   <label>Channel<select name="channel" value={channel} onChange={e=>setChannel(e.target.value)}><option value="sms">SMS (Custom HTTP gateway)</option><option value="whatsapp">WhatsApp (approved relay)</option></select></label>
   <label>Recipients<select name="audience" value={audience} onChange={e=>setAudience(e.target.value)}><option value="all">All opted-in customers</option><option value="product">Specific product buyers</option><option value="due">Customers with recorded dues</option></select></label>
   {audience==="product"&&<label>Product<select name="product" required><option value="">Choose product</option>{[...new Map(items.map(item=>[item.id,item.name])).entries()].map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>}
   {audience==="due"&&<p>Only recorded CRM balances qualify. Older invoices and unrecorded payments are not inferred.</p>}
   <label>Offer message<textarea name="message" required maxLength={640}/></label><button>Preview recipients</button>
 </Form>;
}

export default function InventoryCrm(){
 const d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),p=d.profile,preview=result?.preview,sent=result?.sent;
 const last=d.history.at(-1);
 return <main className="support-workspace" data-section-key="inventory-crm">
   <Link to="/inventory/pos">Point of Sale</Link><h1>{d.campaign?"Promotional Campaign":p?"Customer 360° Profile":"Customer CRM"}</h1>
   <nav aria-label="Inventory CRM"><Link to="/inventory/customers">Customers</Link>{d.allowed&&<> · <Link to="/inventory/customers?tab=promotional">Promotional Campaign</Link></>}</nav>
   {result?.error&&<p role="alert">{result.error}</p>}
   {d.campaign?<>
     {d.campaignId&&<CampaignForm id={d.campaignId} items={d.items}/>}
     {preview&&<Form method="post" className="expired-editor"><h2>Review campaign batch</h2>
       <p>{preview.count} eligible recipients · {preview.channel} · {preview.audience}</p><p style={{whiteSpace:"pre-wrap"}}>{preview.message}</p>
       {Object.entries({intent:"send",campaign:preview.id,channel:preview.channel,provider:preview.provider,audience:preview.audience,product:preview.product,message:preview.message,after:preview.after,snapshot:preview.snapshot}).map(([key,value])=><input type="hidden" key={key} name={key} value={value}/>)}
       <label><input type="checkbox" name="confirm" required/> Confirm promotional send</label><button disabled={!preview.count}>Send reviewed batch</button>
     </Form>}
     {sent&&<section className="expired-editor" role="status"><p>Gateway accepted: {sent.accepted} · Unknown: {sent.unknown} · Skipped: {sent.skipped}</p>
       {sent.next&&<Form method="post">{Object.entries({...sent.continuation,after:sent.next,intent:"preview"}).map(([key,value])=><input type="hidden" key={key} name={key} value={value}/>)}<button>Preview next batch</button></Form>}
     </section>}
   </>:p?<>
     <section className="expired-editor"><h2>{p.name}</h2><p>{p.customer_type} · {p.phone}</p>{p.address&&<p>{p.address}</p>}
       <p>Purchased: {cash(p.total_purchased)} · Paid: {cash(p.total_paid)} · Due: {cash(p.total_due)}</p>
       {p.consent&&<Form method="post"><input type="hidden" name="intent" value="consent"/><input type="hidden" name="id" value={p.id}/>
         <ConsentFields sms={p.consent.sms} whatsapp={p.consent.whatsapp}/><button>Save consent</button>
       </Form>}
     </section>
     <section className="expired-editor"><h2>Purchase history</h2>{!d.history.length&&<p>No linked purchases on this page.</p>}
       <ul>{d.history.map(row=><li key={`${row.document_id}:${row.line_no}`}><Link to={`/inventory/pos?invoice=${row.document_id}`}>{row.item_name}</Link> · {row.issued_at} · Qty {row.quantity_milli/1000} · {cash(row.line_minor)}{row.serial&&` · Serial ${row.serial}`}{row.mac&&` · MAC ${row.mac}`}{row.is_gift===1&&" · Gift"}{row.warranty_name&&` · Warranty: ${row.warranty_name}, expires ${row.warranty_expires_on}`}</li>)}</ul>
       {last&&new Set(d.history.map(row=>row.document_id)).size===20&&<Link to={`?customer=${p.id}&before=${last.document_id}`}>Older purchases</Link>}
       <p>Only explicitly recorded gifts and warranties appear. Old unlinked invoices are not matched by name.</p>
     </section>
   </>:<>
     <Form method="get" className="expired-editor"><label>Find by name or phone<input name="q" defaultValue={d.query} maxLength={140} required/></label><button>Search</button></Form>
     {!!d.query&&<ul>{d.matches.map(row=><li key={row.id}><Link to={`?customer=${row.id}`}>{row.name} · {row.phone}</Link></li>)}{!d.matches.length&&<li>No matches</li>}</ul>}
     <Form method="post" className="expired-editor" data-section-key="inventory-crm-create"><h2>Add customer</h2><input type="hidden" name="intent" value="create"/>
       <label>Name<input name="name" maxLength={140} required/></label><label>International phone<input name="phone" type="tel" maxLength={20} required/></label>
       <label>Address<input name="address" maxLength={400}/></label><label>Customer type<input name="customer_type" maxLength={60} required/></label>
       {d.allowed&&<ConsentFields/>}<button>Create customer</button>
     </Form>
   </>}
 </main>;
}

function ConsentFields({sms=false,whatsapp=false}:{sms?:boolean;whatsapp?:boolean}){
 return <fieldset><legend>Promotional consent</legend><label><input type="checkbox" name="sms_consent" defaultChecked={sms}/> SMS</label>
   <label><input type="checkbox" name="whatsapp_consent" defaultChecked={whatsapp}/> WhatsApp</label>
   <label><input type="checkbox" name="consent_recorded"/> Customer confirmed permission for the channels selected</label>
 </fieldset>;
}