import fcntl
import importlib.util
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
import uuid

source = Path(__file__).resolve().parent / "mikrotik" / "collector-activity-ledger.py"
spec = importlib.util.spec_from_file_location("collector_activity_ledger", source)
ledger = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = ledger
spec.loader.exec_module(ledger)


def fixture(action="host-action", outcome="completed"):
    return dict(event_id=str(uuid.uuid4()), task_id=str(uuid.uuid4()), action=action, outcome=outcome)


class ActivityLedgerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.directory = self.base/"ledger"
        self.directory.mkdir(mode=0o700)
        self.database = self.directory/ledger.DB_NAME
        self.key_path = self.base/"key"
        self.key_path.write_bytes(os.urandom(32))
        self.key_path.chmod(0o600)
        self.key = os.open(self.key_path, os.O_NOFOLLOW | os.O_RDONLY)
        self.addCleanup(os.close, self.key)
        self.fd = os.open(self.directory, os.O_NOFOLLOW | os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)

    def initialize(self):
        return ledger.initialize_ledger(self.fd,self.key)

    def append(self,event):
        return ledger.append_receipt(self.fd,self.key,event)

    def verify(self, prior=None):
        return ledger.verify_receipts(self.fd,self.key,prior)

    def test_immutable_transactions_and_idempotent_replays(self):
        genesis = self.initialize()
        with self.assertRaises(FileExistsError):
            self.initialize()
        first = fixture()
        one = self.append(first)
        self.assertEqual(self.append(first),one)
        with self.assertRaises(ValueError):
            self.append({**first,"outcome":"failed"})
        two = self.append(fixture("recovery-drill","held"))
        self.assertEqual(two.sequence,2)
        self.assertEqual(self.verify(genesis),two)
        self.assertEqual(self.verify(one),two)
        with sqlite3.connect(self.database) as db:
            for sql in ("DELETE FROM receipts", "UPDATE receipts SET stamp_ns=0"):
                with self.assertRaisesRegex(sqlite3.IntegrityError,"immutable"):
                    db.execute(sql)

    def test_structured_filters_and_uninitialized_refusal(self):
        with self.assertRaises(FileNotFoundError):
            self.append(fixture())
        with self.assertRaises(FileNotFoundError):
            self.verify()
        genesis = self.initialize()
        for event in ({**fixture(),"text":"test customer info"},{**fixture(),"task_id":"x"*64},
                      {**fixture(),"action":"arbitrary command"},{**fixture(),"outcome":True},
                      fixture("host-action","started"),{**fixture(),"event_id":"00000000-0000-0000-0000-000000000000"}):
            with self.assertRaises(ValueError):
                self.append(event)
        self.assertEqual(self.verify(),genesis)

    def test_corrupted_receipt_or_missing_schema_is_detected(self):
        self.initialize()
        self.append(fixture())
        with sqlite3.connect(self.database) as db:
            db.execute("DROP TRIGGER receipts_no_update")
        with self.assertRaisesRegex(ledger.IntegrityError,"schema"):
            self.verify()
        with sqlite3.connect(self.database) as db:
            db.execute("UPDATE receipts SET stamp_ns=1")
            db.execute("CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts\n    BEGIN SELECT RAISE(ABORT,'receipt is immutable'); END")
        with self.assertRaisesRegex(ledger.IntegrityError,"chain"):
            self.verify()
        with self.assertRaises(ledger.IntegrityError):
            self.append(fixture())

    def test_trusted_checkpoint_detects_database_rollback(self):
        self.initialize()
        one = self.append(fixture())
        backup = self.database.read_bytes()
        two = self.append(fixture())
        self.database.write_bytes(backup)
        self.assertEqual(self.verify(),one)
        with self.assertRaisesRegex(ledger.IntegrityError,"checkpoint"):
            self.verify(two)

    def test_changed_key_and_directory_modes_fail_closed(self):
        self.initialize()
        self.key_path.write_bytes(os.urandom(32))
        with self.assertRaisesRegex(ledger.IntegrityError,"head"):
            self.verify()
        self.key_path.chmod(0o644)
        with self.assertRaises(PermissionError):
            self.verify()
        self.key_path.chmod(0o600)
        self.directory.chmod(0o755)
        with self.assertRaises(PermissionError):
            self.verify()

    def test_symlink_and_hardlink_do_not_escape(self):
        foreign = self.base/"outside"
        foreign.write_bytes(b"unchanged")
        foreign.chmod(0o600)
        self.database.symlink_to(foreign)
        with self.assertRaises(OSError):
            self.append(fixture())
        self.database.unlink()
        os.link(foreign,self.database)
        with self.assertRaises(PermissionError):
            self.append(fixture())
        self.assertEqual(foreign.read_bytes(),b"unchanged")

    def test_replay_foreign_seal_and_blocked_concurrent_writer(self):
        self.initialize()
        initial = self.verify()
        lock = os.open(self.directory, os.O_NOFOLLOW | os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.append(fixture())
        finally:
            os.close(lock)
        self.assertEqual(self.verify(),initial)
        with sqlite3.connect(self.database) as db:
            db.execute("UPDATE ledger_meta SET head=?",(b"X"*32,))
        with self.assertRaisesRegex(ledger.IntegrityError,"head"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
