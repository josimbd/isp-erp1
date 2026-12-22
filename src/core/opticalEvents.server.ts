import {recordPoll} from "./circuitBreaker"
import {summaryEvents} from "./cacheLayer"

// Called only after an authenticated, fresh write or a unique collector ACK.
export async function reportOptics(db:D1Database,tenant:string,device:string,online:boolean){
  const bus=summaryEvents(db,tenant)
  bus.on("OLT_TELEMETRY_UPDATED","OLT_SNMP",()=>recordPoll(db,tenant,"olt",device,online))
  await bus.publish(tenant,"OLT_TELEMETRY_UPDATED",{samples:null})
}
