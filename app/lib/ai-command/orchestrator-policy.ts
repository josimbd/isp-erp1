// Pure admission and fallback only, no external calls and no trusted evidence
// accepted from a user/model. All external providers require an approved adapter.
export type Meter={state:"UNKNOWN"|"STALE"|"LOCAL_ONLY"|"PROVIDER_VERIFIED"|"EXHAUSTED";localCap:number;localUsed:number;reserved:number;providerLimit:number|null;providerUsed:number|null;fresh:boolean};
export type ProviderCandidate={id:string;priority:number;tier:number;enabled:boolean;verified:boolean;adapterReady:boolean;billingMode:"LOCAL_ZERO_EXTERNAL_COST"|"FREE_ONLY"|"PAID_ALLOWED"|"UNKNOWN";paidBudgetVerified:boolean;meters:readonly Meter[]};
export type AttemptOutcome="NOT_ATTEMPTED"|"LOCAL_NO_MATCH"|"REJECTED_BEFORE_SEND"|"DEFINITE_QUOTA_REJECTION"|"DEFINITE_NO_WORK"|"COMPLETED"|"UNKNOWN";
const nat=(n:number)=>Number.isSafeInteger(n)&&n>=0;
export function meterAvailable(m:Meter){
 if(!m.fresh||!["LOCAL_ONLY","PROVIDER_VERIFIED"].includes(m.state)||![m.localCap,m.localUsed,m.reserved].every(nat)||m.localUsed+m.reserved>=m.localCap)return false;
 if(m.state==="PROVIDER_VERIFIED")return m.providerLimit!==null&&m.providerUsed!==null&&nat(m.providerLimit)&&nat(m.providerUsed)&&Math.max(m.localUsed,m.providerUsed)+m.reserved<m.providerLimit;
 return true;
}
export function selectAIProvider(candidates:readonly ProviderCandidate[],opts:{moduleEnabled:boolean;externalEnabled:boolean;allowPaid:boolean;outcomes:ReadonlyMap<string,AttemptOutcome>}){
 if(!opts.moduleEnabled)return {selected:null,reason:"module_off",skipped:[] as string[]};
 if([...opts.outcomes.values()].some(o=>o==="UNKNOWN"))return {selected:null,reason:"unknown_outcome_hold",skipped:[] as string[]};
 if([...opts.outcomes.values()].some(o=>o==="COMPLETED"))return {selected:null,reason:"already_completed",skipped:[] as string[]};
 const sorted=[...candidates].sort((a,b)=>a.priority-b.priority);
 if(sorted.some(p=>!Number.isSafeInteger(p.priority)||p.priority<1)||new Set(sorted.map(p=>p.priority)).size!==sorted.length)return {selected:null,reason:"priority_conflict",skipped:[] as string[]};
 const skipped:string[]=[];
 for(const p of sorted){
  if(opts.outcomes.has(p.id)&&opts.outcomes.get(p.id)!=="NOT_ATTEMPTED"){skipped.push(p.id);continue;}
  if(!p.enabled||!p.verified||!p.adapterReady||p.billingMode==="UNKNOWN"||p.tier!==1&&!opts.externalEnabled||p.billingMode==="PAID_ALLOWED"&&(!opts.allowPaid||!p.paidBudgetVerified)||!p.meters.length||!p.meters.every(meterAvailable)){skipped.push(p.id);continue;}
  return {selected:p.id,reason:"qualified",skipped};
 }
 return {selected:null,reason:"no_qualified_provider",skipped};
}
