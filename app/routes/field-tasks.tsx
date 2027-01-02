import {Form,data,useActionData,useLoaderData,useRevalidator,useNavigation} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {useEffect,useRef,useState} from "react";
import {fieldTicketBoard,resolveFieldTicket,fieldTicketMenuVisible} from "../lib/field-tickets.server";
import {getStaffSession,type AuthEnv} from "../lib/auth.server";
import {fieldTicketHref} from "../lib/field-ticket-links";
import FieldTicketView from "../components/FieldTicketView";
import {fieldBoard,fieldChange} from "../lib/field-dispatch.server";
import CustomerMacScanner from "../components/CustomerMacScanner";
import "../components/expired-portal.css";
export async function loader({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env,view=new URL(request.url).searchParams.get("view");
 const headers={"Cache-Control":"private, no-store"};
 if(view==="tickets"||view==="ticket-history")return data({mode:"tickets" as const,board:await fieldTicketBoard(env,request,view==="ticket-history")},{headers});
 const board=await fieldBoard(env,request),actor=await getStaffSession(env as AuthEnv,request);
 return data({mode:"dispatch" as const,board,showTickets:!!actor&&await fieldTicketMenuVisible(env,actor)},{headers});
}
export async function action({context,request}:ActionFunctionArgs){
 try{if(new URL(request.url).searchParams.get("view")==="tickets")return data(await resolveFieldTicket(context.cloudflare.env,request),{headers:{"Cache-Control":"private, no-store"}});return await fieldChange(context.cloudflare.env,request,Object.fromEntries(await request.formData()))}
 catch(error){if(error instanceof Response)return data({message:await error.text()},{status:error.status,headers:{"Cache-Control":"private, no-store"}});throw error}
}
export default function FieldTasks(){
 const loaded=useLoaderData<typeof loader>();
 return loaded.mode==="tickets"?<FieldTicketView board={loaded.board}/>:<FieldDispatch d={loaded.board} showTickets={loaded.showTickets}/>;
}
function FieldDispatch({d,showTickets}:{d:Awaited<ReturnType<typeof fieldBoard>>;showTickets:boolean}){
 const out=useActionData<typeof action>(),r=useRevalidator(),[kind,setKind]=useState("support"),[sharing,setSharing]=useState(false),[notice,setNotice]=useState("");
 const busy=useNavigation().state!=="idle";
 const watch=useRef<number|null>(null);
 useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==="visible"&&r.state==="idle")void r.revalidate()},30000);return()=>clearInterval(timer)},[r]);
 useEffect(()=>{
  if(!sharing)return;
  let active=true;
  const send=async(data:Record<string,unknown>)=>{const response=await fetch("/api/field-tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),keepalive:data.op==="stop"});if(!response.ok)throw Error("Location sharing unavailable");return response.json() as Promise<{share?:string}>};
  const stop=()=>{if(document.hidden)setSharing(false)};
  void send({op:"start"}).then(({share})=>{if(!active){void send({op:"stop"}).catch(()=>{});return}watch.current=navigator.geolocation.watchPosition(p=>{if(active)void send({op:"position",share,latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,stamp:p.timestamp}).catch(()=>{setSharing(false);setNotice("Location update unavailable")})},()=>{setNotice("Location permission or signal unavailable");setSharing(false)},{enableHighAccuracy:true,maximumAge:0,timeout:20000})}).catch(()=>{setNotice("Location sharing unavailable");setSharing(false)});
  document.addEventListener("visibilitychange",stop);
  return ()=>{active=false;document.removeEventListener("visibilitychange",stop);if(watch.current!==null)navigator.geolocation.clearWatch(watch.current);void send({op:"stop"}).catch(()=>{})};
 },[sharing]);
 return <main className="support-workspace"><h1>Field dispatch</h1>{showTickets&&<p><a href={fieldTicketHref}>My assigned tickets</a></p>}<p>Assign visits within your Branch/POP. The registered customer confirms completed work with a one-time code.</p>{(out?.message||notice)&&<p role="status">{notice||out?.message}</p>}
 {d.manage&&<section className="expired-editor"><h2>Assign field work</h2><Form method="post" className="expired-grid"><input type="hidden" name="op" value="assign"/><input type="hidden" name="ref" value={d.ref}/><label>Visit<select name="kind" value={kind} onChange={e=>setKind(e.target.value)}><option value="support">Support ticket</option><option value="connection">New connection</option></select></label><label>Customer code<input name="customer" required/></label>{kind==="support"&&<label>Ticket number<input name="ticket" required/></label>}<label>Technician<select name="staff" required>{d.staff.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><button>Assign</button></Form></section>}
 {d.work&&d.tasks.some(t=>!t.completed_at&&t.assigned_to===d.staffId)&&<button onClick={()=>setSharing(!sharing)}>{sharing?"Stop sharing location":"Share my location during this visit"}</button>}
 {d.manage&&d.positions.length>0&&<section><h2>Technicians sharing location</h2>{d.positions.map(p=><p key={p.name+p.observed_ms}>{p.name} · {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)} · ±{Math.round(p.accuracy)} m · {new Date(p.observed_ms).toLocaleTimeString()}</p>)}</section>}
 {!d.tasks.length&&<p>No visible visits. A dispatcher must assign a customer in the technician's Branch/POP.</p>}
 {d.tasks.map(task=><article key={task.id} className="expired-editor"><h2>{task.customer} · {task.ticket_number||"New connection"}</h2><p>{task.technician} · {task.client_code} · {task.completed_at||"Assigned"}</p>
 {task.onu_id&&<p>ONU {task.identifier_value} · {task.onu_confirmed_at?"Linked with customer confirmation":"Verified selection; will link when the customer confirms completion"}</p>}
 {!task.completed_at&&task.assigned_to===d.staffId&&d.work&&<Form method="post" className="expired-editor"><input type="hidden" name="task" value={task.id}/>
 {d.canBindOnu&&<fieldset disabled={busy}><legend>ONU barcode verification</legend><p>Scan the installed ONU label, or enter its serial / MAC. NMS must have seen a unique online ONU in this customer's Branch/POP within 15 minutes. An existing conflicting mapping must be resolved by an authorized NMS operator.</p>
 <label>ONU serial or MAC<input name="barcode" maxLength={128} autoComplete="off" placeholder="SN: device serial or MAC address"/></label>
 <CustomerMacScanner targetName="barcode" mode="onu"/><button name="op" value="scan_onu" formNoValidate>Verify ONU for this visit</button></fieldset>}
 {task.onu_id&&<button name="op" value="clear_onu" formNoValidate disabled={busy}>Clear pending ONU selection</button>}
 {d.otpAvailable?<fieldset disabled={busy}><legend>Customer confirmation</legend><button name="op" value="send" formNoValidate>Send completion code</button>
 <label>Customer completion code (4 digits) <input name="code" inputMode="numeric" pattern="[0-9]{4}([0-9]{2})?" maxLength={6} autoComplete="off" required/></label><button name="op" value="complete">Confirm completion{task.onu_id?" and link ONU":""}</button></fieldset>:<p>Customer OTP is unavailable. An administrator must configure the OTP secret and SMS module before visits can be completed.</p>}
 </Form>}</article>)}</main>
}
