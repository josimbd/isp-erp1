import {useEffect,useRef,useState} from "react"

type Circuit={tag:string,device:string,id:string,until:string}
type Job={id:string,ticket:string,status:string,attempts:number,time:number}
type Row={module:string,tag:string,status:string,timestamp:string|null}
export function ModuleHealth({bn}:{bn:boolean}){
  const [circuits,setCircuits]=useState<Circuit[]|null>(null)
  const [jobs,setJobs]=useState<Job[]|null>(null)
  const [busy,setBusy]=useState(false)
  const [note,setNote]=useState("")
  async function retry(job:Job){
    if(busy||job.status!=="failed")return
    setBusy(true)
    try{
      const r=await fetch("/api/system/module-health",{method:"POST",credentials:"same-origin",
        headers:{"Content-Type":"application/json"},redirect:"error",cache:"no-store",
        body:JSON.stringify({id:job.id,ticket:job.ticket})})
      setNote(r.ok?(bn?"আবার চেষ্টা করার জন্য কিউতে রাখা হয়েছে":"Queued for retry"):
        (bn?"কাজটি কিউতে রাখা যায়নি":"Could not queue this job"))
      await check()
    }catch{setNote(bn?"ফলাফল অনিশ্চিত। আবার অবস্থা দেখুন।":"Result unknown. Check health again.")}
    finally{setBusy(false)}
  }
  const [rows,setRows]=useState<Row[]>([])
  const [state,setState]=useState<"idle"|"loading"|"ready"|"error">("idle")
  const request=useRef<AbortController|null>(null)
  useEffect(()=>()=>request.current?.abort(),[])
  async function check(){
    request.current?.abort()
    const controller=new AbortController()
    request.current=controller
    setState("loading")
    setRows([])
    try{
      const response=await fetch("/api/system/module-health",{signal:controller.signal,credentials:"same-origin",
        cache:"no-store",redirect:"error",headers:{Accept:"application/json"}})
      if(!response.ok)throw Error()
      const data=await response.json() as {modules:Row[],circuits:Circuit[]|null,failed_jobs:Job[]|null}
      if(!Array.isArray(data.modules)||!data.modules.length)throw Error()
      if(!controller.signal.aborted){setRows(data.modules);setCircuits(data.circuits);setJobs(data.failed_jobs);setState("ready")}
    }catch{if(!controller.signal.aborted)setState("error")}
  }
  return <div className="module-health">
    <button type="button" onClick={check} aria-busy={state==="loading"}>
      {bn?"সিস্টেমের অবস্থা দেখুন":"1-Click System Health"}
    </button>
    <div role="status">
      {note&&<p>{note}</p>}
      {state==="loading"&&(bn?"যাচাই চলছে…":"Checking…")}
      {state==="error"&&(bn?"যাচাই করা যায়নি":"Health check unavailable")}
      {state==="ready"&&<>
        <p>{bn?"ডেটা পড়া ও গত ২৪ ঘণ্টার ত্রুটি। কোনো লাইভ সংযোগ পরীক্ষা হয়নি।":"Data access and recent errors (24h). No live provider probes."}</p>
        <ul>{rows.map(row=><li key={row.module}>
          <strong>{row.tag}</strong>{" "}
          {row.status==="readable"?(bn?"পড়া যায়":"Readable"):row.status==="recent-error"?(bn?"সাম্প্রতিক ত্রুটি":"Recent error"):(bn?"অনুপলব্ধ":"Unavailable")}
          {row.timestamp&&<time dateTime={row.timestamp}>{row.timestamp}</time>}
        </li>)}</ul>
        {(!circuits||!jobs)&&<p>{bn?"ডিভাইস বা কিউয়ের তথ্য অনুপলব্ধ":"Device or queue details unavailable"}</p>}
        {!!circuits?.length&&<ul>{circuits.map(c=><li key={c.device+c.id}>
          <strong>{c.tag}</strong> {c.device} {c.id} · {bn?"পরবর্তী চেষ্টা":"Next probe"} <time dateTime={c.until}>{new Date(c.until).toLocaleTimeString()}</time>
        </li>)}</ul>}
        {!!jobs?.length&&<><h4>{bn?"অসমাপ্ত কাজ":"Failed jobs"}</h4>
          <ul>{jobs.map(j=><li key={j.id}>{j.id} · {new Date(j.time).toLocaleString()} · {j.attempts} {bn?"বার চেষ্টা":"attempts"}{" "}
            {j.status==="failed"?<button type="button" disabled={busy} onClick={()=>retry(j)}>{bn?"আবার চেষ্টা করুন":"Retry"}</button>:
            (bn?"আগে ডেলিভারি যাচাই করুন":"Verify delivery first")}
          </li>)}</ul></>}
      </>}
    </div>
  </div>
}
