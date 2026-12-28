"""Portable bridge to existing frozen Oracle read-only probe implementations."""
import importlib.util
import json
import os
from pathlib import Path
import sys
import ipaddress

def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), Path(__file__).with_name(name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

def snapshot(config, api, snmp):
    output = []
    allowed = config.get("authorized_sources", [])
    if not isinstance(allowed, list) or len(allowed)>32:
        raise ValueError("Invalid source scope")
    allowed = {str(ipaddress.IPv4Address(i)) for i in allowed}
    api_config = config.get("api")
    if api_config is not None:
        checked = api.validate(api_config)
        if len(checked)>8:
            raise ValueError("Probe limit")
        for router, ip, ca in checked:
            try:
                if str(ip) not in allowed or router.get("alternate_management_hosts"):
                    raise ValueError("Scope denied")
                # Reuse fixed measurement commands, pinned router identity,
                # verified TLS/approved private plaintext policy. No ping/set.
                measured = api.probe(router, ip, ca, False, measure=True)
                output.append({"id": str(router["erp_inventory_router_id"]), "protocol": "api", "status": "observed", "metrics": measured.get("measured")})
            except (OSError, ValueError, EOFError, KeyError, TypeError, RuntimeError):
                output.append({"id": str(router.get("erp_inventory_router_id", "unknown")), "protocol":"api", "status":"unavailable"})
    entries = config.get("snmp", [])
    if not isinstance(entries,list) or len(entries)>8:
        raise ValueError("Probe limit")
    for i, task in enumerate(entries):
        try:
            if not isinstance(task,dict) or task.get("host") not in allowed or task.get("access","private")!="private":
                raise ValueError("Scope denied")
            # Reuse existing fixed three scalar GETs, explicit private CIDR
            # allowlist, identity pins, and authPriv handling.
            result=snmp.observe(task,config["private_networks"],False)
            output.append({"id": str(i+1), "protocol":"snmp", "status": "observed" if result.get("result")=="read" else "unavailable", **({"uptime_ticks":result["ticks"]} if result.get("result")=="read" else {})})
        except (OSError,ValueError,EOFError,KeyError,TypeError,RuntimeError):
            output.append({"id":str(i+1),"protocol":"snmp","status":"unavailable"})
    return output

def main():
    try:
        if len(sys.argv)!=2:
            raise ValueError()
        path=Path(sys.argv[1])
        if not path.is_file() or path.is_symlink() or (os.name!="nt" and path.stat().st_mode & 0o077) or path.stat().st_size>65536:
            raise ValueError()
        config=json.loads(path.read_text())
        print(json.dumps(snapshot(config,load("oracle-api-ssl-probe"),load("oracle-inspector-snmp"))))
    except (OSError,ValueError,TypeError,KeyError,ImportError):
        print("Portable read-only telemetry unavailable",file=sys.stderr)
        sys.exit(2)

if __name__=="__main__":
    main()
