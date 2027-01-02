"""Bearer-authenticated caller only. Fixed Nagad operations, IPv4 source binding.
Fixed Nagad operations plus an ERP-signed public HTTPS gateway relay.
"""
from concurrent.futures import ThreadPoolExecutor
import ipaddress
import json
import re
import subprocess
import urllib.parse

BASES = {
    "sandbox": "http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs",
    "live": "https://api.mynagad.com/api/dfs",
}
def ipv4(value, public=False):
    address = ipaddress.IPv4Address(value)
    if address.is_unspecified or address.is_multicast or (public and not address.is_global):
        raise ValueError("IPv4 is not eligible")
    return str(address)

class TransportError(OSError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)

def curl_bound(ip, url, *, method="GET", body=None, client_ip=None, timeout=22, max_size=65536, bind=True):
    scheme = urllib.parse.urlsplit(url).scheme
    args = ["curl","-q","-4","--silent","--show-error","--noproxy","*","--proto","="+scheme,
            "--connect-timeout",str(min(7,timeout)),"--max-time",str(timeout),"--max-filesize",str(max_size),
            "--request",method,"--write-out","\n%{http_code}"]
    if bind:
        args += ["--interface",ipv4(ip, True)]
    if client_ip is not None:
        args += ["--header","X-KM-IP-V4: "+ipv4(client_ip),"--header","X-KM-Client-Type: PC_WEB",
                 "--header","X-KM-Api-Version: v-0.2.0","--header","Accept: application/json"]
    if body is not None:
        args += ["--header","Content-Type: application/json","--data-binary","@-"]
    # Only provider-encrypted body on stdin; no credential/payload in logs.
    result = subprocess.run(args+[url],input=body,capture_output=True,timeout=timeout+2)
    if result.returncode or len(result.stdout)>max_size+4:
        raise TransportError({6:"DNS",7:"CONNECT",28:"TIMEOUT",35:"TLS",45:"SOURCE_BIND",47:"REDIRECT",56:"RECEIVE",60:"TLS_CERT",63:"RESPONSE_SIZE"}.get(result.returncode,"TRANSPORT"))
    content,code=result.stdout.rsplit(b"\n",1)
    status=int(code)
    if not 200<=status<=599 or 300<=status<400:
        raise OSError("Redirect or invalid response")
    return status,content

