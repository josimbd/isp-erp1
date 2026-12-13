import { StudioTable } from "../components/StudioTable";
import {Form,Link,data,useActionData,useLoaderData,useNavigation,type ActionFunctionArgs,type LoaderFunctionArgs} from 'react-router';
import {getStaffSession,isSameOrigin} from '../lib/auth.server';
import {createTurboBoost,cancelTurboBoost,turboAccess,turboHead,turboView} from '../lib/turbo-boost.server';
import {prepareMikrotikAgentCommand} from '../../workers/lib/mikrotik-agent';
import {formatPingTimestamp} from '../lib/ping-timestamp';
import './customer-turbo-boost.css';

const headers={'Cache-Control':'private, no-store'};
function customerId(request:Request){const raw=new URL(request.url).searchParams.get('customer_id');if(!raw)return null;
 if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<1)throw new Response('Invalid customer',{status:400,headers});return Number(raw);}
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env,actor=await getStaffSession(env,request);
 if(!actor)throw new Response('Staff login required',{status:401,headers});
 return data(await turboView(env,actor,customerId(request)),{headers});
}
export async function action({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env,actor=await getStaffSession(env,request);
 if(!actor||request.method!=='POST'||!isSameOrigin(request))throw new Response('Unauthorized',{status:403,headers});
 const tenant=await turboAccess(env,actor),form=await request.formData(),intent=String(form.get('intent'));
 try{
  if(intent==='limit'){
   if(!await turboHead(env.DB,actor))throw new Response('Head office administrator required',{status:403});
   const minutes=Number(form.get('minutes'));
   if(!Number.isSafeInteger(minutes)||minutes<15||minutes>1440)throw new Response('Choose 15 to 1,440 minutes',{status:400});
   await env.DB.batch([env.DB.prepare("INSERT INTO settings(key,value) VALUES('turbo_boost.max_minutes',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(minutes)),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'turbo-boost.limit','customers','tenant',?,?)").bind(actor.staffId,tenant,JSON.stringify({max_minutes:minutes}))]);
   return data({message:'Duration limit saved. Existing deadlines stay as issued.'},{headers});
  }
  if(intent==='cancel'){
   await cancelTurboBoost(env,actor,String(form.get('boost_id')),prepareMikrotikAgentCommand);
   return data({message:'Current profile queued for restoration. Wait for router confirmation.'},{headers});
  }
  const id=customerId(request);
  if(intent!=='create'||!id||Number(form.get('customer_id'))!==id||form.get('confirmed')!=='yes')throw new Response('Review and confirm the selected customer',{status:400});
  await createTurboBoost(env,actor,{id:String(form.get('request_id')),customerId:id,packageId:Number(form.get('package_id')),minutes:Number(form.get('minutes')),snapshot:String(form.get('snapshot'))},prepareMikrotikAgentCommand);
  return data({message:'Boost requested. Its status becomes active only after the router confirms the profile.'},{headers});
 }catch(error){if(error instanceof Response&&error.status<500)return data({error:await error.text()},{status:error.status,headers});throw error;}
}
export default function TurboBoost(){
 const view=useLoaderData<typeof loader>(),result=useActionData<typeof action>() as {message?:string;error?:string}|undefined,pending=useNavigation().state!=='idle';
 return <main className="turbo-boost"><header><Link to="/customers">Customers</Link><h1>Turbo Boost</h1><p>Apply a temporary verified speed profile without changing the customer's package, monthly bill, invoices or expiry date.</p></header>
  {result?.error&&<p role="alert">{result.error}</p>}{result?.message&&<p role="status">{result.message}</p>}
  <Form method="get" className="turbo-form"><label>Customer ID<input name="customer_id" type="number" min="1" required defaultValue={view.customer?.id} data-menu-key="turbo-customer-id"/></label><button data-menu-key="turbo-find-customer">Open customer</button></Form>
  {!view.ready&&<p role="status">The reviewed Turbo Boost database update is required before this feature can be used.</p>}
  {view.customer&&<section><h2>{view.customer.name} · #{view.customer.id}</h2><p>{view.customer.username} · {view.customer.package_name} · Current profile: {view.customer.profile}</p>
   {view.eligibility?<p role="status">{view.eligibility}</p>:view.ready&&<Form method="post" className="turbo-form" key={view.requestId}>
    <input type="hidden" name="intent" value="create"/><input type="hidden" name="request_id" value={view.requestId}/><input type="hidden" name="customer_id" value={view.customer.id}/><input type="hidden" name="snapshot" value={view.snapshotKey}/>
    <label>Temporary profile<select name="package_id" required data-menu-key="turbo-profile"><option value="">Select verified profile</option>{view.packages.filter(p=>p.mikrotik_profile_name!==view.customer!.profile).map(p=><option key={p.id} value={p.id}>{p.name} · {p.mikrotik_profile_name}</option>)}</select></label>
    <label>Minutes<input name="minutes" type="number" min="5" max={view.limit} defaultValue={Math.min(30,view.limit)} required data-menu-key="turbo-duration"/></label>
    <label className="turbo-confirm"><input type="checkbox" name="confirmed" value="yes" required data-menu-key="turbo-confirm"/>I confirm the temporary profile for this customer.</label>
    <button disabled={pending} data-menu-key="turbo-create">Request boost</button>
   </Form>}
  </section>}
  <p>Restoration is checked every five minutes and when the router next receives a command. An offline router can delay restoration; the result stays pending until verified. A later Internet OFF, package change or permission withdrawal ends the boost. A router or PPPoE identity change requires review of the original router.</p>
  {view.ready&&<section><h2>Boost history</h2><Link to={view.customer?`?customer_id=${view.customer.id}`:'?'} data-menu-key="turbo-refresh">Refresh status</Link><div className="turbo-table"><StudioTable tableId="t1"><thead><tr><th>Customer</th><th>Profile / deadline</th><th>Verified state</th><th>Action</th></tr></thead><tbody>{view.rows.map((row:any)=><tr key={row.id}>
   <td><Link to={`?customer_id=${row.customer_id}`}>{row.customer_name} · #{row.customer_id}</Link></td><td>{row.boost_profile}<small>{formatPingTimestamp(new Date(row.expires_at_ms).toISOString())}</small></td><td><strong>{row.status}</strong><small>{row.reason}</small>{row.restore_error&&<small>{row.restore_error}</small>}</td>
   <td>{row.status!=='restored'&&<Form method="post"><input type="hidden" name="intent" value="cancel"/><input type="hidden" name="boost_id" value={row.id}/><button disabled={pending} data-menu-key="turbo-restore">{row.status==='restoring'?'Retry restoration':'End boost'}</button></Form>}</td>
  </tr>)}{!view.rows.length&&<tr><td colSpan={4}>No boosts in your current scope.</td></tr>}</tbody></StudioTable></div></section>}
  {view.head&&<details><summary>ISP duration limit</summary><Form method="post" className="turbo-form"><input type="hidden" name="intent" value="limit"/><label>Maximum minutes<input type="number" name="minutes" min="15" max="1440" defaultValue={view.limit} required data-menu-key="turbo-max-duration"/></label><button disabled={pending} data-menu-key="turbo-save-limit">Save limit</button></Form></details>}
 </main>;
}
