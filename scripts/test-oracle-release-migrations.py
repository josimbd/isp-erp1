"""Exercise the installed D1 release boundary against local synthetic data."""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parent / "oracle-deploy/migrate.py"
spec = importlib.util.spec_from_file_location("release_migrations", path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
sha = "a" * 40
LIFECYCLE = "2026-12-08-expired-profile-lifecycle.sql"
APPROVAL = "2026-12-11-daily-collection-admin-approval.sql"
LEGACY_APPROVAL = """CREATE TRIGGER IF NOT EXISTS trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.received_by
BEGIN
  SELECT RAISE(ABORT, 'Payment receiver cannot approve or reject their own payment');
END;"""
CONTEXT_APPROVAL = """CREATE TRIGGER trg_payment_no_self_approval
BEFORE UPDATE OF payment_status, approved_by ON payments
WHEN NEW.payment_status IN ('completed','rejected')
 AND NEW.approved_by IS NOT NULL
 AND NEW.approved_by = NEW.received_by
 AND NOT EXISTS (
   SELECT 1 FROM daily_collection_review_context ctx, json_each(ctx.payment_ids) selected
   WHERE ctx.singleton=1 AND ctx.reviewer_id=NEW.approved_by AND selected.value=OLD.id
     AND OLD.payment_status='pending' AND NEW.payment_status='completed'
     AND OLD.approved_by IS NULL AND OLD.approved_at IS NULL
     AND OLD.entry_by=NEW.approved_by AND OLD.received_by=NEW.approved_by
     AND NEW.entry_by=OLD.entry_by AND NEW.received_by=OLD.received_by AND NEW.id=OLD.id
 )
BEGIN
 SELECT RAISE(ABORT, 'Payment receiver cannot approve or reject their own payment');
END;"""


class Database:
    def __init__(self):
        self.cx = sqlite3.connect(":memory:")
        self.cx.execute("PRAGMA foreign_keys=ON")
        for name in ("staff", "pops", "customers", "invoices", "payments", "branches", "erp_mikrotik_routers",
                     "mikrotik_agent_commands", "network_devices", "nms_splitters", "nms_olt_onus"):
            self.cx.execute(f"CREATE TABLE {name}(id INTEGER PRIMARY KEY)")
        for name in ("network_router_ping_samples", "network_traffic_samples", "network_router_link_events", "network_accounting_events"):
            self.cx.execute(f"CREATE TABLE {name}(router_id INTEGER, received_at TEXT)")
        self.cx.execute("CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY)")
        self.cx.execute("ALTER TABLE customers ADD COLUMN district TEXT")
        self.cx.execute("ALTER TABLE customers ADD COLUMN upazila TEXT")
        self.cx.execute("CREATE TABLE packages(id INTEGER PRIMARY KEY)")
        self.cx.execute("CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,description TEXT,status TEXT)")
        self.cx.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE)")
        nms=(release.scripts.parent/"migrations/0144_nms_runtime_schema.sql").read_text()
        self.cx.executescript(nms[nms.index("CREATE TABLE IF NOT EXISTS nms_alert_rules"):nms.index("CREATE TABLE IF NOT EXISTS nms_audit_logs")])
        self.cx.execute("INSERT INTO staff VALUES(1)")
        self.cx.executescript("""
            ALTER TABLE staff ADD COLUMN role TEXT DEFAULT 'admin';
            ALTER TABLE staff ADD COLUMN is_active INTEGER DEFAULT 1;
            ALTER TABLE payments ADD COLUMN customer_id INTEGER;
            ALTER TABLE payments ADD COLUMN invoice_id INTEGER;
            ALTER TABLE payments ADD COLUMN transaction_id TEXT;
            ALTER TABLE payments ADD COLUMN entry_by INTEGER;
            ALTER TABLE payments ADD COLUMN received_by INTEGER;
            ALTER TABLE payments ADD COLUMN payment_status TEXT;
            ALTER TABLE payments ADD COLUMN approved_by INTEGER;
            ALTER TABLE payments ADD COLUMN approved_at TEXT;
            CREATE TABLE payment_reference_registry(id INTEGER PRIMARY KEY,source_type TEXT,source_id TEXT,normalized_reference TEXT);
            CREATE TABLE unmatched_payments(id INTEGER PRIMARY KEY,transaction_reference TEXT,status TEXT,assigned_customer_id INTEGER,assigned_invoice_id INTEGER);
        """)
        self.cx.execute(LEGACY_APPROVAL)
        self.cx.execute("INSERT INTO customers(id) VALUES(37)")
        self.cx.execute("ALTER TABLE erp_mikrotik_routers ADD COLUMN updated_at TEXT")
        self.cx.execute("INSERT INTO erp_mikrotik_routers(id,updated_at) VALUES(5,'2026-12-01 10:15:30')")
        self.cx.execute("INSERT INTO mikrotik_agent_commands VALUES(11)")
        self.cx.execute("INSERT INTO nms_alert_rules(id,rule_type) VALUES(1,'device_down')")
        self.cx.execute("INSERT INTO nms_alert_events(id,rule_id,entity_kind,entity_key,severity,message) VALUES(51,1,'interface','uplink','warning','Fixture pre-existing alert')")
        self.cx.commit()
        self.cfg = {"d1_token": "fixture"}
        self.batches = 0
        self.failure = None

    def execute(self, sql, params=()):
        return self.cx.execute(sql, params)

    def call(self, method, endpoint, body=None):
        if (method, endpoint) == ("GET", ""):
            return {"uuid": release.database, "name": "isp-erp-db", "file_size": 65536}
        if (method, endpoint) == ("GET", "/time_travel/bookmark"):
            return {"bookmark": "fixture-bookmark"}
        assert (method, endpoint) == ("POST", "/query")
        self.batches += 1
        if self.failure == "denied":
            raise release.ApiRejected()
        with self.cx:
            self.cx.execute("BEGIN")
            for index, item in enumerate(body["batch"]):
                self.cx.execute(item["sql"])
                if self.failure == "rollback" and index == 4:
                    raise RuntimeError("interrupted batch")
                if self.failure == "rollback-lifecycle" and item["sql"].startswith("CREATE TABLE IF NOT EXISTS customer_expired_profile_leases"):
                    raise RuntimeError("interrupted lifecycle batch")
        if self.failure == "lost":
            raise TimeoutError()
        return [{"success": True} for _ in body["batch"]]


class MigrationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.db = Database()
        self.addCleanup(self.db.cx.close)
        self.revision = self.enter(patch.object(release, "check_revision"))
        self.backup = self.enter(patch.object(release, "backup", return_value="fixture-archive"))

    def enter(self, context):
        value = context.start()
        self.addCleanup(context.stop)
        return value

    def run_release(self):
        release.migrate(self.db, self.state, self.state, sha)

    def test_apply_and_repeat(self):
        self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertEqual(self.backup.call_count, 1)
        self.assertEqual([r[0] for r in self.db.execute("SELECT name FROM d1_migrations ORDER BY id")], list(release.planner.RELEASE))
        self.assertEqual(self.db.execute("SELECT id FROM customers").fetchall(), [(37,)])
        self.assertEqual(json.loads((self.state/"applied.json").read_text())["pre_ddl_bookmark"], "fixture-bookmark")

    def test_daily_collection_exact_prior_guards_preserve_payments(self):
        source=list(release.planner.statements(APPROVAL))
        for prior in ("original","context"):
            with self.subTest(prior=prior):
                db=Database()
                self.addCleanup(db.cx.close)
                db.cx.execute("INSERT INTO payments(id,customer_id,invoice_id,entry_by,received_by,payment_status) VALUES(91,37,3,1,1,'pending')")
                if prior=="context":
                    db.cx.execute(source[0])
                    db.cx.execute(source[1])
                    db.cx.execute(CONTEXT_APPROVAL)
                before=db.cx.execute("SELECT * FROM payments").fetchall()
                expected=source if prior=="original" else source[1:]
                self.assertEqual(release.planner.plan_daily_collection(db.cx,False),expected)
                for statement in release.planner.plan_statements(db.cx):
                    db.cx.execute(statement)
                self.assertEqual(release.planner.plan_statements(db.cx),[])
                self.assertEqual(db.cx.execute("SELECT * FROM payments").fetchall(),before)
                with self.assertRaises(sqlite3.IntegrityError):
                    db.cx.execute("UPDATE payments SET payment_status='completed',approved_by=1 WHERE id=91")
                db.cx.execute("INSERT INTO daily_collection_review_context VALUES(1,1,'[91]')")
                db.cx.execute("UPDATE payments SET payment_status='completed',approved_by=1 WHERE id=91")
                db.cx.execute("DELETE FROM daily_collection_review_context")
                self.assertEqual(db.cx.execute("SELECT payment_status FROM payments WHERE id=91").fetchone(),("completed",))
                self.assertEqual(release.planner.plan_statements(db.cx),[])

    def test_daily_collection_unknown_guard_or_active_context_holds_release(self):
        source=list(release.planner.statements(APPROVAL))
        self.db.cx.execute(source[1])
        self.db.cx.execute("CREATE TRIGGER trg_payment_no_self_approval BEFORE UPDATE ON payments BEGIN SELECT 1; END")
        with self.assertRaisesRegex(ValueError,"Existing object differs: trg_payment_no_self_approval"):
            self.run_release()
        self.db.cx.execute(source[1])
        self.db.cx.execute(LEGACY_APPROVAL)
        self.db.cx.execute(source[0])
        self.db.cx.execute("INSERT INTO daily_collection_review_context VALUES(1,1,'[91]')")
        with self.assertRaisesRegex(ValueError,"review context is not empty"):
            self.run_release()
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_backup_failure(self):
        self.backup.side_effect = ValueError("backup failed")
        with self.assertRaises(ValueError):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_moved_main(self):
        self.revision.side_effect = [None, ValueError("main moved")]
        with self.assertRaises(ValueError):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_schema_drift(self):
        self.db.execute("CREATE TABLE collector_hosts(id TEXT)")
        with self.assertRaisesRegex(ValueError, "differs"):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_ambiguous_failure_holds(self):
        self.db.failure = "rollback"
        with self.assertRaises(RuntimeError):
            self.run_release()
        self.assertEqual(self.db.execute("SELECT count(*) FROM d1_migrations").fetchone(), (0,))
        self.assertIsNone(self.db.execute("SELECT 1 FROM sqlite_schema WHERE name='staff_auth_session_records'").fetchone())
        with self.assertRaisesRegex(RuntimeError, "reconciliation"):
            self.run_release()
        self.assertEqual(self.db.batches, 1)

    def test_response_lost_after_commit(self):
        self.db.failure = "lost"
        with self.assertRaises(TimeoutError):
            self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertFalse((self.state/"submitting.json").exists())

    def test_permission_denial_avoids_repeated_exports(self):
        self.db.failure = "denied"
        for _ in range(2):
            with self.assertRaises(release.ApiRejected):
                self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertEqual(self.backup.call_count, 1)
        self.db.cfg["d1_token"] = "replacement"
        self.db.failure = None
        self.run_release()
        self.assertEqual(self.db.batches, 2)

    def test_exact_six_tables_and_four_indexes_preserve_existing_data(self):
        before={name:self.db.execute("SELECT * FROM "+name).fetchall() for name in
                ("customers","invoices","payments","staff","erp_mikrotik_routers","mikrotik_agent_commands","nms_alert_events")}
        tables={"network_config_backup_schedules","network_config_backup_schedule_runs","collector_host_alert_settings",
                "collector_host_alert_deliveries","mikrotik_agent_session_observations","mikrotik_agent_command_metadata"}
        indexes={"network_config_backup_schedule_due","nms_collector_host_open_alert","mikrotik_agent_kick_session_once",
                 "mikrotik_agent_operation_customer"}
        statements=[stmt for file in ("2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql") for stmt in release.planner.statements(file)]
        objects={release.planner.CREATE.match(stmt).group(2):stmt for stmt in statements}
        self.assertEqual(set(objects),tables|indexes)
        self.run_release()
        for name,source in objects.items():
            actual=self.db.execute("SELECT sql FROM sqlite_schema WHERE name=?",(name,)).fetchone()
            self.assertEqual(release.planner.norm(actual[0]),release.planner.norm(source),name)
        for name in tables:
            self.assertEqual(self.db.execute("SELECT count(*) FROM "+name).fetchone(),(0,),name)
        for name,rows in before.items():
            # Compare all the original columns even when the migration adds a column.
            select="id,updated_at" if name=="erp_mikrotik_routers" else "*"
            self.assertEqual(self.db.execute("SELECT "+select+" FROM "+name).fetchall(),rows,name)

    def test_router_clock_backfill_and_repeat(self):
        self.run_release()
        self.assertEqual(self.db.execute("SELECT connection_config_at,updated_at FROM erp_mikrotik_routers").fetchone(),("2026-12-01 10:15:30",)*2)
        self.db.execute("UPDATE erp_mikrotik_routers SET updated_at='later heartbeat'")
        self.run_release()
        self.assertEqual(self.db.execute("SELECT connection_config_at FROM erp_mikrotik_routers").fetchone(),("2026-12-01 10:15:30",))
        self.assertEqual(self.db.batches,1)

    def test_incompatible_router_clock_rejects_before_backup(self):
        self.db.execute("ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_config_at INTEGER")
        with self.assertRaisesRegex(ValueError,"clock definition differs"):
            self.run_release()
        self.backup.assert_not_called()

    def test_replay_preserves_populated_additions(self):
        self.run_release()
        self.db.cx.executescript("""
          INSERT INTO network_config_backup_schedules(tenant_id,family,device_id,interval_minutes,requested_by,authorized_ms,next_due_ms)
            VALUES('fixture','mikrotik',5,60,1,1,2);
          INSERT INTO network_config_backup_schedule_runs(id,tenant_id,family,device_id,schedule_revision,due_ms,claimed_ms,status)
            VALUES('run','fixture','mikrotik',5,1,1,1,'review');
          INSERT INTO collector_host_alert_settings(tenant_id,updated_by,authorized_ms) VALUES('fixture',1,1);
          INSERT INTO collector_host_alert_deliveries(alert_id,claimed_ms) VALUES(51,1);
          INSERT INTO mikrotik_agent_session_observations VALUES('fixture',5,37,'fixture-user','session','incarnation',5,1,1);
          INSERT INTO mikrotik_agent_command_metadata(command_id,tenant_id,request_id,kind,router_id,customer_id,username,control_version,caller_id,requested_by_staff_id,authorized_at_ms,expires_at_ms)
            VALUES(11,'fixture','request','caller_id',5,37,'fixture-user',0,'',1,1,2);
        """)
        snapshot="\n".join(self.db.cx.iterdump())
        self.run_release()
        self.assertEqual("\n".join(self.db.cx.iterdump()),snapshot)
        self.assertEqual(self.db.batches,1)
        self.assertEqual(self.backup.call_count,1)
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchone())
        self.assertEqual(self.db.execute("PRAGMA integrity_check").fetchall(),[("ok",)])

    def test_vpn_additions_upgrade_existing_bundle_and_preserve_enrollment(self):
        for filename in release.planner.RELEASE[:5]:
            for statement in release.planner.statements(filename):
                self.db.cx.execute(statement)
            self.db.cx.execute("INSERT INTO d1_migrations(name) VALUES(?)",(filename,))
        self.db.cx.commit()
        before=self.db.execute("SELECT * FROM customers").fetchall()
        self.run_release()
        self.assertEqual(self.db.batches,1)
        self.assertEqual(self.db.execute("SELECT * FROM customers").fetchall(),before)
        expected_tables={"vpn_nodes","vpn_node_port_claims","vpn_node_network_claims","vpn_node_enrollment_grants",
                         "vpn_node_authorities","vpn_node_diagnostics","vpn_node_defaults","vpn_node_host_reports"}
        actual_tables={r[0] for r in self.db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'vpn_%'")}
        self.assertEqual(actual_tables,expected_tables)
        self.db.cx.execute("INSERT INTO vpn_nodes(tenant_id,id,config_json,host_id,public_address,configuration_sha256,change_id,created_at_ms,updated_at_ms,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)",
                           ("tenant-fixture","node-a","{}","host-a","192.0.2.1","a"*64,"change-a",1,1,1))
        self.db.cx.execute("INSERT INTO vpn_node_authorities VALUES(?,?,?,?,?,?)",("tenant-fixture","public-cert","b"*64,"encrypted-test-key",100,1))
        self.db.cx.execute("INSERT INTO vpn_node_defaults VALUES(?,?,?,?)",("tenant-fixture","node-a",1,1))
        self.db.cx.execute("INSERT INTO vpn_node_host_reports VALUES(?,?,?,?,?,?,?)",("tenant-fixture","node-a","a"*64,"response-a",1,"nonce","{}"))
        self.db.cx.commit()
        snapshot="\n".join(self.db.cx.iterdump())
        self.run_release()
        self.assertEqual("\n".join(self.db.cx.iterdump()),snapshot)
        self.assertEqual(self.db.batches,1)
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchone())

    def test_vpn_conflicting_objects_hold_before_export(self):
        for name in ("vpn_nodes","vpn_node_enrollment_grants","vpn_node_authorities","vpn_node_host_reports"):
            with self.subTest(table=name):
                self.db.cx.execute("CREATE TABLE "+name+"(id TEXT)")
                with self.assertRaisesRegex(ValueError,"Existing object differs: "+name):
                    self.run_release()
                self.db.cx.execute("DROP TABLE "+name)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def install_before_lifecycle(self):
        self.assertEqual(release.planner.RELEASE[-1],LIFECYCLE)
        for filename in release.planner.RELEASE[:-1]:
            for statement in release.planner.statements(filename):
                self.db.cx.execute(statement)
            self.db.cx.execute("INSERT INTO d1_migrations(name) VALUES(?)",(filename,))
        self.db.cx.commit()

    def test_lifecycle_upgrade_adds_only_exact_objects_and_defaults_off(self):
        self.install_before_lifecycle()
        self.db.cx.execute("INSERT INTO invoices(id) VALUES(3)")
        self.db.cx.execute("INSERT INTO payments(id) VALUES(7)")
        self.db.cx.commit()
        original={r[0]:self.db.execute('SELECT * FROM "'+r[0]+'"').fetchall()
                  for r in self.db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name<>'d1_migrations'").fetchall()}
        before_objects={r[0] for r in self.db.execute("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")}
        self.run_release()
        expected={"billing_expired_profile_controls","customer_expired_profile_leases","customer_expired_profile_open",
                  "customer_expired_profile_reconcile","customer_expired_profile_identity_immutable",
                  "customer_expired_profile_history_retained","customer_expired_profile_state_guard"}
        after_objects={r[0] for r in self.db.execute("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")}
        self.assertEqual(after_objects-before_objects,expected)
        for table,rows in original.items():
            self.assertEqual(self.db.execute('SELECT * FROM "'+table+'"').fetchall(),rows,table)
        for table in ("billing_expired_profile_controls","customer_expired_profile_leases"):
            self.assertEqual(self.db.execute("SELECT count(*) FROM "+table).fetchone(),(0,))
        self.db.cx.execute("INSERT INTO billing_expired_profile_controls(tenant_id,router_id,profile_name,pool_name,updated_by_staff_id,updated_at_ms) VALUES('fixture',5,'expired','restricted',1,100)")
        self.assertEqual(self.db.execute("SELECT enabled FROM billing_expired_profile_controls").fetchone(),(0,))
        self.db.cx.execute("INSERT INTO customer_expired_profile_leases(id,tenant_id,customer_id,router_id,username,control_version,normal_profile,policy_revision,restricted_profile,pool_name,created_at_ms,updated_at_ms) VALUES('lease','fixture',37,5,'fixture-user',1,'normal',1,'expired','restricted',100,100)")
        self.db.cx.commit()
        snapshot="\n".join(self.db.cx.iterdump())
        self.run_release()
        self.assertEqual("\n".join(self.db.cx.iterdump()),snapshot)
        self.assertEqual(self.db.batches,1)
        self.assertEqual(self.backup.call_count,1)
        for sql,message in (
            ("UPDATE customer_expired_profile_leases SET username='other'","identity is immutable"),
            ("DELETE FROM customer_expired_profile_leases","Retain expired profile lifecycle history"),
            ("UPDATE customer_expired_profile_leases SET status='restored'","Invalid expired profile transition"),
        ):
            with self.subTest(sql=sql),self.assertRaisesRegex(sqlite3.IntegrityError,message):
                self.db.cx.execute(sql)
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchone())

    def test_lifecycle_interrupted_batch_preserves_old_bundle_and_holds_retry(self):
        self.install_before_lifecycle()
        snapshot="\n".join(self.db.cx.iterdump())
        self.db.failure="rollback-lifecycle"
        with self.assertRaisesRegex(RuntimeError,"interrupted lifecycle batch"):
            self.run_release()
        self.assertEqual("\n".join(self.db.cx.iterdump()),snapshot)
        self.assertEqual(self.db.batches,1)
        with self.assertRaisesRegex(RuntimeError,"reconciliation"):
            self.run_release()
        self.assertEqual(self.db.batches,1)

    def test_lifecycle_parent_keys_must_exist_and_be_canonical(self):
        for name in ("staff","customers","erp_mikrotik_routers","mikrotik_agent_commands"):
            with self.subTest(table=name):
                self.db.cx.execute("ALTER TABLE "+name+" RENAME TO fixture_saved_parent")
                with self.assertRaisesRegex(ValueError,"migration prerequisite: "+name):
                    release.planner.check_prerequisites(self.db,LIFECYCLE)
                self.db.cx.execute("CREATE TABLE "+name+"(id INTEGER)")
                with self.assertRaisesRegex(ValueError,"migration prerequisite: "+name):
                    release.planner.check_prerequisites(self.db,LIFECYCLE)
                self.db.cx.execute("DROP TABLE "+name)
                self.db.cx.execute("ALTER TABLE fixture_saved_parent RENAME TO "+name)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_lifecycle_conflicting_tables_and_receipt_guards_hold_release(self):
        self.install_before_lifecycle()
        for name in ("billing_expired_profile_controls","customer_expired_profile_leases"):
            with self.subTest(table=name):
                self.db.cx.execute("CREATE TABLE "+name+"(id TEXT)")
                with self.assertRaisesRegex(ValueError,"Existing object differs: "+name):
                    self.run_release()
                self.db.cx.execute("DROP TABLE "+name)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()
        self.run_release()
        for kind,name,sql in (
            ("INDEX","customer_expired_profile_open","CREATE INDEX customer_expired_profile_open ON customer_expired_profile_leases(customer_id)"),
            ("TRIGGER","customer_expired_profile_history_retained","CREATE TRIGGER customer_expired_profile_history_retained BEFORE DELETE ON customer_expired_profile_leases BEGIN SELECT 1; END"),
        ):
            with self.subTest(object=name):
                original=self.db.execute("SELECT sql FROM sqlite_schema WHERE name=?",(name,)).fetchone()[0]
                self.db.cx.execute("DROP "+kind+" "+name)
                self.db.cx.execute(sql)
                with self.assertRaisesRegex(ValueError,"Existing object differs: "+name):
                    self.run_release()
                self.db.cx.execute("DROP "+kind+" "+name)
                self.db.cx.execute(original)
        self.assertEqual(self.db.batches,1)
        self.assertEqual(self.backup.call_count,1)

    def test_new_table_conflicts_reject_without_submission(self):
        names=("network_config_backup_schedules","network_config_backup_schedule_runs","collector_host_alert_settings",
               "collector_host_alert_deliveries","mikrotik_agent_session_observations","mikrotik_agent_command_metadata")
        for name in names:
            with self.subTest(table=name):
                self.db.cx.execute("CREATE TABLE "+name+"(id TEXT)")
                with self.assertRaisesRegex(ValueError,"Existing object differs: "+name):
                    self.run_release()
                self.db.cx.execute("DROP TABLE "+name)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_new_index_conflicts_reject_without_resubmission(self):
        self.run_release()
        pairs=(("network_config_backup_schedule_due","network_config_backup_schedules","device_id"),
               ("nms_collector_host_open_alert","nms_alert_events","rule_id"),
               ("mikrotik_agent_kick_session_once","mikrotik_agent_command_metadata","command_id"),
               ("mikrotik_agent_operation_customer","mikrotik_agent_command_metadata","command_id"))
        source={release.planner.CREATE.match(stmt).group(2):stmt for file in ("2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql") for stmt in release.planner.statements(file)}
        for name,table,column in pairs:
            with self.subTest(index=name):
                self.db.cx.execute("DROP INDEX "+name)
                self.db.cx.execute("CREATE INDEX "+name+" ON "+table+"("+column+")")
                with self.assertRaisesRegex(ValueError,"Existing object differs: "+name):
                    self.run_release()
                self.db.cx.execute("DROP INDEX "+name)
                self.db.cx.execute(source[name])
        self.assertEqual(self.db.batches,1)

    def test_absent_prerequisites_reject_before_export(self):
        for name in ("staff","nms_alert_events","customers","erp_mikrotik_routers","mikrotik_agent_commands"):
            with self.subTest(table=name):
                self.db.cx.execute("ALTER TABLE "+name+" RENAME TO fixture_missing")
                with self.assertRaisesRegex(ValueError,"migration prerequisite: "+name):
                    self.run_release()
                self.db.cx.execute("ALTER TABLE fixture_missing RENAME TO "+name)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_incompatible_prerequisite_columns_or_primary_key_reject(self):
        self.db.cx.execute("ALTER TABLE nms_alert_events RENAME TO fixture_saved_alerts")
        for definition in ("id INTEGER PRIMARY KEY", "id TEXT,rule_id INTEGER,entity_kind TEXT,entity_key TEXT,resolved_at TEXT"):
            with self.subTest(definition=definition):
                self.db.cx.execute("CREATE TABLE nms_alert_events("+definition+")")
                with self.assertRaisesRegex(ValueError,"migration prerequisite: nms_alert_events"):
                    self.run_release()
                self.db.cx.execute("DROP TABLE nms_alert_events")
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_existing_unresolved_host_duplicates_hold_without_data_repair(self):
        for _ in range(2):
            self.db.cx.execute("INSERT INTO nms_alert_events(rule_id,entity_kind,entity_key,severity,message) VALUES(1,'collector_host','fixture-host','warning','Fixture duplicate')")
        self.db.cx.commit()
        before=self.db.execute("SELECT * FROM nms_alert_events ORDER BY id").fetchall()
        with self.assertRaisesRegex(ValueError,"Conflicting unresolved collector-host alerts"):
            self.run_release()
        self.assertEqual(self.db.execute("SELECT * FROM nms_alert_events ORDER BY id").fetchall(),before)
        self.assertEqual(self.db.batches,0)
        self.backup.assert_not_called()

    def test_resolved_and_nullable_alerts_keep_sqlite_unique_semantics(self):
        for _ in range(2):
            self.db.cx.execute("INSERT INTO nms_alert_events(rule_id,entity_kind,entity_key,severity,message,resolved_at) VALUES(1,'collector_host','old-host','warning','Fixture resolved','2026-01-01')")
            self.db.cx.execute("INSERT INTO nms_alert_events(rule_id,entity_kind,entity_key,severity,message) VALUES(NULL,'collector_host','nullable-host','warning','Fixture nullable')")
        self.db.cx.commit()
        self.run_release()
        self.assertEqual(self.db.execute("SELECT count(*) FROM nms_alert_events").fetchone(),(5,))

    def test_new_ledger_without_schema_is_rejected(self):
        for filename in release.planner.RELEASE[3:]:
            with self.subTest(file=filename):
                self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(filename,))
                with self.assertRaisesRegex(ValueError,"Ledger/schema mismatch for "+filename):
                    self.run_release()
                self.db.execute("DELETE FROM d1_migrations WHERE name=?",(filename,))
        self.assertEqual(self.db.batches,0)

    def test_reviewed_hashes_and_unreviewed_filename(self):
        expected={
            APPROVAL:"0575724191bca4f5137169137cfb331cc4b82dbd7276ac5a39c19a863259f5e0",
            "2026-12-06-unified-configuration.sql":"73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a",
            "2026-12-02-collector-automation.sql":"f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea",
            "2026-12-02-mikrotik-agent-operations.sql":"692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd",
            "2026-12-03-vpn-node-registry.sql":"1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a",
            "2026-12-03-vpn-node-authorities.sql":"1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c",
            "2026-12-10-router-verification-clock.sql":"4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025",
            "2026-12-08-expired-profile-lifecycle.sql":"6b7824f5bff5be6fc634d83da0fa4ddd435bcb968d84f0a4427d1bdf62ada9d5",
        }
        self.assertEqual(release.planner.REVIEWED_SHA256,expected)
        for name,digest in expected.items():
            source=(release.planner.MIGRATIONS/name).read_bytes()
            self.assertEqual(hashlib.sha256(source).hexdigest(),digest)
            with tempfile.TemporaryDirectory() as tmp:
                (Path(tmp)/name).write_bytes(source+b"\n-- changed fixture\n")
                with patch.object(release.planner,"MIGRATIONS",Path(tmp)):
                    with self.assertRaisesRegex(ValueError,"Reviewed migration digest differs"):
                        list(release.planner.statements(name))
        with self.assertRaisesRegex(ValueError,"Unreviewed release migration"):
            list(release.planner.statements("unreviewed.sql"))