def handle(path, raw):
    try:
        data=json.loads(raw)
        if not isinstance(data,dict):
            raise ValueError("Invalid request")
        if path=="/api/nagad/egress":
            ips=data.get("ips")
            if not isinstance(ips,list) or not 1<=len(ips)<=5:
                raise ValueError("Invalid pool")
            ips=[ipv4(ip,True) for ip in ips]
            mode=data.get("mode")
            if mode is not None and mode not in BASES:
                raise ValueError("Invalid mode")
            # Compatibility with older ERP clients: no provider probe when mode absent.
            def candidate(ip):
                try:
                    status,body=curl_bound(ip,"https://api.ipify.org",timeout=4,max_size=64,bind=ip is not None)
                    observed=ipv4(body.decode("ascii").strip(),True)
                    if status!=200 or observed not in ips or ip is not None and observed!=ip:
                        return None, "EGRESS_MISMATCH"
                    if mode:
                        # Safe, unauthenticated GET at the fixed API root. No order
                        # creation, no credentials. Reachability != authentication.
                        status,_=curl_bound(observed,BASES[mode],timeout=7,max_size=65536,bind=ip is not None)
                        if status>=500:
                            return None,"UPSTREAM_HTTP_"+str(status)
                    return {"ip":observed,"bind":"bound" if ip is not None else "default"},None
                except TransportError as error:
                    return None,error.code
                except (ValueError,OSError,subprocess.TimeoutExpired):
                    return None,"UNREACHABLE"
            if mode:
                # Bounded parallel probes finish within the Worker deadline.
                # Pick configured priority, not fastest response; never retry a charge.
                with ThreadPoolExecutor(max_workers=6) as pool:
                    results=list(pool.map(candidate,[*ips,None]))
            else:
                results=[]
                for ip in [*ips,None]:
                    result=candidate(ip)
                    results.append(result)
                    if result[0]: break
            for route,_ in results:
                if route:
                    return 200,json.dumps(route).encode()
            return 503,json.dumps({"error":"NAGAD_PROXY_UPSTREAM_UNREACHABLE" if mode else "NAGAD_PROXY_EGRESS_UNVERIFIED","checks":[{"source":ip or "default","reason":reason} for ip,(_,reason) in zip([*ips,None],results)]}).encode()
        if path!="/api/nagad/request":
            return 404,b"{}"
        if data.get("mode")=="relay":
            return relay_handle(data)
        base=BASES.get(data.get("mode"))
        suffix=data.get("path")
        method=data.get("method")
        if not base or not isinstance(suffix,str) or len(suffix)>400:
            raise ValueError("Invalid provider path")
        ref=r"(?:[A-Za-z0-9_.-]|%2[BbFf]|%3[Dd])+"
        init=re.fullmatch(r"/check-out/initialize/[0-9]{15}/[A-Za-z0-9]{5,20}\?locale=EN",suffix)
        complete=re.fullmatch(r"/check-out/complete/"+ref,suffix)
        verify=re.fullmatch(r"/verify/payment/"+ref,suffix)
        if not ((method=="POST" and (init or complete)) or (method=="GET" and verify)):
            raise ValueError("Operation not allowed")
        # Never permit dot-segment escape, including encoded slashes.
        if suffix.rsplit("/",1)[-1] in (".",".."):
            raise ValueError("Invalid path")
        body=data.get("body")
        if method=="GET":
            if body is not None: raise ValueError("Unexpected body")
        else:
            if not isinstance(body,str) or len(body)>12000 or not isinstance(json.loads(body),dict):
                raise ValueError("Invalid encrypted payload")
            body=body.encode("utf-8")
        egress=ipv4(data["egress"],True)
        bind=data.get("bind")
        if bind not in ("bound","default"):
            raise ValueError("Invalid source binding")
        if bind=="default":
            status,observed=curl_bound(None,"https://api.ipify.org",timeout=3,max_size=64,bind=False)
            if status!=200 or observed.decode("ascii").strip()!=egress:
                raise OSError("Default route changed")
        return curl_bound(egress,base+suffix,method=method,body=body,client_ip=data["ip"],bind=bind=="bound")
    except (ValueError,KeyError,TypeError):
        return 400,b'{"error":"NAGAD_PROXY_INVALID_REQUEST"}'
    except TransportError as error:
        return 502,json.dumps({"error":"NAGAD_PROXY_"+error.code}).encode()
    except subprocess.TimeoutExpired:
        return 502,b'{"error":"NAGAD_PROXY_TIMEOUT"}'
    except OSError:
        return 502,b'{"error":"NAGAD_PROXY_TRANSPORT_ERROR"}' 

# Versioned, ERP-signed HTTPS relay. The old fixed Nagad and PayBill routes
# remain unchanged. No public URL proxy and no host-side configuration edits.
import hashlib
import hmac
import os
import tempfile
import threading
import time
import base64
from pathlib import Path

RELAY_CONFIG = Path("/etc/jupiter-payment-proxy/config.json")
_relay_seen = {}
_relay_lock = threading.Lock()
_RELAY_HOST = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
_RELAY_HEADERS = {"accept", "content-type", "authorization", "username", "password", "x-app-key", "x-api-key", "x-km-ip-v4", "x-km-client-type", "x-km-api-version", "x-signature", "x-request-id", "idempotency-key"}

def relay_path(path, query=False):
    if not isinstance(path,str) or len(path)>1024 or not re.fullmatch(r"/(?:[A-Za-z0-9_./~+-]|%2[BbFf]|%3[Dd])*(?:\?[A-Za-z0-9_~.%=&+/-]*)?" if query else r"/[A-Za-z0-9_./~-]*",path):
        raise ValueError("Invalid relay path")
    p=urllib.parse.unquote(path.split("?",1)[0])
    if "//" in p or any(seg in (".","..") for seg in p.split("/")):
        raise ValueError("Invalid relay path")
    return path

def relay_public_ip(value):
    ip=ipaddress.IPv4Address(value)
    if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local:
        raise ValueError("Nonpublic IPv4")
    return str(ip)

def relay_host(origin):
    if not isinstance(origin,str) or not origin.startswith("https://"):
        raise ValueError("HTTPS required")
    host=origin[8:]
    if not _RELAY_HOST.fullmatch(host) or host.endswith((".internal",".local",".localhost",".onion",".test",".invalid")):
        raise ValueError("Invalid gateway hostname")
    return host

def relay_resolve(host):
    # Resolve once and pin the actual TLS connection. A changed DNS answer
    # cannot redirect the request to an internal service.
    result=subprocess.run(["getent","ahostsv4",host],capture_output=True,timeout=4)
    if result.returncode or not result.stdout or len(result.stdout)>16384:
        raise TransportError("DNS")
    return list(dict.fromkeys(relay_public_ip(line.split()[0]) for line in result.stdout.decode("ascii").splitlines() if line))

