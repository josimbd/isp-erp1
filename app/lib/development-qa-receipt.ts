/** Public projection of a signed Oracle development receipt; no gate authority. */
const checksById={"billing-date-modes":"Billing date modes","pop-security":"POP security"} as const;
type CheckId=keyof typeof checksById;
const modules={"billing-date-modes":"billing-date-modes","pop-security-smoke":"pop-security"} as const;
type DevelopmentQaModule=keyof typeof modules;
type DevelopmentQaPlan={mode:"smart"|"quick"|"module";baseSha:string;module:DevelopmentQaModule|null};
export const developmentQaModeLabels={smart:"Smart QA",quick:"Quick QA",module:"Module QA"} as const;
export const developmentQaModuleLabels={"billing-date-modes":"Billing date modes","pop-security-smoke":"POP security"} as const;
type CheckStatus="Pending"|"PASS"|"FAIL"|"Not Applicable"|"Reused Evidence";
const statuses=new Set<unknown>(["Pending","PASS","FAIL","Not Applicable","Reused Evidence"]);
export type DevelopmentQaReceipt={
  candidate:string; attempt:number; observedAt:string; lane:"development-only"; plan?:DevelopmentQaPlan;
  checks:{ id:CheckId; label:string; status:CheckStatus; evidenceAttempt?:number }[];
};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
const whole=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>0;
const digest=/^[0-9a-f]{40}$/;
function decode(value:unknown,size:number){
  if(typeof value!=="string"||value.length!==2*size||!/^[0-9a-f]+$/.test(value))throw Error("Invalid development receipt encoding");
  return Uint8Array.from(value.match(/../g)!,byte=>parseInt(byte,16));
}
export async function verifyDevelopmentQaReceipt(raw:string,pinnedKey:string,tenant:string,installation:string,now=Date.now()):Promise<DevelopmentQaReceipt|null>{
  if(!raw||raw.length>16384)return null;
  try{
    const envelope:unknown=JSON.parse(raw);
    if(!object(envelope)||Object.keys(envelope).length!==2||typeof envelope.payload!=="string"||envelope.payload.length>4096)return null;
    const key=await crypto.subtle.importKey("raw",decode(pinnedKey,32),"Ed25519",false,["verify"]);
    if(!await crypto.subtle.verify("Ed25519",key,decode(envelope.signature,64),new TextEncoder().encode("jupiter-dev-qa-receipt-v1\n"+envelope.payload)))return null;
    const v:unknown=JSON.parse(envelope.payload);
    if(!object(v)||v.tenant!==tenant||v.installation!==installation||v.lane!=="development-only"||
      typeof v.candidate!=="string"||!digest.test(v.candidate)||!whole(v.attempt)||v.attempt>128||
      typeof v.observed_at_ms!=="number"||!Number.isSafeInteger(v.observed_at_ms)||
      v.observed_at_ms<=0||v.observed_at_ms>now||now-v.observed_at_ms>7*86400000||
      !Array.isArray(v.checks)||v.checks.length!==Object.keys(checksById).length)return null;
    const used=new Set<CheckId>();
    const checks:DevelopmentQaReceipt["checks"]=[];
    for(const c of v.checks){
      if(!object(c)||typeof c.id!=="string"||!Object.hasOwn(checksById,c.id)||!statuses.has(c.status))return null;
      const id=c.id as CheckId,status=c.status as CheckStatus;
      if(used.has(id))return null;
      used.add(id);
      if(status==="Reused Evidence"){
        if(!whole(c.evidence_attempt)||c.evidence_attempt>=v.attempt)return null;
        checks.push({id,label:checksById[id],status,evidenceAttempt:c.evidence_attempt});
      }else{
        if("evidence_attempt" in c)return null;
        checks.push({id,label:checksById[id],status});
      }
    }
    let plan:DevelopmentQaPlan|undefined;
    if("development_plan" in v){
      const p=v.development_plan;
      if(!object(p)||Object.keys(p).length!==3||!(p.mode==="smart"||p.mode==="quick"||p.mode==="module")||
        typeof p.base_sha!=="string"||!digest.test(p.base_sha)||p.base_sha===v.candidate)return null;
      const selected=checks.filter(c=>c.status!=="Not Applicable");
      if(selected.length===0)return null;
      if(p.mode==="module"){
        if(typeof p.module!=="string"||!Object.hasOwn(modules,p.module)||selected.length!==1||
          selected[0].id!==modules[p.module as DevelopmentQaModule])return null;
        plan={mode:p.mode,baseSha:p.base_sha,module:p.module as DevelopmentQaModule};
      }else{
        if(p.module!==null)return null;
        plan={mode:p.mode,baseSha:p.base_sha,module:null};
      }
    }
    return {candidate:v.candidate,attempt:v.attempt,observedAt:new Date(v.observed_at_ms).toISOString(),lane:"development-only",checks,
      ...(plan?{plan}:{})};
  }catch{return null;}
}
