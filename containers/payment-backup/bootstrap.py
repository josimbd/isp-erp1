"""Bootstrap on official Python Alpine; verified Cloudflare binary, no registry build."""
import hashlib, json, os, platform, re, ssl, urllib.request, urllib.parse
from pathlib import Path
os.umask(0o077)
data = Path("/data")
data.mkdir(mode=0o700, exist_ok=True)
arch = platform.machine()
digests = {"aarch64":"4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947", "x86_64":"758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2"}
if arch not in digests: raise SystemExit("Unsupported architecture")
suffix = "arm64" if arch == "aarch64" else "amd64"
binary = data / "cloudflared"
def store(path, value, mode=0o600):
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY|os.O_CREAT|os.O_TRUNC|os.O_NOFOLLOW, mode)
    with os.fdopen(fd,"wb") as f: f.write(value)
    os.replace(tmp,path)
if not binary.exists() or hashlib.sha256(binary.read_bytes()).hexdigest() != digests[arch]:
    url = "https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-linux-"+suffix
    with urllib.request.urlopen(urllib.request.Request(url,headers={"User-Agent":"JupiterBD-PaymentBackup/1.0"}), timeout=120) as r: content=r.read(100_000_001)
    if len(content)>100_000_000 or hashlib.sha256(content).hexdigest()!=digests[arch]: raise SystemExit("Cloudflared integrity check failed")
    store(binary,content,0o700)
if not (data/"proxy.json").exists():
    url=os.environ.pop("JUPITER_ENROLL_URL","")
    u=urllib.parse.urlsplit(url)
    if u.scheme!="https" or not u.hostname or u.username or u.password or u.fragment or not re.fullmatch(r"/api/proxy-installer/[0-9a-f-]{36}",u.path): raise SystemExit("Invalid enrollment")
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs): return None
    opener=urllib.request.build_opener(NoRedirect(),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
    try:
        with opener.open(urllib.request.Request(url,headers={"User-Agent":"JupiterBD-PaymentBackup/1.0"}),timeout=20) as r: info=json.loads(r.read(32769))
        source=info.pop("agentSource"); token=info.pop("tunnelToken")
        if not re.fullmatch(r"[A-Za-z0-9_+/=-]{32,4096}",token) or len(source)>20000: raise ValueError()
        compile(source,"agent.py","exec")
        store(data/"agent.py",source.encode())
        store(data/"tunnel.token",token.encode())
        store(data/"proxy.json",json.dumps(info).encode())
    except Exception: raise SystemExit("Enrollment failed; renew installer in ERP") from None
if not (data/"agent.py").exists(): raise SystemExit("Missing agent source; review persistent volume")
os.environ.pop("JUPITER_ENROLL_URL",None)
os.environ["CLOUDFLARED_BINARY"]=str(binary)
os.execv("/usr/local/bin/python3",["python3",str(data/"agent.py")])
