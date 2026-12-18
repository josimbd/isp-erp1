"""The existing receiver over localhost, with independent synthetic task files."""
from contextlib import closing
import hashlib
import http.client
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

os.environ["COLLECTOR_TOKEN"] = "fixture-ingest-token-not-a-secret"
from app import receiver
from app.operations_tasks import OperationsTasks, Principal

INGEST = os.environ["COLLECTOR_TOKEN"]
READ = "fixture-ai-task-report-token-not-a-secret-001"
PATH = "/ai-operations/tasks"


class Handler(receiver.Handler):
    def log_message(self, message, *args):
        self.server.fixture_logs.append(message % args)


class TaskReportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.private = self.root/"private"
        self.private.mkdir(mode=0o700)
        self.database = self.private/"ops.db"
        self.config = {
            "COLLECTOR_AI_TASK_REPORT_DB": str(self.database),
            "COLLECTOR_AI_TASK_REPORT_TOKEN": READ,
            "COLLECTOR_AI_TASK_REPORT_TENANT": "scope-tenant",
            "COLLECTOR_AI_TASK_REPORT_INSTALLATION": "scope-installation",
        }
        self.addCleanup(patch.stopall)
        patch.object(receiver,"DB",str(self.root/"telemetry.db")).start()
        patch.dict(os.environ,self.config).start()
        now = time.time_ns()//1_000_000-180_000
        with closing(sqlite3.connect(self.database)) as db:
            ops = OperationsTasks(db,"scope-tenant","scope-installation",lambda:now)
            owner = Principal("scope-tenant","scope-installation","owner","raw-owner-name")
            worker = Principal("scope-tenant","scope-installation","worker","raw-worker-name")
            ops.submit(owner,"raw-task-reference-a","raw-request-a","backup_verify","backup",
                       ("raw-storage-id",),files=("source/private.py",),worker="raw-worker-name")
            ops.submit(owner,"raw-task-reference-b","raw-request-b","provider_receipt_review","storage",
                       ("raw-provider-id",),worker="other-worker")
            lease = ops.claim(worker,"raw-task-reference-a")
            ops.record_checkpoint(worker,lease,"receipt:raw-evidence-id")
        self.database.chmod(0o600)
        self.server = receiver.ThreadingHTTPServer(("127.0.0.1",0),Handler)
        self.server.fixture_logs = []
        self.thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def get(self, path=PATH, token=READ, method="GET", duplicate=False):
        with closing(http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=2)) as client:
            if duplicate:
                client.putrequest(method,path)
                client.putheader("Authorization","Bearer "+token)
                client.putheader("Authorization","Bearer "+token)
                client.endheaders()
            else:
                client.request(method,path,headers={"Authorization":"Bearer "+token} if token else {})
            response=client.getresponse()
            body=json.loads(response.read())
            scope=response.getheader("X-Collector-AI-Task-Scope")
            expected=hashlib.sha256(b"ai-task-report-v1\0scope-tenant\0scope-installation").hexdigest() if response.status==200 else None
            self.assertEqual(scope,expected)
            return response.status,body,response.getheader("Cache-Control")

    def test_optional_gate_and_credential_separation(self):
        os.environ.pop("COLLECTOR_AI_TASK_REPORT_DB")
        self.assertEqual(self.get()[0],404)
        os.environ.update(self.config)
        os.environ["COLLECTOR_QUERY_TOKEN"]=READ
        self.assertEqual(self.get()[0],404)
        del os.environ["COLLECTOR_QUERY_TOKEN"]
        self.assertEqual(self.get(token=INGEST)[0],401)
        self.assertEqual(self.get(token="")[0],401)
        self.assertEqual(self.get(duplicate=True)[0],401)
        with patch.object(receiver,"HISTORY_SNAPSHOT","read-only receiver"):
            self.assertEqual(self.get()[0],404)
        self.assertEqual(self.get(method="POST")[0],404)

    def test_redacted_projection_and_no_data_or_sidecar_writes(self):
        original_digest=hashlib.sha256(self.database.read_bytes()).digest()
        status,first,cache=self.get(PATH+"?limit=1")
        self.assertEqual((status,cache),(200,"no-store"))
        self.assertEqual(first["counts"]["queued"],1)
        self.assertEqual(first["counts"]["running"],1)
        self.assertEqual(first["total"],2)
        self.assertEqual(first["next_offset"],1)
        running,=first["items"]
        self.assertTrue(running["lease_expired"])
        self.assertEqual(running["state"],"running")
        self.assertRegex(running["worker_ref"],r"^worker-[a-f0-9]{24}$")
        self.assertRegex(running["task_ref"],r"^task-[a-f0-9]{24}$")
        self.assertEqual(self.get(PATH+"?limit=1")[1]["items"],first["items"])
        second=self.get(PATH+"?offset=1&limit=1")[1]
        self.assertIsNone(second["next_offset"])
        self.assertEqual(second["items"][0]["state"],"queued")
        combined=json.dumps([first,second])
        for secret in ("raw-", "source/private.py", "scope-tenant", "scope-installation","other-worker",READ):
            self.assertNotIn(secret,combined)
        self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(),original_digest)
        self.assertEqual([file.name for file in self.private.iterdir()],["ops.db"])

    def test_query_bound_and_redacted_log(self):
        for suffix in ("limit=51","offset=10001","offset=-1","limit=20&limit=1","random=customer-name","limit=","offset=1&limit=5&extra=x"):
            self.assertEqual(self.get(PATH+"?"+suffix)[0],400)
        self.assertNotIn("customer-name"," ".join(self.server.fixture_logs))

    def test_wrong_binding_symlink_and_untrusted_db_rejected(self):
        with patch.dict(os.environ,{"COLLECTOR_AI_TASK_REPORT_TENANT":"different"}):
            self.assertEqual(self.get()[0],503)
        alias = self.private/"alias.db"
        alias.symlink_to(self.database)
        with patch.dict(os.environ,{"COLLECTOR_AI_TASK_REPORT_DB":str(alias)}):
            self.assertEqual(self.get()[0],503)
        alias.unlink()
        os.link(self.database,alias)
        self.assertEqual(self.get()[0],503)
        alias.unlink()
        self.database.chmod(0o644)
        self.assertEqual(self.get()[0],503)
        self.database.chmod(0o600)
        self.private.chmod(0o755)
        self.assertEqual(self.get()[0],503)
        self.private.chmod(0o700)
        with patch.object(receiver,"DB",str(self.database)):
            self.assertEqual(self.get()[0],503)
        self.assertEqual(self.get()[0],200)

    def test_hot_or_unexpected_sidecar_is_never_recovered_on_read(self):
        journal=self.private/"ops.db-journal"
        journal.write_bytes(b"fixture must remain unchanged")
        self.assertEqual(self.get()[0],503)
        self.assertEqual(journal.read_bytes(),b"fixture must remain unchanged")


if __name__ == "__main__":
    unittest.main()