def relay_curl(origin,path,ip,target,bind,method="GET",headers=None,body=None,timeout=12):
    host=relay_host(origin)
    args=["curl","-q","-4","--silent","--show-error","--noproxy","*","--proto","=https",
          "--connect-timeout","5","--max-time",str(timeout),"--max-filesize","65536",
          "--resolve",host+":443:"+relay_public_ip(target),"--request",method,"--write-out","\n%{http_code}"]
    if bind=="bound": args+=["--interface",relay_public_ip(ip)]
    with tempfile.TemporaryFile() as header_file, tempfile.TemporaryFile() as url_file:
        # Credentials are not arguments, environment variables or log output.
        entries=(headers or {}).items()
        header_file.write("".join(k+": "+v+"\n" for k,v in entries).encode("ascii"))
        header_file.flush()
        header_file.seek(0)
        args+=["--header","@/proc/self/fd/"+str(header_file.fileno())]
        if body is not None: args+=["--data-binary","@-"]
        # Origin/path have already passed the strict ASCII grammar. Keep query
        # values out of argv too, without enabling any curl config injection.
        relay_host(origin); relay_path(path,query=True)
        url_file.write(('url = "'+origin+path+'"\n').encode("ascii"));url_file.flush();url_file.seek(0)
        result=subprocess.run(args+["--config","/proc/self/fd/"+str(url_file.fileno())],input=body,capture_output=True,timeout=timeout+1,pass_fds=(header_file.fileno(),url_file.fileno()))
    if result.returncode or len(result.stdout)>65540:
        raise TransportError({6:"DNS",7:"CONNECT",28:"TIMEOUT",35:"TLS",45:"SOURCE_BIND",60:"TLS_CERT",63:"RESPONSE_SIZE"}.get(result.returncode,"TRANSPORT"))
    out,raw=result.stdout.rsplit(b"\n",1)
    status=int(raw)
    if not 200<=status<=599 or 300<=status<400:
        raise TransportError("REDIRECT_REJECTED")
    return status,out

# Outbound IPv4 verification. The Worker may send verifySeconds from the saved
# relay profile; otherwise a default that fits a tunnelled path is used. A
# verified (ip, bind) pair is remembered briefly so the request that follows a
# probe does not spend its time budget checking the same route again.
RELAY_VERIFY_DEFAULT=8
RELAY_VERIFY_RANGE=(2,15)
RELAY_VERIFY_CACHE_SECONDS=60
_egress_ok={}
_egress_lock=threading.Lock()

def relay_verify_seconds(value):
    if value is None: return RELAY_VERIFY_DEFAULT
    if type(value) is not int or not RELAY_VERIFY_RANGE[0]<=value<=RELAY_VERIFY_RANGE[1]: raise ValueError("Invalid verify timeout")
    return value

def relay_verified_egress(ip,bind,timeout=RELAY_VERIFY_DEFAULT,cache=True):
    now=time.monotonic()
    with _egress_lock:
        if cache and _egress_ok.get((ip,bind),0)>now: return True
    try:
        status,out=curl_bound(ip if bind=="bound" else None,"https://api.ipify.org",timeout=timeout,max_size=64,bind=bind=="bound")
        ok=status==200 and relay_public_ip(out.decode("ascii").strip())==ip
    except (ValueError,UnicodeError):
        ok=False
    with _egress_lock:
        if ok: _egress_ok[(ip,bind)]=time.monotonic()+RELAY_VERIFY_CACHE_SECONDS
        else: _egress_ok.pop((ip,bind),None)
    return ok

def relay_error(code):
    # A clean JSON answer with HTTP 200, so no proxy or CDN in front of the
    # agent can replace it with its own error page. relay:0 marks a failure.
    return 200,json.dumps({"relay":0,"error":code}).encode()

