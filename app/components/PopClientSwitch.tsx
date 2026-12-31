import {useEffect,useRef,useState} from "react";
import {useFetcher,useRevalidator} from "react-router";
import {answersBn,SuiteDialog,useCopy} from "./BranchSuite";
import type {SwitchClient} from "../lib/pop-client-switch.server";

export type PopSwitch={id:number;running:number;stopped:number};
type Run={on:boolean;total:number;done:number;waiting:number;failed:{name:string;reason:string}[];stopped?:boolean};
/** Turns every client line of one POP off, or turns the same clients on again. */
export function PopClientSwitch({pop,count,onClose}:{pop:{id:number;name:string};count:PopSwitch;onClose:()=>void}){
 const {copy,number,language}=useCopy(),{revalidate}=useRevalidator(),starter=useFetcher<{error?:string;turnOn?:boolean;clients?:SwitchClient[]}>();
 const [run,setRun]=useState<Run|null>(null),[working,setWorking]=useState(false),stop=useRef(false);
 useEffect(()=>()=>{stop.current=true;},[]);
 useEffect(()=>{
  const {clients,turnOn}=starter.data??{};
  if(clients)void change(clients,!!turnOn);
 },[starter.data]);
 // One request per client, through the same checked service as the client's own ON/OFF switch.
 async function change(clients:SwitchClient[],on:boolean){
  const left=[...clients],now:Run={on,total:clients.length,done:0,waiting:0,failed:[]};
  stop.current=false;setWorking(true);setRun({...now});
  const worker=async()=>{
   for(let client=left.shift();client&&!stop.current;client=left.shift()){
    let reason="";
    try{
     const response=await fetch("/api/customer-connection-control",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({customer_id:client.id,desired_state:on?"on":"off",expected_version:client.version})});
     const answer=await response.json() as {success:boolean;error?:string;sync_state?:string};
     if(!response.ok||!answer.success)reason=answer.error||copy("Could not change.","বদলানো যায়নি।");
     else if(answer.sync_state!=="synced")now.waiting++;
    }catch{reason=copy("No answer from the server.","সার্ভার থেকে উত্তর আসেনি।");}
    now.done++;
    if(reason)now.failed.push({name:[client.code,client.name].filter(Boolean).join(" · "),reason});
    setRun({...now});
   }
  };
  await Promise.all([worker(),worker(),worker()]);
  setRun({...now,stopped:now.done<now.total});setWorking(false);void revalidate();
 }
 const start=(on:boolean)=>void starter.submit({intent:"pop-clients",pop_id:String(pop.id),state:on?"on":"off"},{method:"post",action:"/branches"});
 const busy=working||starter.state!=="idle",good=run?run.done-run.failed.length-run.waiting:0;
 return <SuiteDialog title={pop.name+" · "+copy("Client lines","গ্রাহকের লাইন")} onClose={onClose}><div className="bs-login-panel">
  <p>{copy("Can be turned off","বন্ধ করা যাবে")}: <strong>{number(count.running)}</strong> · {copy("Turned off by this switch","এই সুইচে বন্ধ করা")}: <strong>{number(count.stopped)}</strong></p>
  {!run&&<p>{copy("Off cuts the internet of every running client of this POP. Clients that are already off stay as they are, and On brings back only the clients this switch turned off. Sub-POP clients are not included.","বন্ধ করলে এই POP-এর সব চালু গ্রাহকের ইন্টারনেট বন্ধ হবে। আগে থেকে বন্ধ গ্রাহক যেমন আছে তেমনই থাকবে, আর চালু করলে শুধু এই সুইচে বন্ধ করা গ্রাহকরাই ফিরবে। Sub-POP-এর গ্রাহক এর মধ্যে নেই।")}</p>}
  {run&&<div role="status"><progress value={run.done} max={run.total||1} aria-label={copy("Progress","অগ্রগতি")}/>
   <p>{run.total===0?copy("No client to change.","বদলানোর মতো গ্রাহক নেই।"):`${run.on?copy("Turned on","চালু"):copy("Turned off","বন্ধ")}: ${number(good)} / ${number(run.total)}`}
    {run.waiting>0&&" · "+copy("Waiting for the router: ","রাউটারের অপেক্ষায়: ")+number(run.waiting)}{run.failed.length>0&&" · "+copy("Not changed: ","হয়নি: ")+number(run.failed.length)}</p>
   {working&&<p>{copy("Keep this window open until it ends.","শেষ না হওয়া পর্যন্ত এই উইন্ডো খোলা রাখুন।")}</p>}
   {run.stopped&&<p>{copy("Stopped. Press the button again to do the rest.","থামানো হয়েছে। বাকিদের জন্য আবার বাটন চাপুন।")}</p>}</div>}
  {!!run?.failed.length&&<ul className="bs-failed">{run.failed.slice(0,20).map((x,i)=><li key={i}><strong>{x.name}</strong> {x.reason}</li>)}{run.failed.length>20&&<li>+{number(run.failed.length-20)}</li>}</ul>}
  {starter.data?.error&&<p role="alert">{language==="bn"?answersBn[starter.data.error]??starter.data.error:starter.data.error}</p>}
  <div className="bs-actions">
   {working?<button type="button" className="bs-plain" onClick={()=>{stop.current=true;}}>{copy("Stop","থামান")}</button>:<>
    {count.running>0&&<button type="button" className="bs-3d" data-tone="bad" disabled={busy} onClick={()=>start(false)}>{copy("Turn off","বন্ধ করুন")} ({number(count.running)})</button>}
    {count.stopped>0&&<button type="button" className="bs-3d" disabled={busy} onClick={()=>start(true)}>{copy("Turn on","চালু করুন")} ({number(count.stopped)})</button>}
    {count.running+count.stopped===0&&<p>{copy("This POP has no client line to change.","এই POP-এ বদলানোর মতো কোনো গ্রাহকের লাইন নেই।")}</p>}</>}
  </div></div></SuiteDialog>;
}
