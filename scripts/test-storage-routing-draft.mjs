import assert from "node:assert/strict";
import {defaultStorageRoutingDraft,parseStorageRoutingRules,destinationAllowed} from "../app/lib/storage-routing-draft.server.ts";
const catalog=[{id:"cf:d1",label:"D1",kind:"cloudflare",online:null},{id:"cf:r2",label:"R2",kind:"cloudflare",online:null},{id:"collector:node-1",label:"Node",kind:"collector",online:true},{id:"log:node-2",label:"Log",kind:"log",online:false}];
const fresh=()=>defaultStorageRoutingDraft().rules;
let r=fresh();assert.deepEqual(parseStorageRoutingRules(r,catalog),r);
r.ping={enabled:true,mode:"failover",destinations:["collector:node-1","cf:d1"]};
r.graph={enabled:true,mode:"mirror",destinations:["cf:r2","collector:node-1"]};
r.btrc={enabled:true,mode:"mirror",destinations:["log:node-2"]};
assert.deepEqual(parseStorageRoutingRules(r,catalog),r);
assert.equal(destinationAllowed("ping",catalog[3]),false);
for(const bad of [
 {...fresh(),ping:{enabled:true,mode:"failover",destinations:[]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["cf:d1","cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["collector:other-tenant"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["log:node-2"]}},
 {...fresh(),ping:{enabled:true,mode:"mirror",destinations:["https://example.test"]}},
 {...fresh(),ping:{enabled:1,mode:"mirror",destinations:["cf:d1"]}},
 {...fresh(),ping:{enabled:true,mode:"unknown",destinations:["cf:d1"]}},
 {...fresh(),billing:{enabled:false,mode:"mirror",destinations:[]}},
])assert.throws(()=>parseStorageRoutingRules(bad,catalog));
console.log("Storage routing draft validation PASS");
