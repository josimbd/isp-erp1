import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source=readFileSync("app/routes/customers.new.tsx","utf8");
const backend=readFileSync("app/lib/db.ts","utf8");
const workflow=readFileSync(".github/workflows/fast-erp-checks.yml","utf8");

assert.match(source, /name="protocol_type" value=\{protocol\}/, "New Client exposes protocol selection without silently switching existing customers to PPPoE");
// Exercise the actual initializer. A tenant with only one available protocol
// can preselect it, but an empty list or a choice must not imply PPPoE.
const initializer=source.match(/\[protocol,setProtocol\]\s*=\s*useState\(([^\n]+)\);/);
assert.ok(initializer,"New Client protocol must have an explicit initial value");
for(const [options,expected] of [[[],""],[["ipoe"],"ipoe"],[["pppoe"],"pppoe"],[["pppoe","ipoe"],""],[["dhcp","static-ip","hotspot"],""]]){
  const actual=runInNewContext(initializer[1],{
    choices(key){assert.equal(key,"protocol-type");return options.map(value=>({value}));}
  },{timeout:1000});
  assert.equal(actual,expected,"Preselect only the sole configured protocol for "+JSON.stringify(options));
}
for(const value of ["pppoe","ipoe","static-ip","hotspot","dhcp"]){
  const seed=readFileSync('migrations/2026-12-06-unified-configuration.sql','utf8');
  assert.ok(seed.includes("'"+value+"'") && source.includes('choices("protocol-type").map('), "Missing configurable default protocol "+value);
}
assert.ok(!source.includes('<Field label="Server Name (optional)"'), "Server Name is no longer a visible field");
assert.ok(!source.includes('<Field label={t("Client Profile")}'), "Client Profile is no longer a visible selector");
assert.ok(source.includes('name="client_profile" value="Home"'), "Legacy client profile remains submitted with a safe default");
assert.ok(!source.includes('name="server_name"'), "New customer no longer submits an unused server display label");
const picker=readFileSync("app/components/PackagePicker.tsx","utf8");
assert.match(source, /<PackagePicker [^\n]*value=\{selectedPackageId\}[^\n]*onPick=\{setSelectedPackageId\}[^\n]*selectRef=\{packageControl\}/, "Package selection stays in the form state and keeps server validity messages");
assert.match(picker, /<select required=\{required\} name="package_id" value=\{value\}/, "Package selection remains submitted");
assert.ok(picker.includes('String(item.id) === value || packageMatches(item, query)'), "Search never hides the selected package");
assert.ok(!/packages as \{id:number;name:string\}\[\]\)\.map\(p=>\(\{value:String\(p\.id\)/.test(source), "The full package chip wall is replaced by search and most-used chips");
assert.ok(source.includes('price={selectedPackage?.price??null}'),"Use the selected package rate");
assert.ok(source.includes('name={amount===null?undefined:"monthly_bill_override"}'),"Only explicit manual edits submit an override");
assert.ok(/monthly_bill_override:<MonthlyBillField[^\n]+key=\{selectedPackageId\}/.test(source),"A package change resets a manual bill");
assert.ok(backend.includes("await customerPackageQuote(db,packageId"), "Authoritative package pricing preserved");
assert.ok(backend.includes('const protocolType = (value("protocol_type", 40) || "").toLowerCase()'), "Existing PPPoE protocol validation remains");
assert.ok(source.includes("<CustomerKycOcr"), "Existing Smart KYC/OCR preserved");
assert.ok(source.includes("<CustomerMapPicker"), "Existing map preserved");
assert.ok(source.includes("<CustomerOnboardingExtras"), "Existing onboarding preserved");
assert.equal(source.split('<Form method="post" encType="multipart/form-data"').length-1,1,"Keep one multipart creation form");
assert.ok(workflow.includes("node scripts/test-new-client-reference-fields.mjs"),"Reference field test must run in Fast ERP CI");
console.log("PASS: New Client reference protocol and package price preview; backend billing and KYC preserved");
