#!/usr/bin/env python3
"""Offline Linux policy, host sensor and restore drills. No production sockets or services."""
import importlib.util
import http.client
import json
from pathlib import Path
import sys
import subprocess
import tempfile
import types
import unittest
from unittest.mock import patch
from collections import namedtuple

ROOT = Path(__file__).resolve().parent/"mikrotik"
def load(name):
    spec=importlib.util.spec_from_file_location(name,ROOT/(name+".py"))
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

# Platform-specific file locks are only needed by install/run. Fixtures below never call those entrypoints.
if sys.platform=="win32":
    with patch.dict(sys.modules,{"fcntl":types.SimpleNamespace()}):
        node=load("collector-node")
        vault=load("collector-vault")
else:
    node=load("collector-node")
    vault=load("collector-vault")
sensors=load("oracle-host-health")
assembled=types.ModuleType("assembled_collector_node")
assembled.__file__=str(ROOT/"collector-node.py")
source=(ROOT/"collector-node.py").read_text().replace("# INSERT_SHARED_HOST_SENSORS",(ROOT/"oracle-host-health.py").read_text(),1)
source=source.replace("# INSERT_SHARED_SNMP_OBSERVER",(ROOT/"oracle-inspector-snmp.py").read_text(),1)
exec(compile(source,assembled.__file__,"exec"),assembled.__dict__)

