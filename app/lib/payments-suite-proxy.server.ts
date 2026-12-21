import nagadEgressSource from "../../containers/payment-backup/nagad_egress.py?raw";
import agentSource from "../../containers/payment-backup/agent.py?raw";
import {digestHex,safeSecretEqual} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {selectedLegacy,proxyAllowed,tunnelProxyAllowed,suiteSettings,type SuiteEnv} from "./payments-suite-policy.server";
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
 const n=await node(e,t,id),legacy=await selectedLegacy(e,t),format=new URL(r.url).searchParams.get("format");
 if(!n?.enabled||!legacy||!await (await import("./payment-gateway-relay.server")).relayNodeAllowed(e,t,n.origin)||!n.enrollment_hash||!n.enrollment_until||n.enrollment_until<Date.now()||!safeSecretEqual(await digestHex(token),n.enrollment_hash))return reply(404,"Not available");
 if((format==="container")!==tunnelProxyAllowed(e,n.origin)||format!==null&&format!=="container"&&format!=="nagad-upgrade")return reply(404,"Installer mode unavailable");
 const tunnelToken=format==="container"?e.PAYMENT_SUITE_BACKUP_TUNNEL_TOKEN:null;
 if(format==="container"&&(!tunnelToken||! /^[A-Za-z0-9_+/=-]{32,4096}$/.test(tunnelToken)))return reply(503,"Dedicated tunnel not configured");
 const consumed=await e.DB.prepare("UPDATE payment_suite_proxies SET enrollment_hash=NULL,enrollment_until=NULL WHERE tenant_id=? AND node_id=? AND enrollment_hash=? AND enrollment_until>? AND enabled=1").bind(t,id,n.enrollment_hash,Date.now()).run();
 if(consumed.meta.changes!==1)return reply(404,"Enrollment already used");
 const secret=await openSecret(e,t,id,n.secret_cipher,n.secret_iv),heartbeat=new URL("/api/payments-suite/proxy-heartbeat",r.url).href;
 if(format==="nagad-upgrade"){
  const script=`#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
dir=/etc/jupiter-payment-proxy
test -f "$dir/config.json" && test -f "$dir/agent.py"
python3 -c 'import json,sys; c=json.load(open(sys.argv[1])); assert c["node"]==sys.argv[2] and c["origin"]==sys.argv[3]' "$dir/config.json" '${id}' '${n.origin}'
backup=$(mktemp -d "$dir/nagad-upgrade.XXXXXX")
cp -p "$dir/agent.py" "$backup/agent.py"
if test -f "$dir/nagad_egress.py"; then cp -p "$dir/nagad_egress.py" "$backup/nagad_egress.py"; fi
cat > "$backup/helper.py" <<'JUPITER_NAGAD_HELPER'
${nagadEgressSource}
JUPITER_NAGAD_HELPER
python3 - "$dir/agent.py" "$backup/agent.next" <<'JUPITER_NAGAD_PATCH'
import sys
from pathlib import Path
src=Path(sys.argv[1]).read_text()
marker="  if self.path not in ('/api/queryBill','/api/payBill','/api/searchTransaction'): return self.send(404,b'{}')"
addition="""  if self.path in ('/api/nagad/egress','/api/nagad/request'):
   try:
    size=int(self.headers.get('Content-Length','0'))
    if size<1 or size>16384: return self.send(400,b'{}')
    from nagad_egress import handle
    status,body=handle(self.path,self.rfile.read(size))
    return self.send(status,body)
   except Exception: return self.send(502,b'{}')
"""
if addition not in src:
 if src.count(marker)!=1: raise SystemExit("Unrecognized legacy agent; unchanged")
 src=src.replace(marker,addition+marker)
compile(src,sys.argv[2],"exec")
Path(sys.argv[2]).write_text(src)
JUPITER_NAGAD_PATCH
python3 -m py_compile "$backup/helper.py"
install -m 0600 "$backup/helper.py" "$dir/nagad_egress.py"
install -m 0600 "$backup/agent.next" "$dir/agent.py"
if ! systemctl restart jupiter-payment-proxy.service || ! systemctl is-active --quiet jupiter-payment-proxy.service; then
 install -m 0600 "$backup/agent.py" "$dir/agent.py"
 if test -f "$backup/nagad_egress.py"; then install -m 0600 "$backup/nagad_egress.py" "$dir/nagad_egress.py"; fi
 systemctl restart jupiter-payment-proxy.service
 exit 1
fi
echo "Nagad-only proxy upgrade installed. Return to ERP and Test Connection. Existing PayBill paths, SSL/firewall and token are unchanged."
`;
  return new Response(script,{headers:{...jsonHeaders,"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}});
 }
 // Dedicated hostname TLS vhost; no global firewall or other service changes.
 const conf=JSON.stringify({node:id,token:secret,upstream:legacy,heartbeat,origin:n.origin,relayOnly:!proxyAllowed(e,n.origin)});
 if(format==="container")return new Response(JSON.stringify({node:id,token:secret,upstream:legacy,heartbeat,origin:n.origin,tunnelToken,agentSource}),{headers:{...jsonHeaders,"Content-Type":"application/json","X-Content-Type-Options":"nosniff"}});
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
import ipaddress,sys,subprocess,json,os
def get(url):
 # Use curl's normal User-Agent, TLS verification and HTTPS-only transport.
 r=subprocess.run(['curl','-q','--fail','--silent','--show-error','--proto','=https','--connect-timeout','5','--max-time','15','--retry','2','--retry-max-time','35','--max-filesize','16384',url],capture_output=True,timeout=40)
 if r.returncode: raise RuntimeError('Cloudflare IP download failed: '+r.stderr.decode('utf-8','replace').strip()[:240])
 if len(r.stdout)>16384: raise RuntimeError('Cloudflare IP response too large')
 return r.stdout
def checked(groups):
 ranges=[]
 for entries,version in groups:
  if not isinstance(entries,list) or not 2<=len(entries)<=100: raise RuntimeError('Cloudflare range list invalid')
  for item in entries:
   if not isinstance(item,str): raise RuntimeError('Invalid Cloudflare CIDR type')
   net=ipaddress.ip_network(item,strict=True)
   if net.version!=version or not net.is_global or net.prefixlen<(8 if version==4 else 16): raise RuntimeError('Invalid Cloudflare CIDR')
   ranges.append('allow '+str(net)+';')
 return ranges
try:
 data=json.loads(get('https://api.cloudflare.com/client/v4/ips'))
 if data.get('success') is not True: raise RuntimeError('Cloudflare IP API rejected request')
 ranges=checked([(data['result']['ipv4_cidrs'],4),(data['result']['ipv6_cidrs'],6)])
 print('Cloudflare IP allowlist: official API verified')
except (RuntimeError,ValueError,KeyError,TypeError,AttributeError,subprocess.TimeoutExpired) as error:
 print('Cloudflare IP API unavailable, trying official IP lists: '+str(error)[:300],file=sys.stderr)
 try:
  ranges=checked([(get('https://www.cloudflare.com/ips-v4').decode('ascii').split(),4),(get('https://www.cloudflare.com/ips-v6').decode('ascii').split(),6)])
 except (RuntimeError,ValueError,TypeError,subprocess.TimeoutExpired) as fallback:
  sys.exit('Cloudflare allowlist not installed; both official sources failed: '+str(fallback)[:300])
 print('Cloudflare IP allowlist: official lists verified')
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
cat > /etc/jupiter-payment-proxy/nagad_egress.py <<'JUPITER_NAGAD_HELPER'
${nagadEgressSource}
JUPITER_NAGAD_HELPER
cat > /etc/jupiter-payment-proxy/agent.py <<'JUPITER_AGENT'
import json, threading, time, hmac, urllib.request, urllib.error, subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
c=json.load(open('/etc/jupiter-payment-proxy/config.json'))
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
opener=urllib.request.build_opener(NoRedirect())
def heartbeat_request(url,post=False):
 # Pass credentials on stdin, never in curl arguments or error logs.
 headers=['Authorization: Bearer '+c['token'],'Accept: application/json']
 if post: headers.append('X-Proxy-Node: '+c['node'])
 args=['curl','-q','--silent','--show-error','--fail','--proto','=https','--connect-timeout','5','--max-time','5','--output','/dev/null','--write-out','%{http_code}','--header','@-']
 if post: args+=['--request','POST','--data','']
 result=subprocess.run(args+[url],input=(chr(10).join(headers)+chr(10)).encode('ascii'),capture_output=True,timeout=7)
 code=result.stdout.decode('ascii','replace').strip()
 if result.returncode or code!='200':
  raise RuntimeError('HTTP '+(code if code.isdigit() else 'unknown')+' (curl '+str(result.returncode)+')')
def heartbeat():
 while True:
  try:
   heartbeat_request(c['origin']+'/health')
   heartbeat_request(c['heartbeat'],post=True)
  except (RuntimeError,subprocess.TimeoutExpired) as error:
   print('Payment proxy heartbeat failed: '+str(error)[:160],flush=True)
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
  if self.path in ('/api/nagad/egress','/api/nagad/request'):
   try:
    size=int(self.headers.get('Content-Length','0'))
    if size<1 or size>16384: return self.send(400,b'{}')
    from nagad_egress import handle
    raw=self.rfile.read(size)
    if c.get('relayOnly') and (self.path!='/api/nagad/request' or json.loads(raw).get('mode')!='relay'): return self.send(404,b'{}')
    status,body=handle(self.path,raw)
    return self.send(status,body)
   except Exception: return self.send(502,b'{}')
  if c.get('relayOnly') or self.path not in ('/api/queryBill','/api/payBill','/api/searchTransaction'): return self.send(404,b'{}')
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
 try{
  const out=await fetch((selected?.origin??legacy)+path,{method:"POST",headers,body,redirect:"manual",signal:AbortSignal.timeout(30000)});
  if(out.status>=300&&out.status<400){reason="HTTP "+out.status+" Redirect rejected";await out.body?.cancel();return reply(503,"Forwarding not confirmed; redirect rejected; do not retry payment blindly");}
  success=out.ok;if(!success)reason=out.status===401||out.status===403?"401/403 Invalid Token":out.status===502?"502 Bad Gateway":"HTTP "+out.status;return new Response(out.body,{status:out.status,headers:{...jsonHeaders,"Content-Type":out.headers.get("Content-Type")??"application/json"}});
 }
 catch{reason="Upstream timeout or connection failure";return reply(503,"Forwarding not confirmed; do not retry payment blindly");}
 finally{if(selected)await e.DB.prepare("UPDATE payment_suite_proxies SET total_hits=total_hits+1,success_hits=success_hits+?,failed_hits=failed_hits+?,latency_ms=?,last_error=? WHERE tenant_id=? AND node_id=?").bind(success?1:0,success?0:1,Date.now()-started,reason,t,selected.node_id).run();}
}
