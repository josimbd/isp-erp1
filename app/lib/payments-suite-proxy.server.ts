import {digestHex,safeSecretEqual} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {approvedOrigin,proxyAllowed,suiteSettings,type SuiteEnv} from "./payments-suite-policy.server";
import {openSecret,jsonHeaders} from "./payments-suite-control.server";
type Node={node_id:string;origin:string;enabled:number;secret_cipher:string;secret_iv:string;enrollment_hash:string|null;enrollment_until:number|null;heartbeat_ms:number|null;last_error:string|null};
const reply=(s:number,m:string)=>Response.json({message:m},{status:s,headers:jsonHeaders});
const node=async(e:SuiteEnv,t:string,id:string)=>e.DB.prepare("SELECT * FROM payment_suite_proxies WHERE tenant_id=? AND node_id=?").bind(t,id).first<Node>();
export async function proxyHeartbeat(e:SuiteEnv,r:Request){
 if(r.method!=="POST")return reply(405,"POST only");
 const t=paymentPortalTenant(e),id=r.headers.get("x-proxy-node")??"",token=r.headers.get("authorization")?.replace(/^Bearer /,"")??"";
 if(!t||! /^[a-f0-9-]{36}$/.test(id)||! /^[a-f0-9]{64}$/.test(token))return reply(401,"Unauthorized");
 const row=await node(e,t,id);
 if(!row?.enabled||!safeSecretEqual(token,await openSecret(e,t,id,row.secret_cipher,row.secret_iv)))return reply(401,"Unauthorized");
 const ip=r.headers.get("CF-Connecting-IP")??"";
 await e.DB.prepare("UPDATE payment_suite_proxies SET heartbeat_ms=?,exit_ip=? WHERE tenant_id=? AND node_id=? AND enabled=1 AND (heartbeat_ms IS NULL OR heartbeat_ms<?)").bind(Date.now(),/^[a-f0-9:.]{1,45}$/i.test(ip)?ip:null,t,id,Date.now()-30000).run();
 return reply(200,"Heartbeat received");
}
export async function proxyInstaller(e:SuiteEnv,r:Request,id:string){
 if(r.method!=="GET")return reply(405,"GET only");
 const t=paymentPortalTenant(e),token=new URL(r.url).searchParams.get("token")??"";
 if(!t||! /^[a-f0-9-]{36}$/.test(id)||! /^[a-f0-9]{64}$/.test(token))return reply(404,"Not available");
 const n=await node(e,t,id),legacy=approvedOrigin(e.PAYMENT_SUITE_LEGACY_ORIGIN);
 if(!n?.enabled||!legacy||!proxyAllowed(e,n.origin)||!n.enrollment_hash||!n.enrollment_until||n.enrollment_until<Date.now()||!safeSecretEqual(await digestHex(token),n.enrollment_hash))return reply(404,"Not available");
 const consumed=await e.DB.prepare("UPDATE payment_suite_proxies SET enrollment_hash=NULL,enrollment_until=NULL WHERE tenant_id=? AND node_id=? AND enrollment_hash=? AND enrollment_until>? AND enabled=1").bind(t,id,n.enrollment_hash,Date.now()).run();
 if(consumed.meta.changes!==1)return reply(404,"Enrollment already used");
 const secret=await openSecret(e,t,id,n.secret_cipher,n.secret_iv),heartbeat=new URL("/api/payments-suite/proxy-heartbeat",r.url).href;
 // Fixed loopback HTTP listener. Administrator must expose it through their
 // own trusted HTTPS reverse proxy; no public unauthenticated forwarding.
 const conf=JSON.stringify({node:id,token:secret,upstream:legacy,heartbeat});
 const script=`#!/bin/bash
set -euo pipefail
umask 077
command -v python3 >/dev/null
command -v systemctl >/dev/null
install -d -m 0700 /etc/jupiter-payment-proxy
cat > /etc/jupiter-payment-proxy/config.json <<'JUPITER_CONFIG'
${conf}
JUPITER_CONFIG
cat > /etc/jupiter-payment-proxy/agent.py <<'JUPITER_AGENT'
import json, threading, time, hmac, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
c=json.load(open('/etc/jupiter-payment-proxy/config.json'))
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
opener=urllib.request.build_opener(NoRedirect())
def heartbeat():
 while True:
  try:
   with opener.open(urllib.request.Request(c['heartbeat'],data=b'',headers={'Authorization':'Bearer '+c['token'],'X-Proxy-Node':c['node']},method='POST'),timeout=5) as r: r.read(1024)
  except Exception: pass
  time.sleep(60)
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*args): pass
 def auth(self): return hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+c['token'])
 def send(self,code,body):
  self.send_response(code);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
 def do_GET(self):
  if not self.auth(): return self.send(401,b'{}')
  self.send(200 if self.path=='/health' else 404,b'{}')
 def do_POST(self):
  if not self.auth(): return self.send(401,b'{}')
  if self.path not in ('/api/queryBill','/api/payBill','/api/searchTransaction'): return self.send(404,b'{}')
  try:
   size=int(self.headers.get('Content-Length','0'))
   if size<1 or size>16384: return self.send(400,b'{}')
   body=self.rfile.read(size)
   req=urllib.request.Request(c['upstream']+self.path,data=body,headers={'Content-Type':self.headers.get('Content-Type','application/json')},method='POST')
   try:
    with opener.open(req,timeout=25) as r: self.send(r.status,r.read(65536))
   except urllib.error.HTTPError as er: self.send(er.code,er.read(65536))
  except Exception: self.send(502,b'{}')
threading.Thread(target=heartbeat,daemon=True).start()
ThreadingHTTPServer(('127.0.0.1',19777),Handler).serve_forever()
JUPITER_AGENT
cat > /etc/systemd/system/jupiter-payment-proxy.service <<'JUPITER_UNIT'
[Unit]
Description=Jupiter payment proxy (loopback only)
After=network-online.target
[Service]
ExecStart=/usr/bin/python3 /etc/jupiter-payment-proxy/agent.py
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
[Install]
WantedBy=multi-user.target
JUPITER_UNIT
systemctl daemon-reload
systemctl enable --now jupiter-payment-proxy.service
echo 'Proxy listening on localhost:19777. Configure your approved HTTPS reverse proxy to this loopback listener.'
`;
 return new Response(script,{headers:{...jsonHeaders,"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}});
}
export async function forwardLegacy(e:SuiteEnv,t:string,r:Pick<Request,"url"|"headers"|"arrayBuffer">){
 const s=await suiteSettings(e),legacy=approvedOrigin(e.PAYMENT_SUITE_LEGACY_ORIGIN);
 if(!s?.routing_enabled||!legacy||new URL(r.url).origin===legacy)return reply(503,"Legacy routing unavailable");
 const path=new URL(r.url).pathname;if(!["/api/queryBill","/api/payBill","/api/searchTransaction"].includes(path))return reply(404,"Unknown operation");
 let selected:Node|null=null;
 if(s.primary_proxy){const p=await node(e,t,s.primary_proxy);if(p?.enabled&&p.heartbeat_ms&&Date.now()-p.heartbeat_ms<120000&&!p.last_error&&proxyAllowed(e,p.origin))selected=p;}
 if(!selected&&s.failover_enabled&&s.secondary_proxy){const p=await node(e,t,s.secondary_proxy);if(p?.enabled&&p.heartbeat_ms&&Date.now()-p.heartbeat_ms<120000&&!p.last_error&&proxyAllowed(e,p.origin))selected=p;}
 if(!selected&&(s.primary_proxy||s.secondary_proxy))return reply(503,"No healthy approved proxy");
 const headers=new Headers({"Content-Type":r.headers.get("Content-Type")??"application/json"});
 if(selected)headers.set("Authorization","Bearer "+await openSecret(e,t,selected.node_id,selected.secret_cipher,selected.secret_iv));
 const body=await r.arrayBuffer();if(body.byteLength>16384)return reply(413,"Payload too large");
 let success=false,reason:string|null=null,started=Date.now();
 try{const out=await fetch((selected?.origin??legacy)+path,{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(30000)});success=out.ok;if(!success)reason=out.status===401||out.status===403?"401/403 Invalid Token":out.status===502?"502 Bad Gateway":"HTTP "+out.status;return new Response(out.body,{status:out.status,headers:{...jsonHeaders,"Content-Type":out.headers.get("Content-Type")??"application/json"}});}
 catch{reason="Upstream timeout or connection failure";return reply(503,"Forwarding not confirmed; do not retry payment blindly");}
 finally{if(selected)await e.DB.prepare("UPDATE payment_suite_proxies SET total_hits=total_hits+1,success_hits=success_hits+?,failed_hits=failed_hits+?,latency_ms=?,last_error=? WHERE tenant_id=? AND node_id=?").bind(success?1:0,success?0:1,Date.now()-started,reason,t,selected.node_id).run();}
}