class HostTests(unittest.TestCase):
    def test_assembled_read_capability_respects_service_and_network_policy(self):
        self.assertTrue(callable(assembled.observe))
        with patch.object(assembled,"command",return_value=types.SimpleNamespace(stdout="active")):
            self.assertFalse(assembled.read_ready({}))
            self.assertTrue(assembled.read_ready({"diagnostic_networks":["10.2.0.0/24"]}))
            self.assertTrue(assembled.read_ready({"allow_public_snmp_v3":True}))
            self.assertIn("inspector-snmp-read",assembled.available({"diagnostic_networks":["10.2.0.0/24"]}))
        with patch.object(assembled,"command",return_value=types.SimpleNamespace(stdout="inactive")):
            self.assertFalse(assembled.read_ready({"diagnostic_networks":["10.2.0.0/24"]}))
            self.assertNotIn("inspector-snmp-read",assembled.available({"diagnostic_networks":["10.2.0.0/24"]}))
        self.assertNotIn(assembled.UNIT,assembled.rules())

    def test_bounded_read_cycle_submits_only_fenced_read_results(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        state=Path(tmp.name)
        binding=["https://erp.invalid","node-fixture"]
        sent=[]
        policy={"diagnostic_networks":["10.2.0.0/24"]}
        def submit(body):
            sent.append(body)
            return {"task":{"device":"synthetic","lease":"lease-"+str(len(sent)),"expires_ms":int(assembled.time.time()*1000)+60000,"community":"never-persist"}} if body["op"]=="inspector-poll" else {"accepted":True}
        observation={"result":"read","sysName":"fixture","sysObject":"1.3.6.1.4.1.99","ticks":23,"community":"never-forward"}
        with patch.object(assembled,"read_ready",return_value=True),patch.object(assembled,"observe",return_value=observation) as observe:
            assembled.read_cycle(policy,submit,state,binding)
        self.assertEqual(observe.call_count,4)
        self.assertEqual([body["op"] for body in sent],["inspector-poll","inspector-ack"]*4)
        self.assertNotIn("community",json.dumps(sent))
        self.assertEqual(sent[1]["lease"],"lease-1")
        self.assertEqual(sent[1]["ticks"],23)
        # A stale lease is discarded without re-executing or replaying its ACK.
        calls=[]
        def stale(body):
            calls.append(body)
            if body["op"]=="inspector-ack":raise assembled.ERPRequestError(409)
            return {"task":{"device":"synthetic","lease":"stale","expires_ms":int(assembled.time.time()*1000)+60000}}
        with patch.object(assembled,"read_ready",return_value=True),patch.object(assembled,"observe",return_value=observation) as observe:
            assembled.read_cycle(policy,stale,state,binding)
        self.assertEqual(observe.call_count,1);self.assertEqual(len(calls),2)

    def test_read_receipt_recovery_before_poll(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp)
            binding=["https://erp.invalid","node-fixture"]
            receipt=state/"pending-inspector-read.json"
            task={"device":"fixture-olt","lease":"lease","expires_ms":int(assembled.time.time()*1000)+60000,"community":"never-persist"}
            observation={"result":"read","sysName":"fixture","sysObject":"1.3.6.1.4.1.99","ticks":23,"community":"never-persist"}
            calls=[]
            def lost(body):
                calls.append(body)
                if body["op"]=="inspector-poll":
                    return {"task":task}
                raise http.client.IncompleteRead(b"")
            with patch.object(assembled,"read_ready",return_value=True),patch.object(assembled,"observe",return_value=observation) as observe:
                with self.assertRaises(http.client.IncompleteRead):
                    assembled.read_cycle({},lost,state,binding)
                saved=json.loads(receipt.read_text())
                self.assertEqual(saved["body"],calls[-1])
                self.assertNotIn("never-persist",receipt.read_text())
                if sys.platform!="win32":
                    self.assertEqual(receipt.stat().st_mode&0o777,0o600)
                retry=[]
                def recover(body):
                    retry.append(body)
                    return {"accepted":True}
                assembled.read_cycle({},recover,state,binding)
                self.assertEqual(retry,[saved["body"]])
                self.assertEqual(observe.call_count,1)
                self.assertFalse(receipt.exists())

    def test_saved_read_receipt_fail_closed_and_no_router_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp)
            binding=["https://erp.invalid","node-fixture"]
            receipt=state/"pending-inspector-read.json"
            expiry=int(assembled.time.time()*1000)+60000
            body={"op":"inspector-ack","device":"fixture-olt","lease":"lease","result":"timeout"}
            saved={"binding":binding,"expires_ms":expiry,"body":body}
            def save(value):
                assembled.atomic(receipt,json.dumps(value).encode(),0o600)
            calls=[]
            def stale(request):
                calls.append(request)
                raise assembled.ERPRequestError(409)
            with patch.object(assembled,"read_ready",return_value=True),patch.object(assembled,"observe",return_value={"result":"timeout"}) as observe:
                save(saved)
                assembled.read_cycle({},stale,state,binding)
                self.assertEqual(calls,[body])
                self.assertFalse(receipt.exists())
                for value in ({**saved,"expires_ms":0},{**saved,"binding":["https://other.invalid","other"]}):
                    save(value)
                    assembled.read_cycle({},stale,state,binding)
                    self.assertFalse(receipt.exists())
                self.assertEqual(calls,[body])
                save(saved)
                with self.assertRaises(ValueError):
                    assembled.read_cycle({},lambda _:{"accepted":False},state,binding)
                self.assertTrue(receipt.exists())
                with patch.object(assembled,"read_ready",return_value=False):
                    assembled.read_cycle({},stale,state,binding)
                self.assertEqual(calls,[body])
                self.assertTrue(receipt.exists())
                receipt.unlink()
                def router(request):
                    if request["op"]=="inspector-poll":
                        return {"task":{"device":"router:1","lease":"router-lease","expires_ms":expiry}}
                    raise http.client.IncompleteRead(b"")
                with self.assertRaises(http.client.IncompleteRead):
                    assembled.read_cycle({},router,state,binding)
                self.assertFalse(receipt.exists())
                self.assertEqual(observe.call_count,1)

    def test_public_snmpv3_requires_explicit_local_permission(self):
        task={"access":"dst_nat","host":"11.12.13.14","port":18161,"version":"3"}
        self.assertEqual(assembled.observe(task,["10.2.0.0/24"]),{"result":"host_policy"})
        with patch.object(assembled,"read_v3",return_value={"result":"read"}) as read:
            self.assertEqual(assembled.observe(task,[],True),{"result":"read"})
            self.assertEqual(read.call_args.args[2],18161)
            self.assertEqual(assembled.observe({**task,"version":"2c","community":"blocked"},[],True),{"result":"host_policy"})
            self.assertEqual(read.call_count,1)

    def test_observed_service_health_reads_fixed_units_only(self):
        def fake_command(argv,**kwargs):
            self.assertEqual(argv[:4],[node.SYSTEMCTL,"show","-p","ActiveState"])
            self.assertEqual(argv[4],"--value")
            self.assertIn(argv[5],node.SERVICES.values())
            if argv[5]==node.SERVICES["collector"]:
                return types.SimpleNamespace(returncode=0,stdout="active")
            if argv[5]==node.SERVICES["chr"]:
                raise subprocess.TimeoutExpired(argv,4)
            return types.SimpleNamespace(returncode=0,stdout="unknown-unit-state")
        with patch.object(node,"command",side_effect=fake_command) as check:
            observed=node.observed_service_health(["collector","chr","radius","untrusted","messaging-bridge"])
            self.assertEqual(observed["states"],{"collector":"active","chr":"unknown","messaging-bridge":"unknown"})
            self.assertEqual(check.call_count,3)
            self.assertIsInstance(observed["observed_at_ms"],int)
        with patch.object(node,"command") as check:
            self.assertIsNone(node.observed_service_health(["radius","untrusted"]))
            check.assert_not_called()

    def test_management_cycle_is_independent_of_read_timeouts(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp)
            (state/"policy.json").write_text("{}")
            with patch.object(assembled,"ETC",state),patch.object(assembled,"forward_release_events"),patch.object(assembled,"available",return_value=[]),patch.object(assembled,"installed_targets",return_value=[]),patch.object(assembled,"host_health",return_value={}),patch.object(assembled,"agent_version",return_value="a"*64),patch.object(assembled,"read_cycle",side_effect=AssertionError("read work blocks management")) as reads,patch.object(assembled,"rpc",return_value={"job":None}) as rpc:
                assembled.cycle({"key":"synthetic"},state)
            reads.assert_not_called();self.assertEqual(rpc.call_count,1)
            self.assertEqual(rpc.call_args.args[2]["op"],"poll")

    def test_auth_and_overload_backoff_preserves_credentials(self):
        for status in (401,403,429,500,502,503,504):
            error=node.ERPRequestError(status)
            self.assertEqual(str(error),"ERP request rejected: "+str(status))
            self.assertEqual([node.poll_delay(error,n) for n in range(1,7)],[30,60,120,240,300,300])
        self.assertEqual(node.poll_delay(),20)
        self.assertEqual(node.poll_delay(ValueError("local failure"),10),20)

    def test_port_check_uses_registered_address_and_port(self):
        local={"diagnostic_networks":["10.12.0.0/24"]}
        job={"operation":"port-check","target":"1","address":"10.12.0.7","port":8443}
        with patch.object(node.socket,"create_connection") as tcp:
            self.assertTrue(node.execute(job,local,Path("."))[0])
            tcp.assert_called_once_with(("10.12.0.7",8443),timeout=3)
            for invalid in ({"port":0},{"port":True},{"port":65536},{"address":"10.13.0.7"}):
                with self.assertRaises(ValueError):
                    node.execute({**job,**invalid},local,Path("."))
            self.assertEqual(tcp.call_count,1)

    def test_measurement_and_missing_counters(self):
        usage=namedtuple("Usage","total used")
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"stat").write_text("cpu 10 0 0 90 0 0 0 0 0 0\n")
            (root/"meminfo").write_text("MemTotal: 1000 kB\nMemAvailable: 600 kB\n")
            (root/"uptime").write_text("400.71 2.55")
            def advance(_):
                (root/"stat").write_text("cpu 12 0 0 98 0 0 0 0 1000 500\n")
            result=sensors.host_health(root,pause=advance,disk=lambda _:usage(100,0))
            self.assertEqual(result,{"cpu_percent":20.0,"disk_percent":0.0,"ram_percent":40.0,"uptime_seconds":400})
            for p in root.iterdir():p.unlink()
            self.assertEqual(sensors.host_health(root,disk=lambda _:usage(0,0)),{})

    def test_diagnostic_targets_and_systemd(self):
        local={"diagnostic_networks":["10.12.0.0/24"]}
        self.assertEqual(node.approved_address("10.12.0.5",local),"10.12.0.5")
        for address in ("10.12.1.5","127.0.0.1","169.254.169.254","::1","host.example","--help"):
            with self.assertRaises(ValueError):node.approved_address(address,local)
        self.assertNotIn("docker.service",node.rules())
        self.assertNotIn("ssh.service",node.rules())
        self.assertNotIn("rsyslog.service",node.rules())
        self.assertNotIn(node.UNIT,node.rules())
        def result(argv,**_):
            self.assertNotIn("shell",_)
            self.assertEqual(argv[-1],"mikrotik-chr.service")
            return types.SimpleNamespace(returncode=0,stdout="loaded" if argv[1]=="show" else "active")
        with patch.object(node,"command",side_effect=result) as call:
            self.assertEqual(node.execute({"operation":"restart","target":"chr"},{},Path(".")),(True,"service state active"))
            with self.assertRaises(ValueError):node.execute({"operation":"restart","target":"ssh"},{},Path("."))
            self.assertEqual(call.call_count,3)

    def test_restore_after_view_and_no_live_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            sql=root/"fixture.sql"
            schema="".join("CREATE TABLE "+table+"(id INTEGER PRIMARY KEY);\n" for table in ("customers","invoices","payments","staff","d1_migrations"))
            sql.write_text(schema+"INSERT INTO customers VALUES(1);\nCREATE TRIGGER defer_me INSTEAD OF INSERT ON public_customers BEGIN SELECT 1; END;\nCREATE VIEW public_customers AS SELECT id FROM customers;\n")
            proof=vault.restore_sql(sql,root/"isolated.db")
            self.assertEqual(proof["tables"]["customers"],1)
            with self.assertRaises(ValueError):vault.restore_sql(sql,root/"isolated.db")
            self.assertEqual(proof,vault.restore_sql(sql,root/"again.db"))
            sql.write_text("ATTACH DATABASE 'outside' AS external;\n")
            with self.assertRaises(Exception):vault.restore_sql(sql,root/"bad.db")

    def test_slot_ownership_and_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            etc=Path(tmp)
            cfg={"radius":{"image":"example/radius@sha256:"+"a"*64,"network":"internal-test"}}
            (etc/"containers.json").write_text(json.dumps(cfg))
            def result(argv,**_):
                if "container" in argv:
                    return types.SimpleNamespace(returncode=1,stderr="no such container")
                if "network" in argv:
                    return types.SimpleNamespace(returncode=0,stdout='[{"Internal":true,"Driver":"bridge"}]')
                return types.SimpleNamespace(returncode=0)
            with patch.object(node,"ETC",etc),patch.object(node,"command",side_effect=result) as runner:
                node.docker_slot("radius","create")
                args=runner.call_args.args[0]
                self.assertIn("--pull=never",args);self.assertIn("--cap-drop=ALL",args)
                self.assertNotIn("--privileged",args);self.assertNotIn("-v",args)
                with self.assertRaises(ValueError):node.docker_slot("unknown","create")
            with patch.object(node,"ETC",etc),patch.object(node,"command",return_value=types.SimpleNamespace(returncode=0,stdout='[{"Config":{"Labels":{},"Image":"foreign"}}]')):
                with self.assertRaises(ValueError):node.docker_slot("radius","remove")

if __name__=="__main__":
    unittest.main()
