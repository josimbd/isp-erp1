"""Exercise the real receiver over localhost against an isolated SQLite database."""
import concurrent.futures
import http.client
import io
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from contextlib import closing
from email.message import Message
from urllib.error import HTTPError
from urllib.request import Request, urlopen

os.environ["COLLECTOR_TOKEN"] = "receiver-test-token-not-a-production-secret"
spec = importlib.util.spec_from_file_location("receiver", Path(__file__).parent / "app/receiver.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class QuietHandler(receiver.Handler):
    def log_message(self, *_args):
        pass


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        receiver.DB = str(Path(self.temp.name) / "receiver.db")
        # Match __main__: initialize storage before accepting concurrent calls.
        receiver.connect().close()
        self.server = receiver.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def post(self, event, token=receiver.TOKEN, declared_length=None, path="/ingest"):
        body = event if isinstance(event, bytes) else json.dumps(event).encode()
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            headers = {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json",
            }
            if declared_length is not None:
                headers["Content-Length"] = str(declared_length)
            connection.request("POST", path, body, headers)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def read_telemetry(self, query, token):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.request("GET", "/telemetry?" + query, headers={"Authorization": "Bearer " + token})
            response = conn.getresponse()
            return response.status, response.read().decode()
        finally:
            conn.close()

    def test_development_receipt_requires_dedicated_auth_and_safe_staged_file(self):
        root=Path(self.temp.name)
        receipt=root/"signed-development.json"
        token="d"*40
        path="/qa/development/receipt"
        payload={"lane":"development-only","tenant":"fixture","installation":"fixture","candidate":"f"*40,
                 "attempt":2,"observed_at_ms":int(receiver.time.time()*1000)-1000,
                 "checks":[{"id":"billing-date-modes","status":"Reused Evidence","evidence_attempt":1},
                           {"id":"pop-security","status":"FAIL"}]}
        envelope={"payload":json.dumps(payload),"signature":"a"*128}
        receipt.write_text(json.dumps(envelope))
        receipt.chmod(0o640)
        cfg={"COLLECTOR_DEVELOPMENT_QA_RECEIPT_FILE":str(receipt),
             "COLLECTOR_DEVELOPMENT_QA_READ_TOKEN":token}
        def get(auth,route=path):
            with closing(http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)) as conn:
                conn.request("GET",route,headers={"Authorization":"Bearer "+auth})
                result=conn.getresponse()
                return result.status,json.loads(result.read()),result.getheader("Cache-Control")
        actual=os.fstat
        inode=receipt.stat().st_ino
        def fstat(fd):
            info=actual(fd)
            if info.st_ino!=inode:
                return info
            # Fixture ownership only. Mode, symlink, HTTP and credentials are real.
            return SimpleNamespace(st_mode=info.st_mode,st_size=info.st_size,st_uid=0)
        with patch.dict(os.environ,{"COLLECTOR_DEVELOPMENT_QA_READ_TOKEN":""}):
            self.assertEqual(get(token)[0],404)
        with patch.dict(os.environ,{**cfg,"COLLECTOR_QUERY_TOKEN":token}):
            self.assertEqual(get(token)[0],404)
        with patch.dict(os.environ,cfg),patch.object(receiver.os,"fstat",side_effect=fstat):
            self.assertEqual(get(receiver.TOKEN)[0],401)
            self.assertEqual(get(token,path+"?file=other")[0],400)
            self.assertEqual(get(token),(200,envelope,"no-store"))
            receipt.chmod(0o666)
            self.assertEqual(get(token)[0],503)
            receipt.chmod(0o640)
            link=root/"pointer"
            link.symlink_to(receipt)
            with patch.dict(os.environ,{"COLLECTOR_DEVELOPMENT_QA_RECEIPT_FILE":str(link)}):
                self.assertEqual(get(token)[0],503)
            receipt.write_text(json.dumps({**envelope,"payload":json.dumps({**payload,"raw_log":"private"})}))
            self.assertEqual(get(token)[0],503)
            receipt.write_bytes(b"x"*8193)
            self.assertEqual(get(token)[0],503)

    def test_telemetry_retention_replay_and_scoped_exports(self):
        read_token = "distinct-read-token"
        with patch.dict(os.environ, {"COLLECTOR_QUERY_TOKEN": read_token}):
            for family in sorted(receiver.TELEMETRY_FAMILIES):
                event = {"event_id": "local-1", "source": "=unsafe", "family": family, "payload": {"x": 1}}
                self.assertEqual(self.post(event, path="/telemetry")[0], 200)
                self.assertTrue(self.post(event, path="/telemetry")[1]["duplicate"])
                self.assertEqual(self.post({**event, "payload": {"x": 2}}, path="/telemetry")[0], 409)
                self.assertEqual(self.post(event, token=read_token, path="/telemetry")[0], 401)
                self.assertEqual(self.read_telemetry(f"family={family}", receiver.TOKEN)[0], 401)
                status, body = self.read_telemetry(f"family={family}", read_token)
                self.assertEqual(status, 200)
                self.assertEqual([row["payload"] for row in json.loads(body)["rows"]], [{"x": 1}])
                status, body = self.read_telemetry(f"family={family}&format=csv", read_token)
                self.assertEqual(status, 200)
                self.assertIn(",'=unsafe,", body)
            self.assertEqual(self.read_telemetry("family=ping&family=btrc", read_token)[0], 400)
            with closing(receiver.connect_telemetry()) as db, db:
                db.execute("UPDATE telemetry SET received_at='2000-01-01T00:00:00+00:00' WHERE family='ping'")
            _, body = self.read_telemetry("family=ping", read_token)
            self.assertEqual(json.loads(body)["rows"], [])
            monthly = {"event_id": "2026-11", "source": "dis-monthly", "family": "btrc", "payload": {"rows": []}}
            self.assertEqual(self.post(monthly, path="/telemetry")[0], 200)
            with closing(receiver.connect_telemetry()) as db, db:
                db.execute("UPDATE telemetry SET received_at='2000-01-01T00:00:00+00:00' WHERE family='btrc'")
            status, body = self.read_telemetry("family=btrc&source=dis-monthly&event_id=2026-11", read_token)
            self.assertEqual(status, 200)
            self.assertEqual([row["event_id"] for row in json.loads(body)["rows"]], ["2026-11"])
            self.assertEqual(self.rows(), [])

    def test_retention_policy_and_fifo_preserve_monthly_reports(self):
        read_token = "distinct-read-token"
        policy = {"retention_days": 30, "max_mib": 16, "reserve_mib": 64}
        with patch.dict(os.environ, {"COLLECTOR_QUERY_TOKEN": read_token}):
            self.assertEqual(self.post(policy, token=read_token, path="/retention")[0], 401)
            self.assertEqual(self.post({**policy, "max_mib": True}, path="/retention")[0], 400)
            self.assertEqual(self.post(policy, path="/retention"), (200, policy))
            rows = [
                ("ping", "fixture", f"raw-{i}", f"2026-12-01T00:{i//60:02}:{i%60:02}+00:00", "{}")
                for i in range(140)
            ]
            rows = [(family, source, event_id,
                     (receiver.datetime.now(receiver.timezone.utc) - receiver.timedelta(seconds=140-i)).isoformat(),
                     payload) for i, (family, source, event_id, _, payload) in enumerate(rows)]
            with closing(receiver.connect_telemetry()) as db, db:
                db.executemany("INSERT INTO telemetry VALUES(?,?,?,?,?)", rows)
                db.execute("INSERT INTO telemetry VALUES('btrc','dis-monthly','2026-01','2000-01-01T00:00:00+00:00','{}')")
            # Controlled disk space forces one deterministic FIFO batch. Stop
            # the pressure after checkpoint so the newest rows are retained.
            normal_pressure = receiver.telemetry_pressure
            checks = iter([True, True, False, False])
            with patch.object(receiver, "telemetry_pressure",
                              side_effect=lambda *args: next(checks, normal_pressure(*args))):
                status, _ = self.post({"family":"ping", "source":"fixture", "event_id":"new","payload":{}}, path="/telemetry")
                self.assertEqual(status, 200)
            with closing(receiver.connect_telemetry()) as db:
                saved = {row[0] for row in db.execute("SELECT event_id FROM telemetry")}
            self.assertIn("2026-01", saved)
            self.assertIn("raw-139", saved)
            self.assertNotIn("raw-0", saved)
            self.assertIn("new", saved)

    def test_cef_import_commits_complete_lines_and_resumes(self):
        root = Path(self.temp.name) / "cef"
        now = receiver.datetime.now(receiver.timezone.utc)
        spool = root / now.strftime("%Y/%m/%d") / "jupiter-r5.cef.log"
        spool.parent.mkdir(parents=True)
        spool.write_bytes(b"CEF:0|RouterOS|firewall|1|allow|first|1|\npartial")
        self.assertEqual(receiver.import_cef(root, now), 1)
        self.assertEqual(receiver.import_cef(root, now), 0)
        with spool.open("ab") as file:
            file.write(b" record\n")
        self.assertEqual(receiver.import_cef(root, now), 1)
        rows = receiver.query_telemetry("btrc", 10, "wireguard-cef")
        self.assertEqual([json.loads(row[3])["line"] for row in rows],
                         ["partial record", "CEF:0|RouterOS|firewall|1|allow|first|1|"])
        self.assertTrue(spool.exists())

    def test_standby_cef_checkpoint_and_replay(self):
        root = Path(self.temp.name) / "standby-cef"
        now = receiver.datetime.now(receiver.timezone.utc)
        spool = root / now.strftime("%Y/%m/%d") / "jupiter-r5.cef.log"
        spool.parent.mkdir(parents=True)
        spool.write_bytes(b"CEF:0|RouterOS|firewall|1|allow|first|1|\npartial")
        queue = str(Path(self.temp.name) / "cef-queue.db")
        with patch.object(receiver, "INGEST_QUEUE", queue):
            with patch.object(receiver, "HISTORY_SNAPSHOT", "unused-snapshot"):
                with patch.object(receiver, "queue_telemetry", side_effect=sqlite3.OperationalError):
                    with self.assertRaises(sqlite3.OperationalError):
                        receiver.import_cef(root, now)
                self.assertEqual(receiver.import_cef(root, now), 1)
                self.assertEqual(receiver.import_cef(root, now), 0)
            self.assertFalse(receiver.replay_pending(lambda *_: False))
            with closing(receiver.connect_ingest_queue()) as db:
                body, = db.execute("SELECT body FROM pending").fetchone()
            self.assertTrue(self.post(body, path="/telemetry")[1]["ack"])
            self.assertTrue(receiver.replay_pending(
                lambda _id, payload: self.post(payload, path="/telemetry")[1].get("ack")))
            rows = receiver.query_telemetry("btrc", 10, "wireguard-cef")
            self.assertEqual([json.loads(row[3])["line"] for row in rows],
                             ["CEF:0|RouterOS|firewall|1|allow|first|1|"])

    def test_dis_participation_survives_raw_rotation_and_deduplicates(self):
        from urllib.parse import urlencode
        now = receiver.datetime.now(receiver.timezone.utc)
        stamp = now.isoformat()
        payload = {"event_type":"pppoe_session","source_timestamp":stamp,
                   "records":[{"customer_id":22,"session_id":"fixture","started_at":stamp}]}
        for event_id in ["first","second"]:
            status, _ = self.post({"family":"pppoe","source":"router-accounting:1",
                                   "event_id":event_id,"payload":payload}, path="/telemetry")
            self.assertEqual(status, 200)
        with closing(receiver.connect_telemetry()) as db, db:
            db.execute("DELETE FROM telemetry WHERE family='pppoe'")
        query = urlencode({"start":(now-receiver.timedelta(days=1)).isoformat(),
                           "end":(now+receiver.timedelta(days=1)).isoformat(),"after":0})
        with patch.dict(os.environ, {"COLLECTOR_QUERY_TOKEN":"distinct-read-token"}):
            conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
            try:
                conn.request("GET", "/dis-participants?" + query, headers={"Authorization":"Bearer distinct-read-token"})
                result = conn.getresponse()
                self.assertEqual(result.status, 200)
                self.assertEqual(json.loads(result.read())["rows"], [{"customer_id":22,"session_count":1}])
            finally:
                conn.close()

    def test_pppoe_usage_resets_and_btrc_lookup_use_receiver_data(self):
        now = receiver.datetime.now(receiver.timezone.utc)
        earlier = now - receiver.timedelta(minutes=3)
        router = "router-accounting:1"
        for index, (upload,download) in enumerate([(100,200),(130,290),(5,10),(25,55)]):
            at = earlier + receiver.timedelta(seconds=10*index)
            payload = {"event_type":"pppoe_usage_sample","source_timestamp":at.isoformat(),
                       "records":[{"customer_id":42,"session_id":"s1","upload_bytes_total":upload,
                                   "download_bytes_total":download,"sampled_at":at.isoformat()}]}
            event = {"family":"pppoe","source":router,"event_id":f"usage-{index}","payload":payload}
            self.assertEqual(self.post(event,path="/telemetry")[0],200)
            self.assertTrue(self.post(event,path="/telemetry")[1]["duplicate"])
        totals = receiver.pppoe_usage(42,2,now)
        self.assertEqual(sum(row["upload_bytes"] for row in totals),55)
        self.assertEqual(sum(row["download_bytes"] for row in totals),145)
        self.assertEqual(receiver.pppoe_usage(43,2,now),[])
        traffic = receiver.pppoe_history(42,"","")["traffic"]
        self.assertEqual(len(traffic),4)
        self.assertAlmostEqual(traffic[0]["download_bps"],36.0,places=2)
        self.assertIsNone(traffic[1]["download_bps"])
        self.assertIsNone(traffic[-1]["download_bps"])

        def session(id_,customer):
            return {"family":"pppoe","source":router,"event_id":id_,"payload":{
                "event_type":"pppoe_session","source_timestamp":now.isoformat(),
                "records":[{"customer_id":customer,"session_id":id_,
                            "remote_ip":"192.0.2.9","started_at":earlier.isoformat()}]}}
        self.assertEqual(self.post(session("s1",42),path="/telemetry")[0],200)
        sessions=receiver.pppoe_history(42,"","")["sessions"]
        self.assertEqual(sessions[0]["session_id"],"s1")
        self.assertEqual(sessions[0]["status"],"observed")
        closed=session("s1",42)
        closed["event_id"]="s1-close"
        closed["payload"]["records"][0].update({"status":"closed","ended_at":now.isoformat()})
        self.assertEqual(self.post(closed,path="/telemetry")[0],200)
        self.assertEqual(receiver.pppoe_history(42,"","")["sessions"][0]["status"],"closed")
        dns = {"family":"btrc","source":router,"event_id":"dns-1","payload":{
            "event_type":"dns_activity_batch","source_timestamp":now.isoformat(),
            "records":[{"client_ip":"192.0.2.9","queried_at":earlier.isoformat(),"customer_id":None}]}}
        self.assertEqual(self.post(dns,path="/telemetry")[0],200)
        row = receiver.query_telemetry("btrc",10)[0]
        self.assertEqual(json.loads(row[3])["records"][0]["session_match"],{"session_id":"s1","customer_id":42})
        self.assertEqual(self.post(session("s2",43),path="/telemetry")[0],200)
        row = receiver.query_telemetry("btrc",10)[0]
        self.assertNotIn("session_match",json.loads(row[3])["records"][0])

    def test_graphs_scope_measurements_to_requested_device_and_time(self):
        now = receiver.datetime.now(receiver.timezone.utc)
        old = (now - receiver.timedelta(days=2)).isoformat()
        recent = (now - receiver.timedelta(minutes=1)).isoformat()
        start = (now - receiver.timedelta(hours=1)).isoformat()
        for source, stamp, value in [("router:1",old,99),("router:1",recent,10),("router:2",recent,70)]:
            for family,payload in [
                ("bandwidth",{"interface_name":"ether1","source_timestamp":stamp,"rx_bps":value,"tx_bps":value}),
                ("ping",{"target_key":"google","target_label":"Google","source_timestamp":stamp,"packet_loss":value}),
                ("nms",{"source_timestamp":stamp,"metrics":[{"metric_key":"temperature_c","entity_key":"sensor","value":value}]}),
            ]:
                namespace = source if family != "nms" else "agent:3:device:" + source.split(":")[1]
                receiver.store_telemetry({"family":family,"source":namespace,"event_id":stamp,"payload":payload})
        graph = receiver.bandwidth_graph(1,"ether1",start,None,"hourly_avg")
        self.assertEqual(graph["interfaces"],["ether1"])
        self.assertEqual([p["rx_bps"] for p in graph["samples"]],[10])
        ping = receiver.ping_history([1],"google",start,"",50,0)
        self.assertEqual(ping["total"],1)
        self.assertEqual(ping["hourly"][0]["average_loss"],10)
        self.assertEqual(ping["rows"][0]["router_id"],1)
        nms = receiver.nms_graph(1,"temperature_c","sensor",start,"","hour")
        self.assertEqual([row["metric_value"] for row in nms],[10])

    def test_durable_rollup_survives_raw_fifo_and_retries(self):
        stamp=receiver.datetime.now(receiver.timezone.utc).isoformat()
        event={"event_id":"nms-a","source":"agent:1:device:4","family":"nms",
               "payload":{"source_timestamp":stamp,"metrics":[{"metric_key":"temperature_c","entity_key":"board","value":20}]}}
        self.assertEqual(self.post(event,path="/telemetry")[0],200)
        second={**event,"event_id":"nms-b","payload":{**event["payload"],
                "metrics":[{"metric_key":"temperature_c","entity_key":"board","value":40}]}}
        self.assertEqual(self.post(second,path="/telemetry")[0],200)
        with closing(receiver.connect_telemetry()) as db, db:
            db.execute("DELETE FROM telemetry WHERE family='nms'")
        self.assertTrue(self.post(event,path="/telemetry")[1]["duplicate"])
        conflict={**event,"payload":{**event["payload"],"metrics":[]}}
        self.assertEqual(self.post(conflict,path="/telemetry")[0],409)
        for resolution in ("hour","day"):
            row,=receiver.nms_graph(4,"temperature_c","board","","",resolution)
            self.assertEqual((row["metric_value"],row["samples"],row["minimum_value"],row["maximum_value"]),(30,2,20,40))
        self.assertEqual(receiver.nms_graph(4,"temperature_c","board","","","raw"),[])

    def test_rollup_interface_rates_do_not_bridge_resets(self):
        now=receiver.datetime.now(receiver.timezone.utc)-receiver.timedelta(minutes=2)
        for index,counter in enumerate((100,200,15,65)):
            event={"family":"nms","source":"agent:2:device:7","event_id":f"port-{index}",
                   "payload":{"source_timestamp":(now+receiver.timedelta(seconds=10*index)).isoformat(),
                           "interfaces":[{"if_index":1,"if_name":"ether1","rx_octets":counter}]}}
            self.assertEqual(self.post(event,path="/telemetry")[0],200)
        with closing(receiver.connect_telemetry()) as db, db:
            db.execute("DELETE FROM telemetry WHERE family='nms'")
        row,=receiver.nms_graph(7,"rx_bps","ether1","","","day")
        self.assertEqual(row["samples"],2)
        self.assertEqual(row["metric_value"],60)

    def test_local_alert_recovery_and_late_sample_fence(self):
        base=receiver.datetime.now(receiver.timezone.utc)-receiver.timedelta(minutes=1)
        def emit(key,seconds,temp):
            return self.post({"family":"nms","source":"agent:1:device:4","event_id":key,
                "alert_rules":[{"id":9,"rule_type":"high_temperature","threshold":40}],
                "payload":{"source_timestamp":(base+receiver.timedelta(seconds=seconds)).isoformat(),
                    "metrics":[{"entity_key":"board","metric_key":"temperature_c","value":temp}]}},path="/telemetry")
        def status():
            with closing(receiver.connect_telemetry()) as db:
                return db.execute("SELECT detected_at,resolved_at FROM nms_sample_alerts WHERE device_id=4").fetchone()
        self.assertEqual(emit("hot",0,60)[0],200)
        opened=status()
        self.assertIsNone(opened[1])
        self.assertEqual(emit("cool",20,25)[0],200)
        closed=status()
        self.assertIsNotNone(closed[1])
        self.assertEqual(emit("late",10,60)[0],200)
        self.assertEqual(status(),closed)
        with closing(receiver.connect_telemetry()) as db, db:
            db.execute("DELETE FROM telemetry WHERE family='nms'")
        self.assertTrue(emit("hot",0,60)[1]["duplicate"])
        self.assertEqual(status(),closed)
        self.assertEqual(emit("reopen",40,60)[0],200)
        self.assertIsNone(status()[1])

    def test_webhook_claim_is_exclusive_and_generation_bound(self):
        now=receiver.datetime.now(receiver.timezone.utc)-receiver.timedelta(minutes=1)
        def sample(event_id,offset,value):
            return self.post({"family":"nms","source":"agent:1:device:4","event_id":event_id,
                "alert_rules":[{"id":9,"rule_type":"high_temperature","threshold":40}],
                "payload":{"source_timestamp":(now+receiver.timedelta(seconds=offset)).isoformat(),
                    "metrics":[{"entity_key":"board","metric_key":"temperature_c","value":value}]}},path="/telemetry")
        def delivery(body,token=receiver.TOKEN):
            return self.post(body,token=token,path="/nms-webhook-delivery")
        self.assertEqual(sample("hot",0,60)[0],200)
        _, listing=delivery({"op":"list"})
        alert,=listing["rows"]
        key={field:alert[field] for field in ("id","detected_at")}
        self.assertEqual(delivery({"op":"list"},"bad-token")[0],401)
        self.assertTrue(delivery({"op":"claim",**key})[1]["changed"])
        self.assertFalse(delivery({"op":"claim",**key})[1]["changed"])
        self.assertEqual(delivery({"op":"list"})[1]["rows"],[])
        self.assertTrue(delivery({"op":"finish",**key,"state":"unknown"})[1]["changed"])
        self.assertFalse(delivery({"op":"finish",**key,"state":"sent"})[1]["changed"])
        self.assertEqual(sample("cool",15,10)[0],200)
        self.assertEqual(sample("hot-again",30,60)[0],200)
        next_alert,=delivery({"op":"list"})[1]["rows"]
        self.assertEqual(next_alert["id"],alert["id"])
        self.assertNotEqual(next_alert["detected_at"],alert["detected_at"])
        self.assertFalse(delivery({"op":"claim",**key})[1]["changed"])

    def test_group_alert_requires_fresh_complete_local_optical_evidence(self):
        now=receiver.datetime.now(receiver.timezone.utc)-receiver.timedelta(minutes=1)
        def emit(key,seconds,onu,rx):
            return self.post({"family":"nms","source":"agent:1:device:4","event_id":key,
               "alert_rules":[{"id":7,"rule_type":"group_power_drop","threshold":-27}],
               "optical_groups":[{"group_id":6,"pon":"1","onu":item} for item in ("a","b")],
               "payload":{"source_timestamp":(now+receiver.timedelta(seconds=seconds)).isoformat(),
                          "onus":[{"pon_port_key":"1","onu_key":onu,"status":"online","rx_power_dbm":rx}]}},
                             path="/telemetry")
        def states():
            with closing(receiver.connect_telemetry()) as db:
                return db.execute("SELECT entity_kind,entity_key,resolved_at FROM nms_sample_alerts").fetchall()
        self.assertEqual(emit("a",0,"a",-31)[0],200)
        self.assertEqual(states(),[])
        self.assertEqual(emit("b",10,"b",-30)[0],200)
        self.assertEqual(states(),[("splitter","6",None)])
        self.assertEqual(emit("recovered",20,"a",-21)[0],200)
        recovered=states()
        self.assertIsNotNone(recovered[0][2])
        self.assertEqual(emit("late",15,"a",-35)[0],200)
        self.assertEqual(states(),recovered)

    def test_onu_matching_requires_unique_fresh_optical_and_router_evidence(self):
        now=receiver.datetime.now(receiver.timezone.utc)
        source="router-accounting:9"
        def pppoe(event, session, customer, status, delta=0):
            stamp=(now+receiver.timedelta(seconds=delta)).isoformat()
            return self.post({"family":"pppoe","source":source,"event_id":event,
                "payload":{"event_type":"pppoe_session","source_timestamp":stamp,"records":[
                {"customer_id":customer,"session_id":session,"started_at":now.isoformat(),"caller_id":"00-11-22-33-44-55",
                 "status":status}]}},path="/telemetry")
        def candidates(links):
            conn=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
            try:
                conn.request("GET","/onu-matches?links="+links,headers={"Authorization":"Bearer receiver-read"})
                response=conn.getresponse()
                self.assertEqual(response.status,200)
                return json.loads(response.read())["rows"]
            finally:
                conn.close()
        self.assertEqual(pppoe("session-1","first",44,"active")[0],200)
        self.assertEqual(self.post({"family":"nms","source":"agent:1:device:4","event_id":"onu-one",
            "payload":{"source_timestamp":now.isoformat(),"onus":[{"pon_port_key":"1","onu_key":"a","status":"online",
              "learned_mac":"00:11:22:33:44:55"}]}},path="/telemetry")[0],200)
        with patch.dict(os.environ,{"COLLECTOR_QUERY_TOKEN":"receiver-read"}):
            self.assertEqual(candidates("4:8"),[])
            self.assertEqual(candidates("4:9")[0]["customer_id"],44)
            self.assertEqual(pppoe("conflict","second",55,"active")[0],200)
            self.assertEqual(candidates("4:9"),[])
            self.assertEqual(pppoe("closed","second",55,"closed",1)[0],200)
            self.assertEqual(candidates("4:9")[0]["customer_id"],44)
            self.assertEqual(pppoe("finish","first",44,"closed",2)[0],200)
            self.assertEqual(candidates("4:9"),[])

    def test_device_snapshots_latest_by_source_time_and_authorized_ids(self):
        now=receiver.datetime.now(receiver.timezone.utc)
        early=(now-receiver.timedelta(seconds=10)).isoformat()
        late=now.isoformat()
        for family,source,first,second in [
            ("router_snapshot","router:4",{"router_id":4,"cpu_load":7},{"router_id":4,"cpu_load":16}),
            ("pppoe_card","router:4",{"generation":"first","total":12},{"generation":"second","total":20}),
            ("olt","device:4",{"readings":[{"type":"onu","key":"1","status":"offline"}]},
                              {"readings":[{"type":"onu","key":"1","status":"online"}]}),
        ]:
            for id_,stamp,payload in [("second",late,second),("first",early,first)]:
                self.assertEqual(self.post({"family":family,"source":source,"event_id":id_,
                   "payload":{"source_timestamp":stamp,**payload}},path="/telemetry")[0],200)
            with patch.dict(os.environ,{"COLLECTOR_QUERY_TOKEN":"receiver-read"}):
                for requested,expected in [(4,1),(5,0)]:
                    conn=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
                    try:
                        conn.request("GET",f"/device-snapshots?family={family}&ids={requested}",
                                     headers={"Authorization":"Bearer receiver-read"})
                        response=conn.getresponse()
                        self.assertEqual(response.status,200)
                        result=json.loads(response.read())["rows"]
                        self.assertEqual(len(result),expected)
                        if expected:
                            key,value={"router_snapshot":("cpu_load",16),"pppoe_card":("total",20),"olt":("status","online")}[family]
                            self.assertEqual(result[0][key],value)
                    finally:
                        conn.close()

    def test_session_page_publication_rejects_partial_and_conflicting_generations(self):
        expires=int(receiver.datetime.now(receiver.timezone.utc).timestamp()*1000)+100000
        manifest={"router":4,"generation":"11111111-1111-1111-1111-111111111111","expected":2,"expires_at":expires}
        def send(body):
            return self.post({**manifest,**body},path="/session-pages")
        def read(offset, token="reader"):
            conn=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
            try:
                conn.request("GET","/session-pages?router=4&generation="+manifest["generation"]+"&offset="+str(offset),
                             headers={"Authorization":"Bearer "+token})
                response=conn.getresponse()
                return response.status,json.loads(response.read())
            finally:
                conn.close()
        one={"name":"one","session_id":"s1","uptime_seconds":5}
        two={"name":"two","session_id":"s2","uptime_seconds":10}
        with patch.dict(os.environ,{"COLLECTOR_QUERY_TOKEN":"reader"}):
            self.assertEqual(send({"op":"page","offset":1,"rows":[two]})[0],409)
            self.assertEqual(send({"op":"page","offset":0,"rows":[one]})[0],200)
            self.assertTrue(send({"op":"page","offset":0,"rows":[one]})[1]["duplicate"])
            self.assertEqual(send({"op":"page","offset":0,"rows":[two]})[0],409)
            self.assertEqual(send({"op":"publish"})[0],409)
            self.assertEqual(send({"op":"project"})[0],409)
            self.assertEqual(read(0)[0],404)
            membership={"router":4,"generation":manifest["generation"],"names":["one","one","TWO","missing"]}
            self.assertEqual(self.post(membership,token="reader",path="/session-membership")[0],404)
            self.assertEqual(send({"op":"page","offset":1,"rows":[two]})[0],200)
            self.assertEqual(send({"op":"project"}),(200,{"ack":True,"rows":[one,two]}))
            self.assertEqual(read(0)[0],404,"projection does not publish the generation")
            self.assertEqual(send({"op":"publish"})[0],200)
            self.assertEqual(send({"op":"publish"})[0],200)
            self.assertEqual(read(1),(200,{"rows":[two],"next_offset":2,"total":2}))
            self.assertEqual(read(0,receiver.TOKEN)[0],401)
            self.assertEqual(self.post(membership,path="/session-membership")[0],401)
            self.assertEqual(self.post(membership,token="reader",path="/session-membership"),(200,{"online":1}))
            conn=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
            try:
                conn.request("GET","/session-identity?router=4&generation="+manifest["generation"]+
                             "&username=ONE&session_id=s1",headers={"Authorization":"Bearer reader"})
                reply=conn.getresponse()
                self.assertEqual(reply.status,200)
                self.assertEqual(json.loads(reply.read()),{"match":{"session_id":"s1","uptime_seconds":5}})
            finally:
                conn.close()


    def test_receiver_customer_projection_tracks_incarnation_and_rejects_stale_publish(self):
        expires = int(receiver.datetime.now(receiver.timezone.utc).timestamp() * 1000) + 100000
        customers = [{"id":1,"username":" alice "},{"id":2,"username":"bob"},
                     {"id":3,"username":"duplicate"},{"id":4,"username":"DUPLICATE"}]

        def publish(generation_number, uptime, status=200):
            manifest = {"router":4,"generation":f"11111111-1111-1111-1111-{generation_number:012d}",
                        "expected":2,"expires_at":expires+generation_number}
            rows = [{"name":"ALICE","session_id":"a1","uptime_seconds":uptime},
                    {"name":"duplicate","session_id":"d1","uptime_seconds":30}]
            self.assertEqual(self.post({**manifest,"op":"page","offset":0,"rows":rows},path="/session-pages")[0],200)
            self.assertEqual(self.post({**manifest,"op":"publish","customers":customers},path="/session-pages")[0],status)

        def projection():
            with closing(receiver.connect_telemetry()) as db:
                return db.execute("""SELECT customer,state,session_id,uptime_seconds,incarnation
                    FROM receiver_customer_sessions WHERE router=4 ORDER BY customer""").fetchall()

        publish(1,60)
        initial = projection()
        evidence = {"router":4,"generation":"11111111-1111-1111-1111-000000000001","customers":[1,2]}
        with patch.dict(os.environ, {"COLLECTOR_QUERY_TOKEN":"reader"}):
            self.assertEqual(self.post(evidence,path="/customer-sessions")[0],401)
            status, result = self.post(evidence,token="reader",path="/customer-sessions")
            self.assertEqual(status,200)
            self.assertEqual([row["customer"] for row in result["rows"]],[1])
            status,presence=self.post([[4,evidence["generation"]]],token="reader",path="/customer-presence")
            self.assertEqual(status,200)
            self.assertEqual([row[:4] for row in presence["rows"]],[[1,4,"alice","online"],[2,4,"bob","offline"]])
            self.assertEqual(self.post([[4,evidence["generation"]]],path="/customer-presence")[0],401)
            claim = {**evidence,"customers":[1],"request":"22222222-2222-2222-2222-222222222222",
                     "session_id":"a1","incarnation":initial[0][4]}
            self.assertEqual(self.post(claim,token="reader",path="/customer-session-claim")[0],401)
            self.assertEqual(self.post(claim,path="/customer-session-claim")[1],result)
            self.assertEqual(self.post(claim,path="/customer-session-claim"),(200,{"rows":[]}))
        self.assertEqual([row[:4] for row in initial], [
            (1,"online","a1",60),(2,"offline",None,None),
            (3,"unknown",None,None),(4,"unknown",None,None),
        ])
        self.assertTrue(initial[0][4])
        publish(3,75)
        self.assertEqual(projection()[0][4],initial[0][4])
        publish(2,90,status=409)
        self.assertEqual(projection()[0][3],75)
        publish(4,3)
        self.assertNotEqual(projection()[0][4],initial[0][4])

    def test_backup_preserves_sqlite_telemetry_with_open_wal(self):
        spec = importlib.util.spec_from_file_location("receiver_backup", Path(__file__).parent / "app/backup.py")
        backup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(backup)
        raw = {"family":"ping","source":"router:1","event_id":"backup-fixture","payload":{"packet_loss":4}}
        with closing(receiver.connect_telemetry()):
            receiver.store_telemetry(raw)
            destination=Path(self.temp.name)/"replica-bootstrap.db"
            backup.backup_file(Path(receiver.DB+".telemetry"),destination)
            with closing(sqlite3.connect(destination)) as db:
                self.assertEqual(db.execute("SELECT event_id FROM telemetry").fetchall(),[("backup-fixture",)])
            if os.name!="nt":
                self.assertEqual(destination.stat().st_mode & 0o777,0o600)

    def test_history_snapshot_refresh_serves_backups_and_rejects_writes(self):
        spec = importlib.util.spec_from_file_location("receiver_backup", Path(__file__).parent / "app/backup.py")
        backup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(backup)
        primary = Path(receiver.DB + ".telemetry")
        replica = Path(self.temp.name) / "history-replica.db"

        def store(event_id):
            receiver.store_telemetry({"family": "ping", "source": "router:1", "event_id": event_id,
                                      "payload": {"packet_loss": 4}})

        def list_events():
            with patch.object(receiver, "HISTORY_SNAPSHOT", str(replica)):
                conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
                try:
                    conn.request("GET", "/telemetry?family=ping", headers={"Authorization": "Bearer reader"})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    return {row["event_id"] for row in json.loads(response.read())["rows"]}
                finally:
                    conn.close()

        with patch.dict(os.environ, {"COLLECTOR_QUERY_TOKEN": "reader"}):
            store("seed")
            backup.backup_file(primary, replica)
            store("new")
            self.assertEqual(list_events(), {"seed"})
            with patch.object(receiver, "HISTORY_SNAPSHOT", str(replica)):
                self.assertEqual(self.post({}, path="/telemetry"), (503, {"error": "read_only_receiver"}))
            backup.backup_file(primary, replica)
            self.assertEqual(list_events(), {"seed", "new"})
            self.assertFalse(replica.with_name(replica.name + "-wal").exists())

    def test_snapshot_transfer_authenticates_and_keeps_last_good_backup(self):
        spec = importlib.util.spec_from_file_location("receiver_backup", Path(__file__).parent / "app/backup.py")
        backup = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(backup)
        primary = Path(receiver.DB + ".telemetry")
        export = Path(self.temp.name) / "history-export.db"
        replica = Path(self.temp.name) / "history-replica.db"
        token = "s" * 40
        url = "https://primary.example.test/history-snapshot"

        def loopback(request, timeout):
            return urlopen(Request(f"http://127.0.0.1:{self.server.server_port}/history-snapshot",
                                   headers=request.headers), timeout=timeout)

        with patch.dict(os.environ, {"COLLECTOR_HISTORY_EXPORT_FILE": str(export),
                                    "COLLECTOR_HISTORY_SNAPSHOT_TOKEN": token}):
            receiver.store_telemetry({"family": "ping", "source": "router:1", "event_id": "transferred",
                                      "payload": {"packet_loss": 4}})
            backup.backup_file(primary, export)
            with self.assertRaises(HTTPError) as rejected:
                backup.refresh_snapshot(url, "x" * 40, replica, loopback)
            self.assertEqual(rejected.exception.code, 401)
            rejected.exception.close()
            self.assertFalse(replica.exists())
            backup.refresh_snapshot(url, token, replica, loopback)
            self.assertEqual(replica.read_bytes(), export.read_bytes())

            def broken(_request, timeout):
                data = io.BytesIO(b"truncated")
                data.headers = Message()
                data.headers["Content-Length"] = "200"
                return data

            with self.assertRaises(ValueError):
                backup.refresh_snapshot(url, token, replica, broken)
            self.assertEqual(replica.read_bytes(), export.read_bytes())

    def test_standby_acknowledges_queue_then_replays_without_duplicate_primary_writes(self):
        queue = str(Path(self.temp.name) / "standby-queue.db")
        event = {"family": "ping", "source": "router:1", "event_id": "queued",
                 "payload": {"packet_loss": 4}}
        with patch.object(receiver, "INGEST_QUEUE", queue):
            with patch.object(receiver, "HISTORY_SNAPSHOT", "unused-snapshot"):
                self.assertEqual(self.post(event, path="/telemetry"), (200, {"ack": True, "event_id": "queued", "duplicate": False}))
                self.assertTrue(self.post(event, path="/telemetry")[1]["duplicate"])
                self.assertEqual(self.post({**event, "payload": {}}, path="/telemetry")[0], 409)
            self.assertFalse(receiver.replay_pending(lambda *_: False))
            store = lambda _id, body: self.post(body, path="/telemetry")[1].get("ack")
            self.assertTrue(store("queued", json.dumps(event).encode()))
            self.assertTrue(receiver.replay_pending(store))
            with closing(receiver.connect_ingest_queue()) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM pending").fetchone(), (0,))
            with closing(receiver.connect_telemetry()) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM telemetry WHERE event_id='queued'").fetchone(), (1,))

    def rows(self):
        with closing(sqlite3.connect(receiver.DB)) as db:
            return db.execute("SELECT event_id,source,payload FROM events ORDER BY event_id").fetchall()

    def test_commit_and_identical_retry_are_durable_and_idempotent(self):
        event = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0, "port": 1}}
        status, ack = self.post(event)
        self.assertEqual(status, 200)
        self.assertEqual(ack, {"ack": True, "event_id": "record-1", "duplicate": False})
        # Reopen the DB independently after HTTP ACK: one committed immutable row.
        self.assertEqual(len(self.rows()), 1)
        reordered = b'{"payload":{"port":1,"loss":0},"source":"lan-a","event_id":"record-1"}'
        status, ack = self.post(reordered)
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])
        self.assertEqual(len(self.rows()), 1)

    def test_conflicting_source_or_payload_is_not_acknowledged_or_overwritten(self):
        original = {"event_id": "record-1", "source": "lan-a", "payload": {"loss": 0}}
        self.assertEqual(self.post(original)[0], 200)
        for conflict in [{**original, "source": "lan-b"}, {**original, "payload": {"loss": 100}}]:
            status, ack = self.post(conflict)
            self.assertEqual(status, 409)
            self.assertEqual(ack, {"ack": False, "error": "event_id_conflict"})
        self.assertEqual(json.loads(self.rows()[0][2]), original)

    def test_legacy_unsorted_record_is_an_identical_duplicate(self):
        # Earlier receiver versions stored keys in incoming order.
        with receiver.connect() as db:
            db.execute("INSERT INTO events VALUES(?,?,?,?)", (
                "legacy-1", "lan-a", '{"source":"lan-a","event_id":"legacy-1","payload":{"b":2,"a":1}}',
                "2026-11-21T00:00:00+00:00",
            ))
        db.close()
        status, ack = self.post({"event_id": "legacy-1", "source": "lan-a", "payload": {"a": 1, "b": 2}})
        self.assertEqual(status, 200)
        self.assertTrue(ack["duplicate"])

    def test_concurrent_conflicting_events_have_one_winner(self):
        events = [{"event_id": "race-1", "source": "lan-a", "payload": {"value": value}} for value in [1, 2]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            replies = list(executor.map(self.post, events))
        self.assertEqual(sorted(status for status, _ in replies), [200, 409])
        self.assertEqual(len(self.rows()), 1)
        winner = next(event for event, (status, _) in zip(events, replies) if status == 200)
        self.assertEqual(json.loads(self.rows()[0][2]), winner)

    def test_unauthorized_invalid_and_oversize_requests_are_not_stored(self):
        event = {"event_id": "record-1", "source": "lan-a"}
        self.assertEqual(self.post(event, token="wrong-test-token")[0], 401)
        for invalid in [b"[]", b"null", b"\xff", b'{"event_id":"a","event_id":"b","source":"lan-a"}',
                        b'{"event_id":"a","source":"lan-a","payload":NaN}', b'{"source":"lan-a"}']:
            self.assertEqual(self.post(invalid)[0], 400)
        # Oversize bodies are rejected from headers; do not keep uploading after
        # the receiver closes the connection (which can race into BrokenPipe).
        self.assertEqual(self.post(b"", declared_length=receiver.MAX_BODY + 1)[0], 413)
        self.assertEqual(self.rows(), [])

    def test_storage_failure_never_returns_ack(self):
        receiver.DB = str(Path(self.temp.name) / "missing-directory" / "receiver.db")
        status, body = self.post({"event_id": "record-1", "source": "lan-a"})
        self.assertEqual(status, 503)
        self.assertFalse(body.get("ack", False))


if __name__ == "__main__":
    unittest.main()
