import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {scanText,blockedPath} from "./source-privacy-scan.mjs";
const review={sql:[createHash("sha256").update("schema.sql").digest("hex")]};
for(const f of [".env.local",".ai-private/active-rules.json","x.pem","x.key","snapshot.sqlite","root/x.db","dumps/local.sql"])assert.ok(blockedPath(f,Buffer.from(""),review));
assert.equal(blockedPath("schema.sql",Buffer.from(""),review),null);
assert.equal(blockedPath("migrations/unreviewed.sql",Buffer.from(""),review),"unreviewed-sql");
assert.equal(blockedPath("AI_RULES.md",Buffer.from("different rules"),review),"private-constitution-source");
const currentBaseline=readFileSync("AI_RULES.md");
assert.equal(blockedPath("AI_RULES.md",currentBaseline,review),null);
assert.equal(blockedPath("AI_RULES.md",Buffer.concat([currentBaseline,Buffer.from("\nUnreviewed rule\n")]),review),"private-constitution-source");
const samples=[
 ["provider-token","gh"+"p_"+"F".repeat(40)],
 ["bd-mobile","01"+"7"+"1".repeat(8)],
 ["private-key-block","-----BEGIN "+"PRIVATE KEY-----\n"+"A".repeat(64)+"\n-----END PRIVATE KEY-----"],
 ["url-credential","https://"+"sample:"+"X".repeat(12)+"@example.invalid"],
 ["credential-assignment","api_"+"key: "+'"'+"F".repeat(24)+'"'],
 ["email-shaped","sample"+"@provider."+"com"],
 ["contextual-nid","national_"+"id: "+String(1000000000)],
 ["short-literal-secret","pass"+"word: "+'"'+"F".repeat(9)+'"'],
 ["escaped-private-key","-----BEGIN "+"PRIVATE KEY-----\\n"+"A".repeat(64)+"\\n-----END PRIVATE KEY-----"]
];
for(const [category,sample] of samples){const issue=scanText("fixture.ts",sample).find(i=>i.category===category);assert.ok(issue);assert.equal(issue.line,1);assert.equal(issue.fingerprint.length,64);assert.notEqual(scanText("other.ts",sample)[0].fingerprint,issue.fingerprint);assert.notEqual(scanText("fixture.ts","context "+sample).find(i=>i.category===category)?.fingerprint,issue.fingerprint);}
assert.deepEqual(scanText("fixture.ts","No private data here"),[]);
assert.deepEqual(scanText("fixture.ts","synthetic@example.invalid"),[]);
assert.deepEqual(scanText("app/locales/en.ts",'  "Pass'+'word": "Pass'+'word",'),[]);
assert.deepEqual(scanText("app/locales/en.ts",'  "pass'+'word": "pass'+'word",'),[]);
assert.ok(scanText("app/locales/en.ts",'  "password": "'+"F".repeat(10)+'",').some(i=>i.category==="short-literal-secret"));
assert.ok(scanText("runtime.ts",'  "pass'+'word": "pass'+'word",').some(i=>i.category==="short-literal-secret"));
console.log("PASS source privacy: redacted categories, exact content/path fingerprints, forbidden private paths, reviewed SQL");
