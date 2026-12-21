"""Bearer-authenticated caller only. Fixed Nagad operations, IPv4 source binding.
No generic URL forwarding, proxy credentials, payment retries or network mutation.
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