def relay_handle(envelope):
    try:
        if set(envelope)!={"mode","message","signature"}: raise ValueError("Invalid envelope")
        message=envelope["message"]
        if not isinstance(message,str) or len(message.encode("utf-8"))>15000: raise ValueError("Invalid message")
        config=json.loads(RELAY_CONFIG.read_text())
        key=bytes.fromhex(config["token"])
        if len(key)!=32 or not isinstance(envelope["signature"],str) or not hmac.compare_digest(hmac.new(key,message.encode("utf-8"),hashlib.sha256).hexdigest(),envelope["signature"]):
            return 401,b'{"error":"RELAY_SIGNATURE_REQUIRED"}'
        data=json.loads(message)
        now=int(time.time()*1000)
        issued=data["issued"]
        nonce=data["nonce"]
        if data["v"]!=1 or data["node"]!=config["node"] or type(issued) is not int or abs(now-issued)>30000 or not re.fullmatch(r"[a-f0-9-]{36}",nonce):
            raise ValueError("Expired or invalid relay request")
        with _relay_lock:
            for n,t in list(_relay_seen.items()):
                if now-t>65000: del _relay_seen[n]
            if nonce in _relay_seen or len(_relay_seen)>=4096:
                return 409,b'{"error":"RELAY_REPLAY_OR_BUSY"}'
            _relay_seen[nonce]=now
        origin=data["origin"]
        host=relay_host(origin)
        prefix=relay_path(data["prefix"]).rstrip("/") or "/"
        path=relay_path(data["path"],query=True)
        if prefix!="/" and path.split("?",1)[0]!=prefix and not path.startswith(prefix+"/"):
            raise ValueError("Path outside approved prefix")
        ips=data["ips"]
        if not isinstance(ips,list) or not 1<=len(ips)<=5: raise ValueError("Invalid egress pool")
        ips=list(dict.fromkeys(relay_public_ip(ip) for ip in ips))
        verify=relay_verify_seconds(data.get("verifySeconds"))
        target=relay_resolve(host)[0]
        started=time.monotonic()
        if data["action"]=="probe":
            def candidate(entry):
                ip,bind=entry
                try:
                    # A probe always checks afresh and refreshes the cache.
                    if not relay_verified_egress(ip,bind,verify,cache=False): return None
                    status,_=relay_curl(origin,path,ip,target,bind,timeout=7)
                    return {"ip":ip,"bind":bind,"http":status} if status<500 else None
                except (ValueError,OSError,subprocess.TimeoutExpired):
                    return None
            entries=[(ip,"bound") for ip in ips]+[(ip,"default") for ip in ips]
            with ThreadPoolExecutor(max_workers=10) as pool:
                results=list(pool.map(candidate,entries))
            result=next((x for x in results if x),None)
            if result is None: return relay_error("RELAY_NO_REACHABLE_APPROVED_EGRESS")
            return 200,json.dumps({"relay":1,**result,"latencyMs":int((time.monotonic()-started)*1000)}).encode()
        if data["action"]!="request": raise ValueError("Invalid action")
        method=data["method"]
        ip=relay_public_ip(data["ip"])
        bind=data["bind"]
        if method not in ("GET","POST") or ip not in ips or bind not in ("bound","default"): raise ValueError("Invalid request route")
        headers=data["headers"]
        if not isinstance(headers,dict) or len(headers)>20: raise ValueError("Invalid headers")
        for name,value in headers.items():
            if name not in _RELAY_HEADERS or not isinstance(value,str) or len(value)>4096 or not re.fullmatch(r"[\x20-\x7e]*",value): raise ValueError("Invalid header")
        body=data["body"]
        if body is not None:
            if method!="POST" or not isinstance(body,str) or len(body.encode("utf-8"))>10000: raise ValueError("Invalid body")
            body=body.encode("utf-8")
        # Verify the probed route first, then the other approved routes in
        # priority order, within one bounded budget. Nothing is sent to the
        # provider until a route is verified.
        routes=[(ip,bind)]+[(x,b) for x in ips for b in ("bound","default") if (x,b)!=(ip,bind)]
        deadline=started+verify
        chosen=None
        for index,(route_ip,route_bind) in enumerate(routes):
            left=deadline-time.monotonic()
            if index and left<2: break
            try:
                # The probed route gets the full timeout; later routes share what is left.
                if relay_verified_egress(route_ip,route_bind,verify if not index else max(2,min(verify,int(left)))):
                    chosen=(route_ip,route_bind);break
            except (OSError,subprocess.TimeoutExpired):
                continue
        if chosen is None: raise TransportError("EGRESS_MISMATCH")
        # Once the provider request starts, never repeat it on another IP/node.
        status,out=relay_curl(origin,path,chosen[0],target,chosen[1],method,headers,body)
        return 200,json.dumps({"relay":1,"http":status,"body":base64.b64encode(out).decode("ascii"),"ip":chosen[0],"bind":chosen[1]}).encode()
    except (ValueError,KeyError,TypeError,IndexError,UnicodeError):
        return 400,b'{"error":"RELAY_INVALID_REQUEST"}'
    except TransportError as error:
        return relay_error("RELAY_"+error.code)
    except (OSError,subprocess.TimeoutExpired):
        return relay_error("RELAY_TRANSPORT_ERROR")
