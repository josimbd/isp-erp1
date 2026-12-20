"""Nagad Sandbox-only, bearer-gated adapter. No wallet, PIN or private key input."""
def nagad_sandbox_forward(raw):
    import ipaddress
    import json
    import re
    import urllib.request
    import urllib.error
    import urllib.parse
    origin = "http://sandbox.mynagad.com:10080"  # Provider-issued test-only destination policy.
    prefix = "/remote-payment-gateway-1.0/api/dfs/"
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict) or payload.get("apiOrigin") != origin:
            return 400, b'{"error":"Sandbox origin denied"}'
        op = payload.get("operation")
        if op == "health":
            return 200, b'{"ok":true,"environment":"sandbox","adapter":"nagad-v3.3"}'
        version = payload.get("apiVersion", "")
        if not re.fullmatch(r"v-\d+\.\d+\.\d+", version):
            return 400, b'{"error":"API version invalid"}'
        ipv4 = ipaddress.IPv4Address(payload.get("clientIp", ""))
        if not ipv4.is_global:
            return 400, b'{"error":"Public client IPv4 required"}'
        hdr = {"User-Agent": "JupiterBD-NagadSandbox/1.0", "Content-Type": "application/json", "Accept": "application/json",
               "X-KM-IP-V4": str(ipv4), "X-KM-Client-Type": "PC_WEB", "X-KM-Api-Version": version}
        ref = payload.get("paymentRef", "")
        if op == "initialize":
            merchant, order = payload.get("merchantId", ""), payload.get("orderId", "")
            if not re.fullmatch(r"\d{15}", merchant) or not re.fullmatch(r"[A-Za-z0-9]{5,20}", order):
                return 400, b'{"error":"Invalid order identity"}'
            path = "check-out/initialize/" + merchant + "/" + order
        elif op in ("complete", "verify"):
            if not re.fullmatch(r"[A-Za-z0-9+/_=-]{8,120}", ref):
                return 400, b'{"error":"Invalid reference"}'
            path = ("check-out/complete/" if op == "complete" else "verify/payment/") + urllib.parse.quote(ref, safe="")
        else:
            return 400, b'{"error":"Operation denied"}'
        data = None
        if op != "verify":
            obj = payload.get("data")
            allowed = {"dateTime", "sensitiveData", "signature"} if op == "initialize" else {"sensitiveData", "signature", "merchantCallbackURL"}
            if not isinstance(obj, dict) or set(obj) != allowed or any(not isinstance(v, str) or len(v) > 4096 for v in obj.values()):
                return 400, b'{"error":"Invalid request fields"}'
            for field in ("sensitiveData", "signature"):
                if not re.fullmatch(r"[A-Za-z0-9+/]+={0,2}", obj[field]):
                    return 400, b'{"error":"Invalid encrypted payload"}'
            if op == "complete":
                cb = urllib.parse.urlsplit(obj["merchantCallbackURL"])
                if cb.scheme != "https" or not cb.hostname or cb.username or cb.password or cb.port or cb.path != "/api/payments/nagad-sandbox/callback" or cb.query or cb.fragment:
                    return 400, b'{"error":"Invalid callback"}'
            data = json.dumps(obj, separators=(",", ":")).encode()
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                return None
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        request = urllib.request.Request(origin + prefix + path, data=data, headers=hdr, method="GET" if op == "verify" else "POST")
        try:
            with opener.open(request, timeout=25) as response:
                body = response.read(65537)
                return (response.status, body) if len(body) <= 65536 else (502, b'{"error":"Oversize response"}')
        except urllib.error.HTTPError as error:
            if 300 <= error.code < 400:
                return 502, b'{"error":"Provider redirect rejected"}'
            body = error.read(65537)
            return (error.code, body) if len(body) <= 65536 else (502, b'{"error":"Oversize response"}')
    except (ValueError, TypeError, KeyError, OSError, urllib.error.URLError):
        return 502, b'{"error":"Sandbox proxy request failed or timed out"}'
