"""Exercise the installed D1 release boundary against local synthetic data."""
import importlib.util
import hashlib
import json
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
STUDIO_MASTER = "0102_zero_code_master_studio.sql"
STUDIO_INSPECTOR = "2026-12-13-zero-code-page-inspector.sql"
THROUGH_STUDIO = release.planner.RELEASE[:release.planner.RELEASE.index(STUDIO_INSPECTOR)+1]


class Database:
    def __init__(self):
        self.cx = sqlite3.connect(":memory:")
        self.cx.execute("PRAGMA foreign_keys=ON")
        for name in ("staff", "pops", "payments", "branches", "erp_mikrotik_routers",
                     "mikrotik_agent_commands", "network_devices", "nms_splitters", "nms_olt_onus", "payment_merchant_accounts"):
            self.cx.execute(f"CREATE TABLE {name}(id INTEGER PRIMARY KEY)")
        for name in ("network_router_ping_samples", "network_traffic_samples", "network_router_link_events", "network_accounting_events"):
            self.cx.execute(f"CREATE TABLE {name}(router_id INTEGER, received_at TEXT)")
        self.cx.execute("CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY)")
        self.cx.executescript("""
            CREATE TABLE customers(id INTEGER PRIMARY KEY,district TEXT,upazila TEXT,package_id,monthly_bill,billing_day,archived_at,status,billing_status,client_type,billing_start_month,connection_date,phone,email);
            CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id);
            CREATE TABLE monthly_billing_settings(id INTEGER PRIMARY KEY,enabled,generation_mode,fixed_billing_day,invoice_due_day,notify_sms,notify_email);
            INSERT INTO monthly_billing_settings VALUES(1,1,'client_billing_date',1,5,0,0);
            CREATE TABLE inventory_pos_documents(id INTEGER PRIMARY KEY,tenant_id,kind);
            CREATE TABLE accounting_vouchers(id INTEGER PRIMARY KEY);
            CREATE TABLE accounting_journal_corrections(id INTEGER PRIMARY KEY,original_voucher_id,replacement_voucher_id);
            CREATE TABLE accounting_journal_documents(id INTEGER PRIMARY KEY,tenant_id,posted_on,reference,actor_id,net_minor,vat_minor,sd_minor,posting_sign,reversed_by_reference,kind);
            CREATE TABLE inventory_pos_lines(document_id,line_minor);
            CREATE TABLE settings(key TEXT PRIMARY KEY,value);
            CREATE TABLE invoice_generation_runs(id INTEGER PRIMARY KEY,run_id,billing_period,due_date,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested);
            CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id,channel);
        """)
        self.cx.execute("CREATE TABLE packages(id INTEGER PRIMARY KEY)")
        self.cx.execute("CREATE TABLE config_options(id INTEGER PRIMARY KEY,category TEXT,name TEXT,code TEXT,description TEXT,status TEXT)")
        self.cx.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE)")
        nms=(release.scripts.parent/"migrations/0144_nms_runtime_schema.sql").read_text()
        self.cx.executescript(nms[nms.index("CREATE TABLE IF NOT EXISTS nms_alert_rules"):nms.index("CREATE TABLE IF NOT EXISTS nms_audit_logs")])
        self.cx.execute("INSERT INTO staff VALUES(1)")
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

    def test_studio_adoption_retains_tenant_values_and_can_resume(self):
        self.assertEqual(THROUGH_STUDIO[-2:], (STUDIO_MASTER, STUDIO_INSPECTOR))
        with patch.object(release.planner, "RELEASE", THROUGH_STUDIO[:-2]):
            self.run_release()
        self.backup.reset_mock()
        master = release.planner.MIGRATIONS / STUDIO_MASTER
        self.db.cx.executescript(master.read_text(encoding="utf-8"))
        self.db.cx.executescript("""
            INSERT INTO d1_migrations(name) VALUES('0102_btrc_traffic_graph_permissions.sql');
            INSERT INTO studio_tenant(tenant_id) VALUES('site-a'),('site-b');
            INSERT INTO studio_item(tenant_id,kind,id,scope,en,bn,enabled,revision)
                VALUES('site-a','field','lease','customer','Lease','Custom label',0,3);
            INSERT INTO studio_metadata(tenant_id,entity,record_id,metadata,schema_revision,version,actor_id)
                VALUES('site-a','customer',37,'{"lease":"saved before migration"}',3,1,1);
            INSERT INTO studio_metadata(tenant_id,entity,record_id,metadata,schema_revision,version,actor_id)
                VALUES('site-b','customer',37,'{"other":"separate tenant"}',0,1,1);
            INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id)
                VALUES('site-a',1,1,'visibility','field','lease');
            INSERT INTO studio_default(kind,id,en,bn) VALUES('extension','from-older-install','Local','Local');
            DELETE FROM studio_default WHERE kind='text' AND id='studio.save';
        """)
        # A prior installation can have physical objects and tenant values but no release ledger row.
        inspector = list(release.planner.statements(STUDIO_INSPECTOR))
        self.db.execute(inspector[0])
        self.db.execute("INSERT INTO erp_page_table_columns VALUES('site-a','/customers','c7',0)")
        self.db.cx.commit()
        preserved = ("studio_tenant", "studio_item", "studio_metadata", "studio_change",
                     "erp_page_table_columns", "customers", "nms_alert_events")
        before = {table: self.db.execute("SELECT * FROM " + table).fetchall() for table in preserved}
        statements = release.planner.plan_statements(self.db)
        self.assertTrue(statements)
        self.assertTrue(all(len(s.encode("utf-8")) <= 100000 for s in statements))
        self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches, 2)
        self.backup.assert_called_once_with(self.db, self.state, self.state, sha, statements)
        self.assertEqual(release.planner.plan_statements(self.db), [])
        ledger = self.db.execute("SELECT name FROM d1_migrations ORDER BY id").fetchall()
        # Later payment migrations must not move the Studio assertion to another pair.
        expected = list(release.planner.RELEASE)
        expected.insert(expected.index(STUDIO_MASTER), "0102_btrc_traffic_graph_permissions.sql")
        self.assertEqual(ledger, [(name,) for name in expected])
        for table, rows in before.items():
            self.assertEqual(self.db.execute("SELECT * FROM " + table).fetchall(), rows, table)
        self.assertEqual(self.db.execute("SELECT en FROM studio_default WHERE kind='extension'").fetchall(), [("Local",)])
        counts = dict(self.db.execute("SELECT kind,count(*) FROM studio_default GROUP BY kind"))
        self.assertEqual((counts["text"], counts["inspector_page"], counts["inspector_tool"]), (5337, 155, 37))
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchall())

    def test_studio_conflicting_untracked_template_holds_before_backup(self):
        self.db.cx.executescript((release.planner.MIGRATIONS/STUDIO_MASTER).read_text(encoding="utf-8"))
        self.db.execute("UPDATE studio_default SET en='unexpected local edit' WHERE kind='text' AND id='studio.save'")
        with self.assertRaisesRegex(ValueError, "Existing Studio template differs"):
            self.run_release()
        self.assertEqual(self.db.batches, 0)
        self.backup.assert_not_called()
        self.assertEqual(self.db.execute("SELECT en FROM studio_default WHERE id='studio.save'").fetchone(),
                         ("unexpected local edit",))

    def test_studio_reconciles_only_the_remaining_companion_migration(self):
        with patch.object(release.planner, "RELEASE", THROUGH_STUDIO[:-1]):
            self.run_release()
        self.backup.reset_mock()
        self.db.failure = "lost"
        with self.assertRaises(TimeoutError):
            self.run_release()
        self.assertTrue((self.state / "submitting.json").is_file())
        self.run_release()
        self.assertFalse((self.state / "submitting.json").exists())
        self.assertEqual(self.db.batches, 2)
        self.assertEqual(self.backup.call_count, 1)
        ledger = self.db.execute("SELECT name FROM d1_migrations ORDER BY id").fetchall()
        self.assertEqual(ledger, [(name,) for name in release.planner.RELEASE])
        self.assertEqual(ledger[len(THROUGH_STUDIO)-2:len(THROUGH_STUDIO)],
                         [(STUDIO_MASTER,), (STUDIO_INSPECTOR,)])

    def test_studio_refuses_unreviewed_template_trigger_before_export(self):
        self.db.cx.executescript((release.planner.MIGRATIONS/STUDIO_MASTER).read_text(encoding="utf-8"))
        self.db.execute("CREATE TRIGGER local_template_observer AFTER INSERT ON studio_default BEGIN SELECT 1; END")
        with self.assertRaisesRegex(ValueError, "Unexpected trigger on Studio template table"):
            self.run_release()
        self.assertEqual(self.db.batches, 0)
        self.backup.assert_not_called()

    def test_tracked_studio_readback_rejects_missing_seed_and_changed_trigger(self):
        self.run_release()
        self.db.execute("SAVEPOINT template_drift")
        self.db.execute("DELETE FROM studio_default WHERE kind='inspector_page' AND id='/billing'")
        with self.assertRaisesRegex(ValueError, "Tracked Studio migration missing template"):
            self.run_release()
        self.db.execute("ROLLBACK TO template_drift")
        self.db.execute("RELEASE template_drift")
        self.db.cx.executescript("DROP TRIGGER studio_metadata_schema; "
                                 "CREATE TRIGGER studio_metadata_schema BEFORE INSERT ON studio_metadata "
                                 "BEGIN SELECT 1; END;")
        with self.assertRaisesRegex(ValueError, "Existing object differs: studio_metadata_schema"):
            self.run_release()
        self.assertEqual(self.db.batches, 1)
        self.assertEqual(self.backup.call_count, 1)

    def test_v2_release_is_additive_and_excludes_preview(self):
        with patch.object(release.planner,"RELEASE",THROUGH_STUDIO):
            self.run_release()
        before=self.db.execute("SELECT * FROM customers").fetchall()
        self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches,2)
        self.assertEqual(self.db.execute("SELECT * FROM customers").fetchall(),before)
        self.assertEqual(self.db.execute("SELECT count(*) FROM bkash_v2_erp_test_control").fetchone(),(0,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM sqlite_schema WHERE name='bkash_v2_stage_control'").fetchone(),(0,))
        self.assertEqual(release.planner.RELEASE[-8:],(*release.planner.BKASH_V2,release.planner.PAYMENT_SUITE,"2026-12-22-worker-reliability.sql","2026-12-22-sms-logs.sql","2026-12-24-portable-forensic-jobs.sql","2026-12-28-activation-billing.sql","2026-12-28-pos-client-sales.sql"))
        self.assertFalse(self.db.execute("PRAGMA foreign_key_check").fetchall())

    def test_billing_upgrade_is_replayable_and_rejects_drift(self):
        with patch.object(release.planner,"RELEASE",release.planner.RELEASE[:-2]):
            self.run_release()
        self.run_release()
        self.assertEqual(self.db.execute("SELECT count(*) FROM invoices").fetchone(),(0,))
        self.db.execute("INSERT INTO customers(id,status,billing_status,monthly_bill) VALUES(38,'pending','active',800)")
        self.db.execute("UPDATE customers SET status='active' WHERE id=38")
        self.db.execute("UPDATE customers SET status='pending' WHERE id=38")
        self.db.execute("UPDATE customers SET status='active' WHERE id=38")
        self.db.cx.commit()
        self.run_release()
        self.assertEqual(self.db.execute("SELECT customer_id FROM invoices").fetchall(),[(38,)])
        self.assertEqual(self.db.batches,2)
        self.db.execute("DROP VIEW pos_recorded_cash")
        with self.assertRaisesRegex(ValueError,"Ledger/schema mismatch"):
            release.planner.plan_statements(self.db)

    def test_reliability_upgrade_is_additive_and_keeps_receipts(self):
        with patch.object(release.planner,"RELEASE",release.planner.RELEASE[:-3]):
            self.run_release()
        before=self.db.execute("SELECT * FROM customers").fetchall()
        self.run_release()
        self.assertEqual(self.db.execute("SELECT count(*) FROM failed_jobs").fetchone(),(0,))
        self.db.execute("INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision) VALUES('fixture','receipt','tx1','once')")
        self.run_release()
        self.assertEqual(self.db.execute("SELECT revision FROM erp_reliability_state WHERE event_key='tx1'").fetchone(),("once",))
        self.assertEqual(self.db.execute("SELECT * FROM customers").fetchall(),before)
        self.assertEqual(self.db.batches,2)

    def test_history_and_forensics_are_isolated_and_replayable(self):
        self.db.execute("CREATE TABLE sms_logs ( id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, mobile TEXT NOT NULL, message TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General' CHECK (category IN ('Due Reminder','Money Receipt','Payment Confirmation','General')), status TEXT NOT NULL DEFAULT 'Queued' CHECK (status IN ('Sent','Failed','Skipped','Queued')), provider_response TEXT, sent_at TEXT NOT NULL DEFAULT (datetime('now')) )")
        self.db.execute("INSERT INTO sms_logs(id,mobile,message) VALUES(1,'fixture','preserve')")
        self.db.cx.commit()
        self.run_release()
        self.run_release()
        self.assertEqual(self.db.batches,1)
        self.backup.assert_called_once()
        self.assertEqual(self.db.execute("SELECT mobile,message FROM sms_logs").fetchall(),[("fixture","preserve")])
        self.assertEqual(self.db.execute("SELECT count(*) FROM sms_delivery_projection").fetchone(),(0,))
        ledger={r[0] for r in self.db.execute("SELECT name FROM d1_migrations").fetchall()}
        self.assertNotIn(release.planner.SMS_LOGS,ledger)
        self.assertIn(release.planner.SMS_COMPAT,ledger)
        self.assertIn(release.planner.FORENSIC,ledger)
        for index in ("portable_forensic_node_status","portable_forensic_staff_expiry"):
            self.assertEqual(self.db.execute("SELECT tbl_name FROM sqlite_schema WHERE type='index' AND name=?",(index,)).fetchone(),("portable_forensic_jobs",))
        self.db.execute("INSERT INTO d1_migrations(name) VALUES(?)",(release.planner.SMS_LOGS,))
        with self.assertRaisesRegex(ValueError,"SMS ledger conflicts"):
            self.run_release()

    def test_unrecognized_sms_history_aborts_before_backup(self):
        self.db.execute("CREATE TABLE sms_logs(id INTEGER PRIMARY KEY, message TEXT)")
        with self.assertRaisesRegex(ValueError,"Existing object differs: sms_logs"):
            self.run_release()
        self.backup.assert_not_called()
        self.assertEqual(self.db.batches,0)

    def test_backup_failure(self):
        self.backup.side_effect = ValueError("backup failed")
        with self.assertRaises(ValueError):
            self.run_release()
        self.assertEqual(self.db.batches, 0)

    def test_license_upgrade_is_additive_replayable_and_backed_up(self):
        name="2026-12-12-commercial-licenses.sql"
        through_license=release.planner.RELEASE[:release.planner.RELEASE.index(name)+1]
        self.enter(patch.object(release.planner,"RELEASE",through_license))
        with patch.object(release.planner,"RELEASE",release.planner.RELEASE[:-1]):
            self.run_release()
        self.backup.reset_mock()
        previous=self.db.execute("SELECT * FROM customers").fetchall()
        plan=release.planner.plan_statements(self.db)
        self.assertEqual(len(plan),2)
        self.assertTrue(plan[0].startswith("CREATE TABLE IF NOT EXISTS commercial_licenses ("))
        self.assertIn("INSERT INTO d1_migrations",plan[1])
        self.run_release()
        self.backup.assert_called_once_with(self.db,self.state,self.state,sha,plan)
        self.db.execute("INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision) "
                        "VALUES(?,?,?,?,?,?,?)",("fixture.invalid","a"*36,"Example","b"*64,"2030-01-31","suspended","c"*36))
        self.db.cx.commit()
        self.run_release()
        self.assertEqual(self.db.execute("SELECT domain,status FROM commercial_licenses").fetchall(),[("fixture.invalid","suspended")])
        self.assertEqual(self.db.execute("SELECT * FROM customers").fetchall(),previous)
        self.assertEqual(self.db.batches,2)
        self.assertEqual(self.backup.call_count,1)

    def test_license_definition_conflict_stops_before_any_write(self):
        self.db.execute("CREATE TABLE commercial_licenses(id TEXT)")
        with self.assertRaisesRegex(ValueError,"Existing object differs: commercial_licenses"):
            self.run_release()
        self.backup.assert_not_called()
        self.assertEqual(self.db.batches,0)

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
            "2026-12-28-activation-billing.sql":"710daf237b052adc526d004d12bcf5716de94ce614281265a59c7d023e2db11e",
            "2026-12-28-pos-client-sales.sql":"5e4622c3f58f381c47a6a3258064832a1322ede0d2ddcab2a05d060ed7cd8a1c",
            "2026-12-20-bkash-tokenized-v2.sql":"e3e8b55bf70b8230c56785a93b8c66988e8f4d4e94f6667cf151f68dd3147276",
            "2026-12-20-bkash-v2-credential-controls.sql":"4003806b7ec7336e624be3fb0c1008bd146f5152ceec6b6177ca433ab7000b29",
            "2026-12-24-portable-forensic-jobs.sql":"49ccb83250e61e5bc33d9300f8d935809c3d5564dc14b191ea7c0833ed16919f",
            "2026-12-24-sms-delivery-projection.sql":"387be29f7756707a43c3a165d016990720ebae6366c36d9e57d15728c10bad66",
            "2026-12-22-sms-logs.sql":"7582b5d0a324ed16745394f1eddfe6352f06ff726dd2b64618a35b7c3eea61d6",
            "2026-12-22-worker-reliability.sql":"3885174be1d0506119c6e0d164f17aef203ef9a0595dd221a71520d46a86dd7a",
            "2026-12-20-payment-suite.sql":"bb977952bbe5072c5443bd8684974baebd49cefcaca28f371cd9f780a288173e",
            "2026-12-06-unified-configuration.sql":"73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a",
            "2026-12-02-collector-automation.sql":"f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea",
            "2026-12-02-mikrotik-agent-operations.sql":"692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd",
            "2026-12-03-vpn-node-registry.sql":"1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a",
            "2026-12-03-vpn-node-authorities.sql":"1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c",
            "2026-12-10-router-verification-clock.sql":"4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025",
            "2026-12-12-commercial-licenses.sql":"619358acdd4cd8c4ca77fd7420d7b3d5ea480ef4a2bf2f54f91b5f44effa9017",
            STUDIO_MASTER:"96456eeeebeb50b621edebf91fa9b3995ca2a42659840e3d42b32a32e000d3a7",
            STUDIO_INSPECTOR:"dbbc26c62a0165a5eaabe6e1f7486b2702fc8b1c5e28f1d16830852a262601ff",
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



class MasterReleaseTest(unittest.TestCase):
    def test_exact_master_sources(self):
        p=release.planner
        self.assertEqual(len(p.MASTER_ADDITIONS),21)
        self.assertEqual(set(p.MASTER_ADDITIONS),set(p.MASTER_SHA256))
        self.assertFalse(set(p.MASTER_ADDITIONS)&set(p.RELEASE))
        for name in p.MASTER_ADDITIONS:
            self.assertTrue(list(p.master_statements(name)))
        with self.assertRaisesRegex(ValueError,"Unreviewed"):
            list(p.master_statements("2026-12-27-cache-licenses.sql"))

    def test_missing_historical_ledger_holds(self):
        with sqlite3.connect(":memory:") as cx:
            cx.execute("CREATE TABLE d1_migrations(name TEXT)")
            with self.assertRaisesRegex(ValueError,"Historical migration is missing"):
                release.planner.master_plan_statements(cx)

    def test_master_columns_reject_untracked_or_changed_definition(self):
        p=release.planner
        name="2026-12-27-permanent-monthly-discount.sql"
        cols=[s for s in p.master_statements(name) if s.startswith("ALTER TABLE invoices")]
        with sqlite3.connect(":memory:") as cx:
            cx.execute("CREATE TABLE invoices(id INTEGER PRIMARY KEY)")
            for sql in cols:
                self.assertTrue(p.check_master_column(cx,name,sql,False))
                cx.execute(sql)
                self.assertFalse(p.check_master_column(cx,name,sql,True))
                with self.assertRaisesRegex(ValueError,"Untracked"):
                    p.check_master_column(cx,name,sql,False)
            with self.assertRaisesRegex(ValueError,"definition differs"):
                p.check_master_column(cx,name,cols[0].replace("DEFAULT NULL","DEFAULT 1"),True)

    def test_d1_column_limit_is_cumulative(self):
        p=release.planner
        with sqlite3.connect(":memory:") as cx:
            cx.execute("CREATE TABLE customers(id INTEGER PRIMARY KEY,"+",".join(f"fixture_{i} TEXT" for i in range(98))+")")
            p.verify_d1_column_capacity(cx,["ALTER TABLE customers ADD COLUMN first TEXT;"])
            with self.assertRaisesRegex(ValueError,"D1 table column limit"):
                p.verify_d1_column_capacity(cx,["ALTER TABLE customers ADD COLUMN first TEXT;","ALTER TABLE customers ADD COLUMN second TEXT;"])
            corrected=list(p.master_statements("2026-12-22-customer-staff-identity.sql"))
            p.verify_d1_column_capacity(cx,corrected)
            self.assertFalse(any(s.startswith("ALTER TABLE customers") for s in corrected))

    def test_original_records_must_survive_additive_rehearsal(self):
        with tempfile.TemporaryDirectory() as tmp:
            original=Path(tmp)/"original.sqlite"
            with sqlite3.connect(original) as cx:
                cx.executescript("CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO customers VALUES(1,'fixture'); CREATE TABLE permissions(id INTEGER PRIMARY KEY); INSERT INTO permissions VALUES(1);")
            with sqlite3.connect(":memory:") as migrated:
                with sqlite3.connect(original) as prior:
                    prior.backup(migrated)
                migrated.executescript("ALTER TABLE customers ADD COLUMN extra TEXT; INSERT INTO permissions VALUES(2);")
                release.verify_original_rows(original,migrated)
                migrated.execute("UPDATE customers SET name='changed'")
                with self.assertRaisesRegex(ValueError,"Existing records changed"):
                    release.verify_original_rows(original,migrated)

if __name__ == "__main__":
    unittest.main()
