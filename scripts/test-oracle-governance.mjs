import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {build} from "esbuild";

const {outputFiles}=await build({entryPoints:["app/lib/oracle-governance.server.ts"],bundle:true,
 format:"esm",platform:"node",write:false});
const {loadOracleGovernance}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].text).toString("base64"));
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const pub=publicKey.export({type:"spki",format:"der"}).subarray(-32).toString("hex");
const now=Date.parse("2026-12-18T12:00:00.000Z");
const sample={tenant:"owner_standalone",tenancy:"fixture-admin-only",source:"oci-read-only-export",period:"2026-12",
 observed_at:"2026-12-18T11:00:00.000Z",metrics:{ocpu_hours_milli:{usage:0,allowance:9000},egress_bytes:{usage:-1,allowance:3072},
  block_volume_bytes:{usage:"42",allowance:NaN}},billing:{source:"oci-usage-api",period:"2026-12",currency:"USD",amount_usd_micros:0}};
const envelope=(receipt=sample)=>{const raw=JSON.stringify(receipt);return {OCI_GOVERNANCE_PAYLOAD:raw,
 OCI_GOVERNANCE_SIGNATURE:sign(null,Buffer.from("jupiter-oci-governance-v1\n"+raw),privateKey).toString("hex")};};
let owner=true,reads=0;
const environment={PAYMENT_POLICY_MODE:"owner_standalone",OCI_GOVERNANCE_TENANCY_ALIAS:sample.tenancy,
 OCI_GOVERNANCE_PUBLIC_KEY:pub,...envelope(),DB:{prepare(query){assert.match(query,/SELECT 1 FROM staff/);
  return{bind(){return {async first(){reads++;return owner?{ok:1}:null;}};}};}}};
const actor={role:"super_admin",staffId:1};
const result=await loadOracleGovernance(environment,actor,now);
assert.equal(result.visible,true);
assert.equal(result.snapshot.observedAt,sample.observed_at);
assert.deepEqual(result.snapshot.values.ocpu_hours_milli,{usage:0,allowance:9000});
assert.deepEqual(result.snapshot.values.egress_bytes,{usage:null,allowance:3072});
assert.deepEqual(result.snapshot.values.block_volume_bytes,{usage:null,allowance:null});
assert.equal(result.snapshot.billing.costUsdMicros,0);
assert.ok(!JSON.stringify(result).includes(sample.tenancy));
for(const change of [
 {OCI_GOVERNANCE_PUBLIC_KEY:"a".repeat(64)},{OCI_GOVERNANCE_TENANCY_ALIAS:"wrong"},
 {OCI_GOVERNANCE_PAYLOAD:environment.OCI_GOVERNANCE_PAYLOAD+" "},
 envelope({...sample,tenant:"wrong"}),envelope({...sample,observed_at:"2026-12-17T11:59:59.999Z"}),
 envelope({...sample,observed_at:"2026-12-18T12:00:00.001Z"}),envelope({...sample,period:"2026-11"}),
 {OCI_GOVERNANCE_PAYLOAD:undefined},
])assert.deepEqual(await loadOracleGovernance({...environment,...change},actor,now),{visible:true,snapshot:null});
const incomplete=await loadOracleGovernance({...environment,...envelope({...sample,billing:{...sample.billing,currency:"EUR"}})},actor,now);
assert.equal(incomplete.snapshot.billing,null);
assert.equal(incomplete.snapshot.values.ocpu_hours_milli.usage,0);
const previouslyRead=reads;
const forbidden={...environment,get OCI_GOVERNANCE_PAYLOAD(){throw Error("Do not read snapshot before owner check");}};
assert.deepEqual(await loadOracleGovernance(forbidden,{...actor,role:"admin"},now),{visible:false,snapshot:null});
assert.equal(reads,previouslyRead);
owner=false;
assert.deepEqual(await loadOracleGovernance(forbidden,actor,now),{visible:false,snapshot:null});
console.log("PASS OCI governance read-only snapshot: owner/scope, Ed25519 pin, freshness, exact reported zero, safe Unknown and no provider calls.");
