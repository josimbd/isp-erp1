import {digestHex,safeSecretEqual} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {selectedLegacy,proxyAllowed,suiteSettings,type SuiteEnv} from "./payments-suite-policy.server";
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
 const n=await node(e,t,id),legacy=await selectedLegacy(e,t);
 if(!n?.enabled||!legacy||!proxyAllowed(e,n.origin)||!n.enrollment_hash||!n.enrollment_until||n.enrollment_until<Date.now()||!safeSecretEqual(await digestHex(token),n.enrollment_hash))return reply(404,"Not available");
 const consumed=await e.DB.prepare("UPDATE payment_suite_proxies SET enrollment_hash=NULL,enrollment_until=NULL WHERE tenant_id=? AND node_id=? AND enrollment_hash=? AND enrollment_until>? AND enabled=1").bind(t,id,n.enrollment_hash,Date.now()).run();
 if(consumed.meta.changes!==1)return reply(404,"Enrollment already used");
 const secret=await openSecret(e,t,id,n.secret_cipher,n.secret_iv),heartbeat=new URL("/api/payments-suite/proxy-heartbeat",r.url).href;
 // Dedicated hostname TLS vhost; no global firewall or other service changes.
 const conf=JSON.stringify({node:id,token:secret,upstream:legacy,heartbeat,origin:n.origin});
 const script=`#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
command -v systemctl >/dev/null
command -v ss >/dev/null
host='${new URL(n.origin).hostname}'
node_id='${id}'
dir=/etc/jupiter-payment-proxy
vhost="/etc/nginx/conf.d/jupiter-payment-proxy-$node_id.conf"
if ss -ltnp '( sport = :80 or sport = :443 )' | tail -n +2 | grep -v 'nginx' | grep -q LISTEN; then
 echo 'Port 80/443 is occupied by another service; no changes made.' >&2; exit 1
fi
if ! test -e "$dir/config.json" && ss -ltnH '( sport = :19777 )' | grep -q .; then echo "Loopback port 19777 already in use; no changes made." >&2; exit 1; fi
if test -e /etc/systemd/system/jupiter-payment-proxy.service || test -e "$dir/config.json"; then
 command -v python3 >/dev/null
 python3 -c 'import json,sys; c=json.load(open(sys.argv[1])); assert c.get("node")==sys.argv[2] and c.get("origin",sys.argv[3])==sys.argv[3], "Existing proxy identity differs"' "$dir/config.json" "$node_id" '${n.origin}'
fi
if command -v nginx >/dev/null; then
 if nginx -T 2>/dev/null | grep -F "server_name $host" | grep -q . && ! test -f "$vhost"; then echo 'Hostname is already configured; refusing overwrite.' >&2; exit 1; fi
fi
packages=""
command -v python3 >/dev/null || packages="$packages python3"
command -v nginx >/dev/null || packages="$packages nginx"
command -v certbot >/dev/null || packages="$packages certbot"
command -v curl >/dev/null || packages="$packages curl"
if [ -n "$packages" ]; then apt-get update; DEBIAN_FRONTEND=noninteractive apt-get install -y $packages ca-certificates; fi
install -d -m 0700 "$dir"
install -d -m 0755 /var/lib/jupiter-payment-proxy/acme
# Validate Cloudflare's official CIDRs. No global firewall modifications.
python3 - "$dir/cloudflare-allow.conf" <<'JUPITER_CIDRS'
import ipaddress,sys,urllib.request,os
ranges=[]
for url,version in [('https://www.cloudflare.com/ips-v4',4),('https://www.cloudflare.com/ips-v6',6)]:
 with urllib.request.urlopen(url,timeout=15) as r:
  entries=r.read(16384).decode('ascii').split()
 if not 2<=len(entries)<=100: raise RuntimeError('Cloudflare range list invalid')
 for item in entries:
  net=ipaddress.ip_network(item,strict=True)
  if net.version!=version or not net.is_global or net.prefixlen<(8 if version==4 else 16): raise RuntimeError('Invalid Cloudflare CIDR')
  ranges.append('allow '+str(net)+';')
path=sys.argv[1]
with open(path+'.tmp','w') as f: f.write(chr(10).join(ranges+['deny all;'])+chr(10))
os.replace(path+'.tmp',path)
JUPITER_CIDRS
if ! test -f "/etc/letsencrypt/live/$host/fullchain.pem"; then
 cat > "$vhost" <<JUPITER_HTTP
server {
 listen 80;
 server_name $host;
 access_log off;
 location ^~ /.well-known/acme-challenge/ {
  include $dir/cloudflare-allow.conf;
  root /var/lib/jupiter-payment-proxy/acme;
  add_header Cache-Control "no-store";
 }
 location / { return 404; }
}
JUPITER_HTTP
 nginx -t
 systemctl enable --now nginx
 systemctl reload nginx
 certbot certonly --webroot -w /var/lib/jupiter-payment-proxy/acme --non-interactive --agree-tos --register-unsafely-without-email -d "$host"
fi
cat > "$vhost.tmp" <<JUPITER_TLS
server {
 listen 80;
 server_name $host;
 access_log off;
 location ^~ /.well-known/acme-challenge/ {
  include $dir/cloudflare-allow.conf;
  root /var/lib/jupiter-payment-proxy/acme;
  add_header Cache-Control "no-store";
 }
 location / { return 404; }
}
server {
 listen 443 ssl;
 server_name $host;
 ssl_certificate /etc/letsencrypt/live/$host/fullchain.pem;
 ssl_certificate_key /etc/letsencrypt/live/$host/privkey.pem;
 ssl_protocols TLSv1.2 TLSv1.3;
 access_log off;
 client_max_body_size 16k;
 location / {
  include $dir/cloudflare-allow.conf;
  proxy_pass http://127.0.0.1:19777;
  proxy_set_header Authorization \\$http_authorization;
  proxy_set_header Host \\$host;
  proxy_read_timeout 30s;
  add_header Cache-Control "no-store" always;
 }
}
JUPITER_TLS
if test -f "$vhost"; then cp -p "$vhost" "$vhost.previous"; fi
mv "$vhost.tmp" "$vhost"
if ! nginx -t; then if test -f "$vhost.previous"; then mv "$vhost.previous" "$vhost"; else rm -f "$vhost"; fi; exit 1; fi
systemctl enable --now nginx
systemctl reload nginx
rm -f "$vhost.previous"
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
hook="/etc/letsencrypt/renewal-hooks/deploy/jupiter-payment-proxy-$node_id"
echo '#!/bin/sh' > "$hook"
echo 'nginx -t && systemctl reload nginx' >> "$hook"
chmod 0755 "$hook"
if systemctl list-unit-files certbot.timer --no-legend | grep -q certbot.timer; then systemctl enable --now certbot.timer; fi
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
   with opener.open(urllib.request.Request(c['origin']+'/health',headers={'Authorization':'Bearer '+c['token']}),timeout=5) as r:
    if r.status!=200: raise RuntimeError('HTTPS proxy unhealthy')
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
systemctl enable jupiter-payment-proxy.service
systemctl restart jupiter-payment-proxy.service
echo 'Dedicated HTTPS proxy installed. Return to Payments and Test Proxy & Latency; heartbeat requires a successful public HTTPS health response.'
`;
 return new Response(script,{headers:{...jsonHeaders,"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}});
}
export async function forwardLegacy(e:SuiteEnv,t:string,r:Pick<Request,"url"|"headers"|"arrayBuffer">){
 const s=await suiteSettings(e),legacy=await selectedLegacy(e,t);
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
