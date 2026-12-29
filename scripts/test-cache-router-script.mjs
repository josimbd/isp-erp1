// Offline checks only. No RouterOS connection, remote commands or application.
import assert from "node:assert/strict";
import {cacheNodeIpv4,renderRouterScript,RouterScriptInputError,planCacheBoost} from "../app/lib/cache-server/router-script.ts";
const input={
 ispId:"synthetic-tenant",nodeId:"synthetic-node",routerId:9,nodeAddress:"192.168.20.10",
 version:"v7",ingressInterfaceList:"SUBSCRIBERS-01",clientCidrs:["100.64.0.0/16","192.168.20.0/24"],
 bypassAddresses:["192.168.20.50","10.40.0.0/24"],
};
const v7=await renderRouterScript(input);
assert.equal(v7.version,"v7");
assert.equal(v7.monitorKind,"tcp-handshake-only-v7.4+");
assert.match(v7.scopeTag,/^JBDC_[0-9a-f]{32}$/);
assert.match(v7.bypassList,/^jbc-bypass-[0-9a-f]{32}$/);
assert.ok(!v7.setup.includes(input.ispId)&&!v7.setup.includes(input.nodeId));
const adds=v7.setup.split("\n").filter(line=>line.startsWith("/ip firewall nat add"));
assert.equal(adds.length,4);
for(let i=0;i<adds.length;i++){
 const add=adds[i];
 assert.match(add,/chain=dstnat action=dst-nat disabled=yes protocol=(udp|tcp)/);
 assert.match(add,/in-interface-list="SUBSCRIBERS-01" src-address=(100\.64\.0\.0\/16|192\.168\.20\.0\/24) src-address-type=!local dst-address-type=!local/);
 assert.ok(add.includes("src-address-list=!"+v7.bypassList+" dst-address-list=!"+v7.bypassList));
 assert.ok(add.includes("dst-port=53 to-addresses=192.168.20.10 to-ports=53"));
}
assert.equal(new Set(adds.map(add=>add.match(/comment="([^"]+)"/)[1])).size,4);
assert.match(v7.setup,/address=192\.168\.20\.10\/32/);
assert.match(v7.setup,/address=192\.168\.20\.50\/32/);
assert.match(v7.setup,/address=10\.40\.0\.0\/24/);
assert.match(v7.setup,/interface list member find where list="SUBSCRIBERS-01"/);
assert.match(v7.setup,/Cache node address belongs to this router/);
assert.match(v7.healthMonitor,/type=tcp-conn port=53 ignore-initial-down=no/);
assert.match(v7.healthMonitor,/disabled=yes comment="JBDC_[0-9a-f]{32}_PROBE"/);
assert.match(v7.healthMonitor,/up-script=""$/m);
const v6=await renderRouterScript({...input,version:"v6",dnsPort:5353});
assert.equal(v6.monitorKind,"icmp-reachability-only");
assert.ok(v6.setup.includes("dst-port=53 to-addresses=192.168.20.10 to-ports=5353"));
assert.ok(v6.healthMonitor.includes("disabled=yes"));
assert.ok(!v6.healthMonitor.includes("type=tcp-conn"));
assert.ok(!v6.healthMonitor.includes("ignore-initial-down"));
assert.ok(v6.warnings.some(w=>w.includes("ICMP reachability only")));
for(const output of [v6,v7]){
 for(const script of [output.setup,output.healthMonitor,output.failSafe,output.rollback]){
  // Explicitly no rule activation, global router or DNS settings, and no queue operation.
  assert.doesNotMatch(script,/\/ip firewall nat enable|disabled=no|\/ip dns set|\/queue |\/ip firewall connection remove|dont-require-permissions|\/system scheduler|tls-host/i);
 }
 const mutations=[...output.rollback.matchAll(/\[(\/[^\[\]]+) find where ([^\]]+)\]/g)];
 assert.ok(mutations.length>=5);
 for(const match of mutations)assert.ok(match[2].includes(output.scopeTag));
 assert.match(output.rollback,/list="jbc-bypass-[0-9a-f]{32}" and comment~"\^JBDC_/);
 assert.match(output.failSafe,/\/ip firewall nat disable \$entry/);
 assert.doesNotMatch(output.failSafe,/\/tool netwatch|remove|add/);
 assert.ok(output.warnings.some(w=>w.includes("No zero-downtime guarantee")));
 assert.ok(output.warnings.some(w=>w.includes("not web content caching")));
}
assert.deepEqual(await renderRouterScript(input),v7);
assert.deepEqual(await renderRouterScript({...input,clientCidrs:[...input.clientCidrs].reverse(),bypassAddresses:[...input.bypassAddresses].reverse()}),v7);
assert.notEqual((await renderRouterScript({...input,ispId:"another-tenant"})).scopeTag,v7.scopeTag);
assert.notEqual((await renderRouterScript({...input,nodeId:"another-node"})).scopeTag,v7.scopeTag);
assert.notEqual((await renderRouterScript({...input,routerId:10})).scopeTag,v7.scopeTag);
const safe=await renderRouterScript({...input,ispId:'tenant"\\newline\n$script',nodeId:'node";/ip firewall nat enable [find]'});
assert.ok(!safe.setup.includes("tenant")&&!safe.setup.includes("firewall nat enable"));
for(const forbidden of [
 {nodeAddress:"192.168.20.10; /ip firewall nat enable [find]"},
 {nodeAddress:"192.168.20.10\n"},{nodeAddress:"192.168.020.10"},{nodeAddress:"256.0.0.1"},{nodeAddress:"127.0.0.1"},
 {nodeAddress:"169.254.2.1"},{nodeAddress:"0.0.0.0"},{nodeAddress:"239.1.2.3"},
 {nodeAddress:"fe80::1"},{version:"v8"},{version:'v7"; /ip firewall nat enable [find]'},
 {ingressInterfaceList:"ALL"},{ingressInterfaceList:"WAN"},{ingressInterfaceList:"dynamic"},
 {ingressInterfaceList:'LAN"; /ip firewall nat enable [find]'},
 {ingressInterfaceList:"LAN\n"},{ingressInterfaceList:"LAN\n:put hi"},{ingressInterfaceList:"$variable"},
 {clientCidrs:[]},{clientCidrs:["0.0.0.0/0"]},{clientCidrs:["10.5.5.5/24"]},
 {clientCidrs:["10.0.0.0/8","10.4.0.0/24"]},
 {clientCidrs:["192.168.1.0/24; /ip firewall nat enable [find]"]},
 {clientCidrs:["10.0.0.0/8\n"]},{clientCidrs:["127.0.0.0/8"]},{clientCidrs:["169.254.0.0/16"]},
 {bypassAddresses:["0.0.0.0/0"]},{bypassAddresses:['1.2.3.4"; :put injected']},
 {bypassAddresses:{}},{dnsPort:0},{dnsPort:65536},{dnsPort:53.5},{dnsPort:"53; :put injected"},
 {routerId:0},{ispId:""},{nodeId:""},
]){
 await assert.rejects(renderRouterScript({...input,...forbidden}),RouterScriptInputError,JSON.stringify(forbidden));
}
const boost={
 test_client_cidr:"100.64.1.0/28",base_plan_mbps:25,requested_extra_mbps:50,
 link_capacity_mbps:200,olt_capacity_mbps:100,parent_queue_capacity_mbps:80,reserved_other_mbps:20
};
assert.equal(v7.boostPlan.status,"HOLD");
assert.equal(v7.boostPlan.decision,"INPUT_REQUIRED");
const clamped=await renderRouterScript({...input,boostPlan:boost});
assert.equal(clamped.boostPlan.status,"HOLD");
assert.equal(clamped.boostPlan.decision,"CLAMPED_ESTIMATE");
assert.equal(clamped.boostPlan.bottleneckMbps,80);
assert.equal(clamped.boostPlan.estimatedUsableMbps,60);
assert.equal(clamped.boostPlan.estimatedMaxExtraMbps,35);
assert.equal(clamped.boostPlan.estimatedTotalMbps,60);
assert.equal(clamped.setup,v7.setup,"Planning data must not alter the generated RouterOS setup");
assert.equal(clamped.rollback,v7.rollback);
assert.equal(planCacheBoost({...boost,requested_extra_mbps:15},input.clientCidrs,[]).decision,"WITHIN_ESTIMATE");
const baseOver=planCacheBoost({...boost,base_plan_mbps:75},input.clientCidrs,[]);
assert.equal(baseOver.decision,"BASE_EXCEEDS_ESTIMATE");assert.equal(baseOver.estimatedMaxExtraMbps,0);assert.equal(baseOver.status,"HOLD");
assert.deepEqual(planCacheBoost({...boost,parent_queue_capacity_mbps:null},input.clientCidrs,[]).requiredFields,["parent_queue_capacity_mbps"]);
for(const bad of [
 {...boost,test_client_cidr:"100.64.0.0/16"},
 {...boost,test_client_cidr:"192.168.31.0/28"},
 {...boost,test_client_cidr:"192.168.20.8/29"}, // overlaps approved node 192.168.20.10
 {...boost,base_plan_mbps:-1},{...boost,requested_extra_mbps:0},{...boost,olt_capacity_mbps:Infinity},
 {...boost,parent_queue_capacity_mbps:"80"},{...boost,reserved_other_mbps:-20},{...boost,extra_command:"/queue add"},
])await assert.rejects(renderRouterScript({...input,boostPlan:bad}),RouterScriptInputError);
assert.equal(cacheNodeIpv4("192.168.10.50"),"192.168.10.50");
assert.equal(cacheNodeIpv4("100.64.4.128"),"100.64.4.128");
console.log("PASS RouterOS v6/v7.4+ disabled DNS-only script preview; scoped idempotence, rollback isolation, injection denial, local/cache bypass, TCP/UDP probe fail-safe and HOLD-only capacity planning guards (offline, no router contacted).");
