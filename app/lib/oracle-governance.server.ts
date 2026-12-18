import type {AuthEnv,StaffSession} from "./auth.server";
import {installationTenant} from "./installation-identity.server";
import {platformSettingsOwner} from "./master-settings-access.server";
import {oracleUsageFields} from "./resource-quota-display";

export type OracleGovernanceEnv=AuthEnv&{
  OCI_GOVERNANCE_TENANCY_ALIAS?:string;
  OCI_GOVERNANCE_PUBLIC_KEY?:string;
  OCI_GOVERNANCE_PAYLOAD?:string;
  OCI_GOVERNANCE_SIGNATURE?:string;
};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const nonnegative=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
function decode(value:string,length:number){
  if(value.length!==length*2||!/^[0-9a-f]+$/i.test(value))throw Error("Invalid snapshot encoding");
  return Uint8Array.from(value.match(/../g)!,b=>parseInt(b,16));
}
const format=(v:unknown)=>{
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return null;
  const n=Date.parse(v);
  return Number.isFinite(n)&&new Date(n).toISOString()===v?n:null;
};

// A staged read-only snapshot, not a live Oracle API or a quota/eligibility
// estimate. Verify the exact signed payload before parsing. No remotely
// supplied key, request-supplied scope, telemetry write or job is involved.
async function readOracleGovernance(env:OracleGovernanceEnv,now:number){
  const tenancy=env.OCI_GOVERNANCE_TENANCY_ALIAS,pin=env.OCI_GOVERNANCE_PUBLIC_KEY,
    raw=env.OCI_GOVERNANCE_PAYLOAD,signature=env.OCI_GOVERNANCE_SIGNATURE;
  if(!tenancy||!/^[A-Za-z0-9_-]{1,64}$/.test(tenancy)||!pin||!raw||raw.length>4096||!signature)return null;
  try{
    const key=await crypto.subtle.importKey("raw",decode(pin,32),"Ed25519",false,["verify"]);
    if(!await crypto.subtle.verify("Ed25519",key,decode(signature,64),
      new TextEncoder().encode("jupiter-oci-governance-v1\n"+raw)))return null;
    const v:unknown=JSON.parse(raw);
    if(!object(v)||v.tenant!==await installationTenant(env)||v.tenancy!==tenancy||v.source!=="oci-read-only-export")return null;
    const observed=format(v.observed_at);
    if(observed===null||observed>now||now-observed>86_400_000)return null;
    const period=(v.observed_at as string).slice(0,7);
    if(v.period!==period)return null;
    const values=Object.fromEntries(oracleUsageFields.map(([name])=>{
      const metric=object(v.metrics)&&object(v.metrics[name])?v.metrics[name]:null;
      return [name,{usage:nonnegative(metric?.usage)?metric.usage:null,
        allowance:nonnegative(metric?.allowance)?metric.allowance:null}];
    }));
    const b=v.billing;
    const billing=object(b)&&b.source==="oci-usage-api"&&b.currency==="USD"&&b.period===period&&nonnegative(b.amount_usd_micros)
      ?{costUsdMicros:b.amount_usd_micros}:null;
    return {observedAt:v.observed_at as string,period,values,billing};
  }catch{return null;}
}

export async function loadOracleGovernance(env:OracleGovernanceEnv,actor:StaffSession,now=Date.now()){
  const visible=await platformSettingsOwner(env,actor).catch(()=>false);
  return {visible,snapshot:visible?await readOracleGovernance(env,now):null};
}
