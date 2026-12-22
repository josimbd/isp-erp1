import {useEffect,useRef,useState} from "react"

type Row={module:string,tag:string,status:string,timestamp:string|null}
export function ModuleHealth({bn}:{bn:boolean}){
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
      const data=await response.json() as {modules:Row[]}
      if(!Array.isArray(data.modules)||!data.modules.length)throw Error()
      if(!controller.signal.aborted){setRows(data.modules);setState("ready")}
    }catch{if(!controller.signal.aborted)setState("error")}
  }
  return <div className="module-health">
    <button type="button" onClick={check} aria-busy={state==="loading"}>
      {bn?"সিস্টেমের অবস্থা দেখুন":"1-Click System Health"}
    </button>
    <div role="status">
      {state==="loading"&&(bn?"যাচাই চলছে…":"Checking…")}
      {state==="error"&&(bn?"যাচাই করা যায়নি":"Health check unavailable")}
      {state==="ready"&&<>
        <p>{bn?"ডেটা পড়া ও গত ২৪ ঘণ্টার ত্রুটি। কোনো লাইভ সংযোগ পরীক্ষা হয়নি।":"Data access and recent errors (24h). No live provider probes."}</p>
        <ul>{rows.map(row=><li key={row.module}>
          <strong>{row.tag}</strong>{" "}
          {row.status==="readable"?(bn?"পড়া যায়":"Readable"):row.status==="recent-error"?(bn?"সাম্প্রতিক ত্রুটি":"Recent error"):(bn?"অনুপলব্ধ":"Unavailable")}
          {row.timestamp&&<time dateTime={row.timestamp}>{row.timestamp}</time>}
        </li>)}</ul>
      </>}
    </div>
  </div>
}
