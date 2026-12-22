import { StudioTable } from "../components/StudioTable";
import {Form,Link,useActionData,useLoaderData,useNavigation} from 'react-router';
import type {ActionFunctionArgs,LoaderFunctionArgs} from 'react-router';
import {isSameOrigin} from '../lib/auth.server';
import {retentionAccess,retentionQueue,retentionPreview,recordRetentionAction,retentionFail,retentionHeaders} from '../lib/customer-retention.server';
import {action as sendCustomerSms} from './api.sms-send.tsx';
import './customer-retention.css';
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env,access=await retentionAccess(env,request),raw=new URL(request.url).searchParams.get('after')||'0';
 if(!/^\d{1,15}$/.test(raw)||!Number.isSafeInteger(Number(raw)))return retentionFail(400,'Invalid page');
 return {...await retentionQueue(env,access,Number(raw)),after:Number(raw)};
}
type Preview=Awaited<ReturnType<typeof retentionPreview>>&{requestId:string};
export async function action(input:ActionFunctionArgs):Promise<{message:string;preview:Preview|null}>{
 const {context,request}=input,env=context.cloudflare.env;
 if(request.method!=='POST'||!isSameOrigin(request))return retentionFail(403,'Invalid request');
 const access=await retentionAccess(env,request),form=await request.formData(),id=Number(form.get('customer_id'));
 if(!Number.isSafeInteger(id)||id<=0)return retentionFail(400,'Invalid customer');
 const preview=await retentionPreview(env,access,id),op=form.get('op');
 if(op==='preview')return {message:'Review the evidence and choose one follow-up action.',preview:{...preview,requestId:crypto.randomUUID()}};
 const requestId=String(form.get('request_id')||''),snapshot=String(form.get('snapshot')||''),note=String(form.get('note')||'').trim();
 if(snapshot!==preview.snapshot)return retentionFail(409,'Customer evidence changed; preview again');
 if(op==='send_sms'){
  if(!preview.smsAllowed||note.length<1||note.length>640)return retentionFail(403,'SMS requires current consent, the enabled SMS module, and a message of at most 640 characters');
  const headers=new Headers(request.headers);headers.set('Content-Type','application/json');headers.delete('Content-Length');
  const smsRequest=new Request(request.url,{method:'POST',headers,body:JSON.stringify({customer_id:id,request_id:requestId,message:note,purpose:'retention',retention_snapshot:snapshot})});
  const response=await sendCustomerSms({...input,request:smsRequest});
  const result=await response.json() as {success:boolean;status?:string;error?:string;message?:string};
  await recordRetentionAction(env,access,preview,{requestId,snapshot,kind:'sms',outcome:result.status||'rejected',note});
  return {message:result.message||result.error||'Delivery could not be confirmed. Check the existing SMS history before retrying.',preview:null};
 }
 if(op!=='ticket'&&op!=='outcome')return retentionFail(400,'Unknown action');
 await recordRetentionAction(env,access,preview,{requestId,snapshot,kind:op,outcome:op==='ticket'?'follow_up':String(form.get('outcome')||''),note});
 return {message:op==='ticket'?'A follow-up is available in the existing Support workspace. An already open retention ticket was reused.':'Follow-up outcome recorded. Customer service and billing remain under their existing controls.',preview:null};
}
export const headers=()=>retentionHeaders;
export default function CustomerRetention(){
 const data=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),busy=useNavigation().state!=='idle',preview=result?.preview;
 return <main className="retention-workspace"><header><h1>Customer Retention &amp; Win-Back</h1><p>Review service expiry, repeated support requests and fresh network evidence. Priority is an explainable review score, not a prediction of an individual’s decision.</p></header>
 {result?.message&&<p role="status" className="retention-notice">{result.message}</p>}
 {preview&&<section className="retention-panel"><h2>Review · {preview.name}</h2><p>{preview.client_code||preview.id} · {preview.segment==='win_back'?'Win-back':'At risk'} · Priority {preview.score}/100</p><ul>{preview.reasons.map(r=><li key={r}>{r}</li>)}</ul>
 <Form method="post"><input type="hidden" name="customer_id" value={preview.id}/><input type="hidden" name="request_id" value={preview.requestId}/><input type="hidden" name="snapshot" value={preview.snapshot}/><label>Follow-up note or SMS draft<textarea name="note" data-menu-key="customer-retention.note" rows={4} required maxLength={1600} defaultValue={preview.draft}/></label><label>Contact outcome<select name="outcome" data-menu-key="customer-retention.outcome"><option value="contacted">Contacted</option><option value="interested">Interested</option><option value="declined">Declined</option><option value="retained">Retained (record only)</option><option value="do_not_contact">Customer requested no messages</option></select></label><div className="retention-actions"><button name="op" value="ticket" data-menu-key="customer-retention.create-follow-up" disabled={busy}>Create support follow-up</button><button name="op" value="outcome" data-menu-key="customer-retention.record-outcome" disabled={busy}>Record outcome</button>{preview.smsAllowed&&<button name="op" value="send_sms" data-menu-key="customer-retention.send-sms" disabled={busy}>Send this SMS</button>}</div><p>SMS requires recorded opt-in and the SMS master switch. Each customer can receive at most one retention SMS in 24 hours. Recording a no-message request revokes SMS and WhatsApp consent. Billing changes require the existing billing approval flow.</p></Form></section>}
 <section className="retention-panel"><h2>Review queue</h2><p>{data.rows.length} matches in this page of up to 200 scoped customers. SMS module: {data.smsEnabled?'enabled':'off'}.</p><div className="retention-table"><StudioTable tableId="t1"><thead><tr><th>Customer</th><th>Priority</th><th>Evidence</th><th>Last follow-up</th><th>Action</th></tr></thead><tbody>{data.rows.map(c=><tr key={c.id}><td><strong>{c.name}</strong><br/>{c.client_code||c.id}<br/>{c.segment==='win_back'?'Win-back':'At risk'}</td><td>{c.score}/100</td><td><ul>{c.reasons.map(r=><li key={r}>{r}</li>)}</ul></td><td>{c.last_contact||'No recorded contact'}<br/>{c.last_outcome?.replaceAll('_',' ')}</td><td><Form method="post"><input type="hidden" name="customer_id" value={c.id}/><button name="op" value="preview" data-menu-key="customer-retention.preview" disabled={busy}>Preview follow-up</button></Form></td></tr>)}</tbody></StudioTable></div>{!data.rows.length&&<p>No matching signals in this page.</p>}<nav className="retention-actions">{data.after>0&&<Link to="/customer-retention" data-menu-key="customer-retention.first-page">First page</Link>}{data.next&&<Link to={'/customer-retention?after='+data.next} data-menu-key="customer-retention.next-page">Next customers</Link>}<Link to="/support" data-menu-key="customer-retention.support">Support workspace</Link></nav></section></main>;
}