class IsolatedRestoreTest(unittest.TestCase):
    def test_actual_restore_and_reviewed_bundle_rehearsal_twice(self):
        db=Database()
        self.addCleanup(db.cx.close)
        original=db.execute("SELECT * FROM nms_alert_events").fetchall()
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            dump=directory/"fixture.sql"
            dump.write_text("\n".join(db.cx.iterdump()),encoding="utf-8")
            vault=release.load_module("vault_restore_fixture",release.scripts/"mikrotik/collector-vault.py")
            restored=directory/"restored.sqlite"
            proof=vault.restore_sql(dump,restored)
            self.assertEqual(proof["tables"]["customers"],1)
            with sqlite3.connect(restored) as cx:
                cx.execute("PRAGMA foreign_keys=ON")
                for _ in range(2):
                    with cx:
                        cx.execute("BEGIN")
                        for stmt in release.planner.plan_statements(cx):
                            cx.execute(stmt)
                self.assertEqual(release.planner.plan_statements(cx),[])
                self.assertFalse(cx.execute("PRAGMA foreign_key_check").fetchone())
                self.assertEqual(cx.execute("PRAGMA integrity_check").fetchall(),[("ok",)])
                self.assertEqual(cx.execute("SELECT * FROM nms_alert_events").fetchall(),original)
                self.assertEqual(cx.execute("SELECT count(*) FROM d1_migrations").fetchone(),(len(release.planner.RELEASE),))
            self.assertEqual(db.execute("SELECT count(*) FROM d1_migrations").fetchone(),(0,))


