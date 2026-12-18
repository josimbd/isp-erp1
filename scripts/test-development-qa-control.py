"""Synthetic Collector → Unix bridge → actual SQLite job controls."""
import hashlib
import io
import importlib.util
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts/development-qa"))
import control_bridge
import runner

spec = importlib.util.spec_from_file_location("fixture_collector", ROOT / "scripts/mikrotik/collector-node.py")
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)
SHA = "b" * 40
POLICY = {"development_qa_controls": True}


class Bridge(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.state = Path(temp.name)
        self.approval = self.state / "approved.json"
        self.catalog = {"feat/example": {"sha": SHA, "archive_sha256": hashlib.sha256(b"fixture").hexdigest()}}
        self.approval.write_text(json.dumps(self.catalog))
        self.db = runner.connect(self.state)
        self.addCleanup(self.db.close)

    def submit(self, operation, key=None):
        return control_bridge.dispatch(self.db, {"operation": operation, "id": key or str(uuid4()), "sha": SHA}, self.approval)

    def test_cancel_resume_retry_and_lost_ack(self):
        self.assertEqual(self.submit("qa-resume"), "blocked")
        self.assertEqual(self.submit("qa-start"), "queued")
        self.assertEqual(self.submit("qa-resume"), "queued")
        self.assertEqual(self.submit("qa-cancel"), "cancelled")
        self.assertEqual(self.submit("qa-resume"), "blocked")
        action = str(uuid4())
        self.assertEqual(self.submit("qa-retry", action), "queued")
        self.db.execute("UPDATE jobs SET status='failed'")
        self.assertEqual(self.submit("qa-retry", action), "queued")
        self.assertEqual(runner.attempts(self.db, SHA), 1)
        self.assertEqual(self.db.execute("SELECT status FROM jobs").fetchone()[0], "failed")
        self.assertEqual(self.submit("qa-start", action), "blocked")
        self.assertEqual(self.submit("qa-retry"), "queued")
        runner.claim(self.db, owned_worker=True)
        self.assertEqual(self.submit("qa-resume"), "blocked")  # existing recovery cap
        with patch.object(runner, "MAX_AUTO_RECOVERY_ATTEMPTS", 3):
            self.assertEqual(self.submit("qa-resume"), "worker_reconciliation_pending")
        self.assertEqual(self.submit("qa-cancel"), "cancel_requested")
        self.assertEqual(self.submit("qa-resume"), "blocked")

    def test_ambiguous_catalog_and_malformed_input(self):
        self.catalog["feat/other"] = self.catalog["feat/example"]
        self.approval.write_text(json.dumps(self.catalog))
        self.assertEqual(self.submit("qa-start"), "blocked")
        self.assertEqual(control_bridge.dispatch(self.db, {"id": "", "sha": SHA, "operation": []}, self.approval), "blocked")
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 0)

    def test_framed_collector_bridge_and_real_db(self):
        class Connection:
            reply = b""
            def settimeout(self, time): pass
            def connect(self, path): self.path=path
            def sendall(self, raw):
                class Server:
                    def settimeout(self, time): pass
                    def makefile(self, mode): return io.BytesIO(raw)
                    def sendall(_, answer): self.reply=answer
                control_bridge.serve(Server(), self_state, approval)
            def makefile(self, mode): return io.BytesIO(self.reply)
            def __enter__(self): return self
            def __exit__(self, *args): pass
        self_state, approval = self.state, self.approval
        job = {"operation": "qa-start", "target": SHA, "id": str(uuid4())}
        with patch.object(node.socket, "socket", return_value=Connection()), patch.object(node, "qa_ready", return_value=True):
            self.assertEqual(node.execute(job, POLICY, self.state), (True, "qa_queued"))
            self.assertEqual(node.execute(job, POLICY, self.state), (True, "qa_queued"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs").fetchone()[0], 1)

    def test_literal_unix_socket_collector_integration(self):
        path = self.state / "qa.sock"
        try:
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        except PermissionError:
            self.skipTest("Executor does not permit AF_UNIX socket creation")
        with listener, patch.object(node, "QA_SOCKET", path):
            listener.bind(str(path))
            listener.listen()
            path.chmod(0o660)
            self.assertNotIn("qa-start", node.available({}))
            self.assertIn("qa-start", node.available(POLICY))
            job = {"operation": "qa-start", "target": SHA, "id": str(uuid4())}
            received = []
            def work():
                try:
                    with listener.accept()[0] as client:
                        control_bridge.serve(client, self.state, self.approval)
                except BaseException as exc:
                    received.append(exc)
            thread = threading.Thread(target=work, daemon=True)
            thread.start()
            self.assertEqual(node.execute(job, POLICY, self.state), (True, "qa_queued"))
            thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertEqual(received, [])
            self.assertEqual(self.db.execute("SELECT status FROM jobs").fetchone()[0], "queued")
            self.assertEqual(node.execute(job, {}, self.state), (False, "qa_unavailable"))


if __name__ == "__main__":
    unittest.main()
