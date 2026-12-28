import datetime as dt
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from contextlib import closing
spec=importlib.util.spec_from_file_location("adapter",Path(__file__).with_name("oracle-log-readonly-adapter.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
class AdapterTest(unittest.TestCase):
    def test_existing_receiver_read_only_and_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":0,"public_ip":"203.0.113.1","public_port":60000,"protocol":"tcp","mapping_started_at":now}
            event={"event_id":"event1","source":"source-a","event_type":"nat_mapping_batch","timestamp":now,"records":[record]}
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                db.executemany("INSERT INTO events VALUES(?,?,?,?)",[
                    ("event1","source-a",json.dumps(event),now),
                    ("event2","source-a",json.dumps({"event_id":"event2","source":"source-a","raw":"unsupported"}),now),
                    ("event3","source-b",json.dumps({**event,"event_id":"event3","source":"source-b"}),now),
                    ("event4","source-a",json.dumps({**event,"event_id":"event4"}),now)])
                db.commit()
            before=path.read_bytes()
            with closing(a.open_receiver(path)) as db:
                with self.assertRaises(sqlite3.OperationalError):db.execute("DELETE FROM events")
                view=a.examine(db,"source-a",0,100)
                self.assertEqual((view["eligible"],view["unsupported"],view["examined"]),(2,1,3))
                with closing(a.forwarder.open_spool(Path(tmp)/"spool.db",1,"source-a")) as spool:
                    staged=a.examine(db,"source-a",0,100,spool,"source-a")
                    self.assertEqual((staged["staged"],staged["blocked_at"],staged["last_rowid"]),(1,2,1))
                    again=a.examine(db,"source-a",0,100,spool,"source-a")
                    self.assertEqual(again["duplicate"],1)
                    self.assertEqual(spool.execute("SELECT COUNT(*) FROM spool").fetchone()[0],1)
            self.assertEqual(path.read_bytes(),before)
    def test_checkpointed_sync_outage_restart_and_source_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            spool_path=Path(tmp)/"sync.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1",
                    "public_port":60000,"protocol":"tcp","mapping_started_at":now}
            def add(db,eid,source="source-a",bad=False):
                event={"event_id":eid,"source":source,"event_type":"nat_mapping_batch",
                       "timestamp":now,"records":[record]}
                if bad:event["raw"]="unsupported"
                db.execute("INSERT INTO events VALUES(?,?,?,?)",(eid,source,json.dumps(event),now))
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                add(db,"event1");add(db,"other","source-b");add(db,"event2")
                db.commit()
            before=path.read_bytes()
            calls=[]
            def fail(*args):
                calls.append(args[2]);return 503,{}
            def ack(*args):
                calls.append(args[2]);return 200,{"success":True,"accepted":1,"event_type":"nat_mapping_batch"}
            token="a"*64
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(spool_path,1,"source-a")) as spool:
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"source-a","source-a",2,1)
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"source-a","other",1,1)
                self.assertIsNone(spool.execute("SELECT 1 FROM sqlite_master WHERE name='oracle_sync_checkpoint'").fetchone())
                staged=a.sync_once(db,spool,"source-a","source-a",1,1,send=lambda *_:self.fail("Unexpected network"))
                self.assertEqual((staged["staged"],staged["pending_batches"],staged["delivery_attempted"]),(1,1,False))
                outage=a.sync_once(db,spool,"source-a","source-a",1,100,True,token,
                                   send=fail,pause=lambda _:None)
                self.assertEqual((outage["last_rowid"],outage["staged"],outage["pending_batches"],outage["acked_batches"]),(3,1,2,0))
                self.assertEqual(len(calls),3)
                self.assertEqual(len(set(calls)),1)
            self.assertEqual(path.read_bytes(),before)
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(spool_path,1,"source-a")) as spool:
                resumed=a.sync_once(db,spool,"source-a","source-a",1,100,True,token,send=ack,pause=lambda _:None)
                self.assertEqual((resumed["examined"],resumed["acked_batches"],resumed["pending_batches"]),(0,2,0))
                self.assertEqual(calls[0],calls[3])
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"source-b","source-a",1,100)
            self.assertEqual(path.read_bytes(),before)
            with closing(sqlite3.connect(path)) as db:
                add(db,"bad",bad=True);add(db,"event3");db.commit()
            before=path.read_bytes()
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(spool_path,1,"source-a")) as spool:
                blocked=a.sync_once(db,spool,"source-a","source-a",1,100)
                self.assertEqual((blocked["blocked_at"],blocked["last_rowid"],blocked["staged"]),(4,3,0))
                self.assertEqual(spool.execute("SELECT last_rowid FROM oracle_sync_checkpoint").fetchone()[0],3)
            self.assertEqual(path.read_bytes(),before)
            # A changed/deleted checkpoint anchor cannot silently skip records.
            with closing(sqlite3.connect(path)) as db:
                db.execute("DELETE FROM events WHERE event_id='event2'");db.commit()
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(spool_path,1,"source-a")) as spool:
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"source-a","source-a",1,100)
    def test_blocked_row_retains_pending_and_rejects_bypass_or_replacement(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            queue=Path(tmp)/"sync.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1",
                    "public_port":60000,"protocol":"tcp","mapping_started_at":now}
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                event={"event_id":"e1","source":"s","event_type":"nat_mapping_batch","timestamp":now,"records":[record]}
                db.execute("INSERT INTO events VALUES(?,?,?,?)",("e1","s",json.dumps(event),now))
                db.execute("INSERT INTO events VALUES(?,?,?,?)",("e2","s",json.dumps({"event_id":"e2","source":"s"}),now))
                db.commit()
            before=path.read_bytes()
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(queue,1,"s")) as spool:
                out=a.sync_once(db,spool,"s","s",1,100,True,"a"*64,send=lambda *_:self.fail("Blocked row must not send"))
                self.assertEqual((out["staged"],out["blocked_at"],out["pending_batches"],out["delivery_attempted"]),(1,2,1,False))
            argv=["forwarder","--spool",str(queue),"--router-id","1","--source","s"]
            for cmd in (["enqueue"],["drain","--enable-send"]):
                with patch.object(a.forwarder.sys,"argv",argv+cmd):
                    with self.assertRaises(ValueError):a.forwarder.main()
            self.assertEqual(path.read_bytes(),before)
            # Replacement with the same bytes but a different file identity
            # must still require reconciliation.
            replacement=Path(tmp)/"replacement.db"
            replacement.write_bytes(before)
            replacement.replace(path)
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(queue,1,"s")) as spool:
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"s","s",1,100,True,"a"*64,send=lambda *_:self.fail("Replacement must not send"))
                self.assertEqual(spool.execute("SELECT COUNT(*) FROM spool WHERE state='pending'").fetchone()[0],1)
    def test_checkpoint_refuses_unbound_existing_spool(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                db.commit()
            with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(Path(tmp)/"spool.db",1,"fixture")) as spool:
                with spool:
                    spool.execute("INSERT INTO spool(event_id,payload,digest,record_count) VALUES('existing','{}','digest',1)")
                with self.assertRaises(ValueError):
                    a.sync_once(db,spool,"source-a","fixture",1,100)
                self.assertEqual(spool.execute("SELECT COUNT(*) FROM spool").fetchone()[0],1)
    def test_full_pending_queue_can_drain_without_cursor_skip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1",
                    "public_port":60000,"protocol":"tcp","mapping_started_at":now}
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                for eid in ("e1","e2"):
                    event={"event_id":eid,"source":"s","event_type":"nat_mapping_batch","timestamp":now,"records":[record]}
                    db.execute("INSERT INTO events VALUES(?,?,?,?)",(eid,"s",json.dumps(event),now))
                db.commit()
            with patch.object(a.forwarder,"MAX_PENDING",1):
                with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(Path(tmp)/"spool.db",1,"s")) as spool:
                    stage=a.sync_once(db,spool,"s","s",1,100)
                    self.assertEqual((stage["staged"],stage["last_rowid"],stage["pending_batches"]),(1,1,1))
                    self.assertTrue(stage["capacity"]["pending_limit_reached"])
                    self.assertFalse(stage["capacity"]["ledger_limit_reached"])
                    self.assertEqual(stage["capacity"]["pending_slots"],0)
                    def ack(*_):
                        return 200,{"success":True,"accepted":1,"event_type":"nat_mapping_batch"}
                    drained=a.sync_once(db,spool,"s","s",1,100,True,"a"*64,send=ack,pause=lambda _:None)
                    self.assertTrue(drained["capacity_limited"])
                    self.assertEqual((drained["staged"],drained["last_rowid"],drained["acked_batches"],drained["pending_batches"]),(0,1,1,0))
                    self.assertFalse(drained["capacity"]["pending_limit_reached"])
                    self.assertEqual(drained["capacity"]["pending_slots"],1)
                    resumed=a.sync_once(db,spool,"s","s",1,100,True,"a"*64,send=ack,pause=lambda _:None)
                    self.assertEqual((resumed["staged"],resumed["last_rowid"],resumed["acked_batches"]),(1,2,1))
    def test_acknowledged_ledger_exhaustion_is_visible_and_survives_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"receiver.db"
            queue=Path(tmp)/"sync.db"
            now=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds")
            record={"private_ip":"10.0.0.1","private_port":1,"public_ip":"203.0.113.1",
                    "public_port":60000,"protocol":"tcp","mapping_started_at":now}
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE events(event_id TEXT PRIMARY KEY,source TEXT NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL)")
                for eid in ("e1","e2","e3"):
                    event={"event_id":eid,"source":"s","event_type":"nat_mapping_batch",
                           "timestamp":now,"records":[record]}
                    db.execute("INSERT INTO events VALUES(?,?,?,?)",(eid,"s",json.dumps(event),now))
                db.commit()
            before=path.read_bytes()
            sent=[]
            def ack(*args):
                sent.append(args[2])
                return 200,{"success":True,"accepted":1,"event_type":"nat_mapping_batch"}
            with patch.object(a.forwarder,"MAX_ROWS",2), patch.object(a.forwarder,"MAX_PENDING",10):
                with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(queue,1,"s")) as spool:
                    first=a.sync_once(db,spool,"s","s",1,100,True,"a"*64,send=ack,pause=lambda _:None)
                    self.assertEqual((first["last_rowid"],first["staged"],first["acked_batches"],first["pending_batches"]),(2,2,2,0))
                    self.assertEqual(len(sent),2)
                    self.assertTrue(first["capacity_limited"])
                    self.assertEqual(first["capacity"],{
                        "unacked_batches":0,"pending_limit":10,"pending_slots":10,
                        "ledger_rows":2,"ledger_limit":2,"ledger_slots":0,
                        "pending_limit_reached":False,"ledger_limit_reached":True})
                    ledger=spool.execute("SELECT event_id,digest,state FROM spool ORDER BY rowid").fetchall()
                    self.assertEqual(len(ledger),2)
                    self.assertTrue(all(row[1] and row[2]=="acked" for row in ledger))
                with closing(a.open_receiver(path)) as db, closing(a.forwarder.open_spool(queue,1,"s")) as spool:
                    resumed=a.sync_once(db,spool,"s","s",1,100,True,"a"*64,
                                        send=lambda *_:self.fail("Full acknowledged ledger must not send unstaged rows"))
                    self.assertEqual((resumed["examined"],resumed["staged"],resumed["acked_batches"],resumed["last_rowid"]),(0,0,0,2))
                    self.assertTrue(resumed["capacity_limited"])
                    self.assertEqual(resumed["capacity"],first["capacity"])
                    self.assertEqual(spool.execute("SELECT last_rowid FROM oracle_sync_checkpoint").fetchone()[0],2)
                    self.assertEqual(spool.execute("SELECT event_id,digest,state FROM spool ORDER BY rowid").fetchall(),ledger)
            self.assertEqual(path.read_bytes(),before)
if __name__=="__main__":unittest.main()