@unittest.skipUnless(os.name == "posix", "uses the Linux host GnuPG and vault")
class EncryptedRestoreTest(unittest.TestCase):
    def test_export_restore_rehearse_twice(self):
        db = Database()
        self.addCleanup(db.cx.close)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory/"backup-key").write_bytes(b"a" * 64)
            vault = release.load_module("vault_fixture", release.scripts/"mikrotik/collector-vault.py")
            def export_fixture(config, dump):
                dump.write_text("\n".join(db.cx.iterdump()), encoding="utf-8")
                return "export-fixture"
            with patch.object(release, "load_module", return_value=vault), patch.object(vault, "download_sql", export_fixture):
                name = release.backup(db, directory, directory, sha, release.planner.plan_statements(db))
            archive = directory/name
            receipt = json.loads((archive/"receipt.json").read_text())
            self.assertEqual(receipt["restore"]["tables"]["customers"], 1)
            self.assertEqual(receipt["ciphertext_sha256"], vault.hash_file(archive/"database.sql.gpg"))
            self.assertEqual({p.name for p in archive.iterdir()}, {"database.sql.gpg", "receipt.json"})
            self.assertEqual(db.execute("SELECT count(*) FROM d1_migrations").fetchone(), (0,))


if __name__ == "__main__":
    unittest.main()
