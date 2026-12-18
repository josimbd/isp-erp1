export const aiTaskStates=["queued","running","paused","review_required","succeeded","failed","cancelled"] as const;
export const aiTaskKinds=["backup_verify","restore_preview","provider_receipt_review","host_health_review","release_candidate_review"] as const;
type State=typeof aiTaskStates[number];
type Kind=typeof aiTaskKinds[number];
export type AITaskReport={
  counts:Record<State,number>;total:number;observed_at_ms:number;next_offset:number|null;
  items:Array<{task_ref:string;worker_ref:string;kind:Kind;state:State;updated_at_ms:number;lease_expired:boolean}>;
};
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const natural=(x:unknown,max:number):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0&&x<=max;
const exact=(x:Record<string,unknown>,keys:readonly string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));

/** Return only approved observations, not arbitrary provider JSON or inferred execution. */
export function parseAITaskReport(x:unknown,now:number):AITaskReport|null{
  if(!object(x)||!exact(x,["counts","total","observed_at_ms","next_offset","items"])||
    !natural(now,8.64e15)||!natural(x.observed_at_ms,now+30_000)||x.observed_at_ms<now-120_000||
    !natural(x.total,10_000)||!object(x.counts)||!exact(x.counts,aiTaskStates)||
    !Array.isArray(x.items)||x.items.length!==Math.min(25,x.total)||
    (x.total>25?x.next_offset!==25:x.next_offset!==null))return null;
  const counts=Object.create(null) as AITaskReport["counts"];
  for(const state of aiTaskStates){
    const count=x.counts[state];
    if(!natural(count,10_000))return null;
    counts[state]=count;
  }
  if(Object.values(counts).reduce((a,b)=>a+b,0)!==x.total)return null;
  const refs=new Set<string>(),observed:Partial<Record<State,number>>={};
  const items:AITaskReport["items"]=[];
  for(const row of x.items){
    if(!object(row)||!exact(row,["task_ref","worker_ref","kind","state","updated_at_ms","lease_expired"])||
      typeof row.task_ref!=="string"||!/^task-[0-9a-f]{24}$/.test(row.task_ref)||refs.has(row.task_ref)||
      typeof row.worker_ref!=="string"||!/^worker-[0-9a-f]{24}$/.test(row.worker_ref)||
      !aiTaskStates.some(v=>v===row.state)||!aiTaskKinds.some(v=>v===row.kind)||
      !natural(row.updated_at_ms,x.observed_at_ms)||typeof row.lease_expired!=="boolean"||
      (row.lease_expired&&row.state!=="running"))return null;
    const state=row.state as State;
    observed[state]=(observed[state]??0)+1;
    if(observed[state]>counts[state])return null;
    refs.add(row.task_ref);
    items.push({task_ref:row.task_ref,worker_ref:row.worker_ref,kind:row.kind as Kind,state,
      updated_at_ms:row.updated_at_ms,lease_expired:row.lease_expired});
  }
  return {counts,total:x.total,items,observed_at_ms:x.observed_at_ms,next_offset:x.next_offset as number|null};
}
