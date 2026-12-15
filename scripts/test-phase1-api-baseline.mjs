import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

// The owner accepted this already-live source before Phase 1 API work began.
// This complements the canonical 67-boundary guard; it never resets its hashes.
// The owner separately approved only this publisher candidate on 2026-12-15.
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifest=JSON.parse(readFileSync(resolve(root,"docs/mikrotik-pppoe-installer-freeze.json"),"utf8"));
const hash=value=>createHash("sha256").update(value).digest("hex");
const approvalId="owner-20261215-storage-vault-publisher";
const approvedChange={
  path:"scripts/oracle-auto-deploy.sh",
  baseline_sha256:"1889aa66138e947c6e35b5e97f7cb797a15a7e4ad6512647f89b92dde2e5c754",
  candidate_sha256:"7fb73afb35cf99b58eb351edb70b9536517c6a70d95de507b651f56c7325f04e",
  candidate_source_commit:"deaae113b1189a7b21a40a83ba3f38b77ac067ff",
};
const approvedFiles=[approvedChange.path,"docs/mikrotik-pppoe-installer-freeze.json","scripts/test-phase1-api-baseline.mjs"];
const approvedBoundary="phase1-additional-oracle-publisher";
const approvalKeys=["id","status","owner_reply","owner_warning","owner_approval","reason","previous_baseline","affected_boundaries","affected_files","approved_change","acceptance_evidence"].sort();

function verify(value,read){
  const accepted=value.owner_confirmed_baseline;
  assert.equal(accepted?.confirmed_live_commit,"2044cc42f499555cc7bee646e24a92b6d878ce38");
  assert.equal(hash(JSON.stringify(accepted)),"49540ca35cd9bbe887df28c83b992395621326df577ad6f9dc575126b49b4209","The owner-confirmed acceptance record changed; Phase 1 does not authorize unlocking it.");
  assert.equal(value.state,"frozen");
  assert.equal(accepted.protected_boundary_count,67);
  assert.deepEqual(value.protected.map(entry=>entry.id),accepted.protected_boundary_ids);
  assert.equal(accepted.additional_frozen_files.length,14);
  assert.ok(Array.isArray(value.owner_unfreeze_records),"Missing scoped publisher approval records");
  const records=value.owner_unfreeze_records.filter(record=>record&&(
    record.id===approvalId||record.approved_change?.path===approvedChange.path||
    record.affected_files?.includes(approvedChange.path)||record.affected_boundaries?.includes(approvedBoundary)
  ));
  assert.equal(records.length,1,"Exactly one scoped publisher approval is required");
  const record=records[0];
  assert.deepEqual(Object.keys(record).sort(),approvalKeys,"Unexpected scoped publisher approval fields");
  assert.equal(record.id,approvalId);
  assert.equal(record.status,"approved-pending-live-confirmation");
  assert.equal(record.owner_reply,"thik  kore deploye kor");
  assert.deepEqual(record.affected_files,approvedFiles);
  assert.deepEqual(record.affected_boundaries,[approvedBoundary]);
  // Never trust an arbitrary path or replacement hash supplied by a manifest.
  assert.deepEqual(record.approved_change,approvedChange,"Publisher exception exceeds the exact owner-approved candidate");
  for(const field of ["owner_warning","owner_approval","reason","previous_baseline","acceptance_evidence"])
    assert.ok(typeof record[field]==="string"&&record[field].trim().length>0,`Missing publisher approval audit field: ${field}`);
  for(const entry of accepted.additional_frozen_files){
    const publisher=entry.path===approvedChange.path;
    if(publisher)assert.equal(entry.sha256,approvedChange.baseline_sha256,"Historical publisher baseline changed");
    const expected=publisher?approvedChange.candidate_sha256:entry.sha256;
    assert.equal(hash(read(entry.path).replace(/\r\n/g,"\n")),expected,`Owner-locked Phase 1 baseline changed: ${entry.path}`);
  }
}

const read=path=>readFileSync(resolve(root,path),"utf8");
verify(manifest,read);

// Exercise authorization rejection in memory; never write fixture changes to source.
let rejected=0;
const reject=(change,reader=read)=>{
  const fixture=structuredClone(manifest);
  change(fixture);
  assert.throws(()=>verify(fixture,reader),assert.AssertionError);
  rejected++;
};
const approval=value=>value.owner_unfreeze_records.find(record=>record.id===approvalId);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==approvalId);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(approval(value)));});
reject(value=>{value.owner_unfreeze_records.push({...structuredClone(approval(value)),id:"unapproved-second-publisher"});});
reject(value=>{approval(value).id="unapproved-publisher";});
reject(value=>{approval(value).status="accepted-live";});
reject(value=>{approval(value).owner_reply="";});
reject(value=>{approval(value).affected_files.push("app/lib/payment-settlement.server.ts");});
reject(value=>{approval(value).affected_boundaries.push("another-boundary");});
reject(value=>{approval(value).approved_change.path="scripts/another-publisher.sh";});
reject(value=>{approval(value).approved_change.baseline_sha256="0".repeat(64);});
reject(value=>{approval(value).approved_change.candidate_sha256="0".repeat(64);});
reject(value=>{approval(value).approved_change.candidate_source_commit="0".repeat(40);});
reject(value=>{approval(value).allow_other_files=true;});
for(const field of ["owner_warning","owner_approval","reason","previous_baseline","acceptance_evidence"])
  reject(value=>{approval(value)[field]="";});
reject(value=>{value.owner_confirmed_baseline.additional_frozen_files.at(-1).sha256=approvedChange.candidate_sha256;});
reject(value=>{value.protected.pop();});
for(const entry of manifest.owner_confirmed_baseline.additional_frozen_files)
  reject(()=>{},path=>read(path)+(path===entry.path?"\n# unapproved drift\n":""));
reject(value=>{approval(value).approved_change.candidate_sha256=hash(read(approvedChange.path)+"\n# unapproved drift\n");},
  path=>read(path)+(path===approvedChange.path?"\n# unapproved drift\n":""));
verify(manifest,path=>read(path).replace(/\r\n/g,"\n").replace(/\n/g,"\r\n"));
console.log(`PASS Phase 1 owner-confirmed 2044cc4 baseline: 67 canonical boundaries retained, 13 additional files unchanged, one exact publisher candidate expressly approved; ${rejected} rejection fixtures and CRLF checkout passed. New post-live lifetime acceptance remains pending.`);
