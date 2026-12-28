#!/usr/bin/env python3
"""Isolated schema and record-preservation test for the separate PPPoE agent registry."""
import pathlib
import re
import sqlite3
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
migration = (ROOT / "migrations" / "0120_mikrotik_pppoe_agents.sql").read_text(encoding="utf-8")
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript("""
CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE erp_mikrotik_routers (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE customers (id INTEGER PRIMARY KEY, username TEXT);
CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER);
CREATE TABLE network_ingest_credentials (router_id INTEGER PRIMARY KEY, token_hash TEXT);
CREATE TABLE network_ingest_routers (id INTEGER PRIMARY KEY, name TEXT, mikrotik_router_id INTEGER);
INSERT INTO staff VALUES(1,'admin');
INSERT INTO erp_mikrotik_routers VALUES(7,'JOS-R5');
INSERT INTO erp_mikrotik_routers VALUES(8,'Second');
INSERT INTO network_ingest_routers VALUES(7,'JOS-R5',NULL);
INSERT INTO network_ingest_routers VALUES(8,'Backup',NULL);
INSERT INTO customers VALUES(13,'test.pppoe');
INSERT INTO invoices VALUES(3,13,700);
INSERT INTO network_ingest_credentials VALUES(21,'telemetry-hash-that-must-not-change');
""")
before = [db.execute(f"SELECT * FROM {name}").fetchall()
          for name in ("staff", "erp_mikrotik_routers", "network_ingest_routers", "customers", "invoices", "network_ingest_credentials")]
db.executescript(migration)
db.executescript(migration)  # Migration must be safe to apply twice in isolation.
after = [db.execute(f"SELECT * FROM {name}").fetchall()
         for name in ("staff", "erp_mikrotik_routers", "network_ingest_routers", "customers", "invoices", "network_ingest_credentials")]
assert before == after, "Agent migration changed production-like existing data."
keyhash = "a" * 64
db.execute("INSERT INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,?,?,?)",
           (7, "JOS-ERP", keyhash, 1))
assert db.execute("SELECT webhook_name,token_hash FROM mikrotik_pppoe_agents WHERE router_id=7").fetchone() == ("JOS-ERP", keyhash)
for args in [(7,"duplicate",keyhash,1),(999,"missing",keyhash,1),(8,"invalid","short",1)]:
    try:
        db.execute("INSERT INTO mikrotik_pppoe_agents(router_id,webhook_name,token_hash,created_by_staff_id) VALUES(?,?,?,?)", args)
    except sqlite3.IntegrityError:
        continue
    raise AssertionError("Agent row unexpectedly accepted duplicate, invalid FK, or invalid hash.")
assert "network_ingest_credentials" not in migration
assert "REFERENCES network_ingest_routers(id)" in migration
assert "DROP TABLE" not in migration.upper()
print("PPPoE Agent migration isolation, FK, token-hash length and preservation PASS")


# Review-time invariants for the actual server, installer, UI and routing source.
agent = (ROOT / "app" / "lib" / "pppoe-agent.server.ts").read_text(encoding="utf-8")
installer = (ROOT / "app" / "lib" / "mikrotik-pppoe-agent-template.ts").read_text(encoding="utf-8")
panel = (ROOT / "app" / "components" / "MikrotikPppoeAgentSetup.tsx").read_text(encoding="utf-8")
worker = (ROOT / "workers" / "app.ts").read_text(encoding="utf-8")
for marker in (
    'JOIN network_ingest_routers ir ON ir.id=a.router_id AND ir.is_active=1',
    'SELECT ir.id,ir.is_active,ir.mikrotik_router_id',
    'const token=newKey(),tokenHash=await hash(token)',
    'await hash(match[1])',
    'if(!row||!safeEqual(',
    'if(!isSameOrigin(request))',
    'mapping_required:true,read_only:true',
    'if(row.linked_inventory_router_id==null)',
    'pullConnectionCommands(env.DB,Number(row.telemetry_router_id))',
    'acknowledgeConnectionCommand(env.DB,Number(row.telemetry_router_id),body)',
    '"network.mikrotik.manage"',
):
    assert marker in agent, f"Missing agent authorization/mapping guard: {marker}"
assert 'UPDATE network_ingest_credentials' not in agent
assert 'INSERT INTO network_ingest_credentials' not in agent
for marker in (
    'name="JOS-ERP"', 'const agentScriptName = "jupiterbd-erp-pppoe-agent"',
    'Existing JOS-ERP / JupiterBD PPPoE agent detected: NOT overwritten',
    'check-certificate=yes',
):
    assert marker in installer, f"Missing installer safety check: {marker}"
assert '/system scheduler add' not in installer, "Agent installer must not add a scheduler"
assert '/system script set' not in installer, "Agent installer must not overwrite script"
assert 'PPPOE_AGENT_SCHEDULER_HOOK' in panel
assert 'Generate Agent Key' in panel and 'Rotate Agent Key' in panel
assert re.search(r'<MikrotikOneLineInstaller\b[^>]*\blegacy\s*/>', panel)
assert 'Copy Terminal Installer' not in panel
assert 'buildPppoeAgentTerminalInstaller' not in panel
assert 'existing_ingest_router_id:agent.router_id' in panel
assert 'mikrotik_router_id:Number(inventoryId)' in panel
assert '/api/mikrotik/pppoe-agents' in worker
assert 'handlePppoeAgentWebhook(request,env' in worker
assert 'handlePppoeAgentSetup(request,env' in worker
print("PPPoE Agent code guards: hashed separate key, CGNAT identity, mapping, TLS, no script overwrite or scheduler PASS")


# Router-registration UI regressions: ensure HTTPS/CGNAT can be added from MikroTik Server.
server_page = (ROOT / "app" / "routes" / "module-placeholder.tsx").read_text(encoding="utf-8")
assert '<MikrotikPppoeAgentSetup routers={savedRouters} canManage={canManage}' in server_page and 'onRegistrationChanged={reloadRouters}' in server_page
assert 'Add MikroTik Server' in server_page and 'data-section-key="mikrotik-primary-connection"' in server_page
assert 'id="nm-direct-router-form"' in server_page
assert 'value={dialogRouter?"edit-api-ssl":"save-test"}' in server_page
assert 'onSubmit={dialogRouter?saveMetadata:saveRouter}' in server_page
assert 'registrationTransport==="api-ssl"&&sslRoute==="direct"' in server_page
assert 'Add HTTPS / CGNAT Telemetry Router' in panel
assert 'Add HTTPS Router' in panel
assert '"/api/network-ingest/routers"' in panel, "Must reuse the existing registration API"
assert 'method:"POST"' in panel and 'credentials:"same-origin"' in panel
assert 'addInventoryRouterId?Number(addInventoryRouterId):null' in panel
assert 'j.already_registered' in panel, "Selecting existing inventory router must never rotate keys"
assert 'setSelected(String(id))' in panel, "New HTTPS router must be selected for PPPoE setup"
assert "network-ingest/credentials" not in panel, "Adding a router must never create/rotate a telemetry credential"
assert 'An active HTTPS router with this name already exists' in worker
assert 'lower(trim(name))=lower(?)' in worker
assert 'network_ingest_routers' in worker
print("PASS: MikroTik Server Add HTTPS router UI, existing API, safe duplicate handling, no implicit token rotation")

# Safe-router archive UI: never delete any router, customer package mapping or telemetry credential.
page=(ROOT / "app" / "routes" / "module-placeholder.tsx").read_text(encoding="utf-8")
workspace=(ROOT / 'app/components/MikrotikWorkspace.tsx').read_text(encoding='utf-8')
assert 'Set router Inactive' in page and 'Activate router' in page
assert 'changeRouterArchive' in page
assert 'value={r.is_active?"deactivate":"activate"}' in page
assert 'value="delete"' not in page
assert 'Set Inactive' in panel and 'Activate HTTPS router' in panel
assert 'changeHttpsArchive' in panel
assert 'operation:op,router_id:id' in panel
assert 'registration.is_active?"archive":"restore"' in panel
assert 'row.mikrotik_router_id!=null||row.last_seen_at||token||agent' in worker
assert 'customer packages, network devices or HTTPS telemetry' in worker
assert '"UPDATE packages SET mikrotik_router_id=NULL' not in worker
assert '"DELETE FROM erp_mikrotik_routers WHERE id=?' not in worker
assert 'if(op==="delete")return Response.json({success:false' in worker
assert 'mikrotik.https_router.archived' in worker and 'mikrotik.https_router.restored' in worker
assert 'mikrotik.router.archived' in worker and 'mikrotik.router.restored' in worker
assert 'mikrotik.router.deactivated' in worker and 'mikrotik.router.activated' in worker
assert 'WHERE id=? AND is_active=? AND branch_id IS ? AND pop_id IS ?' in worker
assert 'if(op==="archive")' in worker
registrations=(ROOT / 'app/lib/mikrotik-telemetry-registrations.server.ts').read_text(encoding='utf-8')
assert 'listTelemetryRegistrations(db, session.role)' in agent and 'ORDER BY is_active DESC,r.name,r.id' in registrations
print("PASS: API-SSL and HTTPS router reversible Remove/Restore, connected-router guards, no destructive delete or token rotation")


# UI-only hidden router list migration and live status/edit regression checks.
visibility_sql=(ROOT / "migrations" / "0121_mikrotik_router_list_visibility.sql").read_text(encoding="utf-8")
before_routers=db.execute("SELECT * FROM erp_mikrotik_routers ORDER BY id").fetchall()
before_credentials=db.execute("SELECT * FROM network_ingest_credentials ORDER BY router_id").fetchall()
db.executescript(visibility_sql)
db.executescript(visibility_sql)
db.execute("INSERT INTO erp_mikrotik_router_visibility(router_id,is_hidden,updated_by_staff_id) VALUES(7,1,1)")
assert db.execute("SELECT is_hidden FROM erp_mikrotik_router_visibility WHERE router_id=7").fetchone()==(1,)
assert db.execute("SELECT * FROM erp_mikrotik_routers ORDER BY id").fetchall()==before_routers
assert db.execute("SELECT * FROM network_ingest_credentials ORDER BY router_id").fetchall()==before_credentials
assert "UPDATE erp_mikrotik_routers" not in visibility_sql
assert "DROP TABLE" not in visibility_sql.upper()

# Server-side registration status must use fresh HTTPS heartbeat, not the stale API test.
handler=worker.split("async function handleMikrotikRouters(",1)[1].split("async function handleNetworkDevices(",1)[0]
assert "telemetry_online_window_seconds:120" in handler
assert "rt.last_seen_at AS router_agent_last_seen_at" in handler
assert "rt.agent_version AS router_agent_version" in handler
assert "rt.last_seen_at>=datetime('now','-120 seconds')" in handler
assert "LEFT JOIN mikrotik_router_agent_tokens rt ON rt.router_id=r.id" in handler
assert 'r.router_agent_version' in workspace and 'r.router_agent_last_seen_at' in workspace
assert 'r.router_agent_online' in workspace
assert 'onScripts={id=>{clearStagedInstaller();setScriptRouterId(id);setAux("scripts")}' in page
assert "telemetry_last_seen_at" in handler
assert "n.mikrotik_router_id=r.id AND n.is_active=1" in handler
assert "datetime('now','-120 seconds')" in handler
assert 'if(op==="edit-metadata")' in handler
assert 'if(op==="hide-list"||op==="show-list")' in handler
assert "erp_mikrotik_router_visibility" in handler
assert "mikrotik.router.metadata_edited" in handler
assert "mikrotik.router.hidden_from_list" in handler
assert 'UPDATE erp_mikrotik_routers SET is_active=?' in handler  # Only the explicit router lifecycle may change activity.
assert "Connected Router is protected" in handler
assert "DELETE FROM erp_mikrotik_routers" not in handler
assert 'value="hidden"' in page and 'r.ui_hidden?' in page
assert 'value="active"' in page and 'value="archived"' in page
assert 'r.telemetry_online' in workspace and 's.health.find' in workspace
assert 'h.status==="verified"' in workspace and 'Date.parse(h.checked_at' in workspace
assert 'r.telemetry_last_seen_at' in workspace and 'r.telemetry_online' in workspace
assert 'onSubmit={saveMetadata}' in page
assert 'Hide from inventory' in page and 'Show in inventory' in page
assert 'setTimeout(update,settings.policy.interval*1000)' in workspace
assert 'CASE WHEN r.is_active=1 AND (r.mikrotik_router_id IS NULL OR m.is_active=1) AND COALESCE(c.last_seen_at,r.last_seen_at)' in registrations
assert 'telemetry_online' in panel and 'Last HTTPS:' in panel
assert 'onSubmit={renameHttpsRouter}' in panel and 't("Inactive")' in panel

# HTTPS archive was accidentally placed in the credential issuance endpoint earlier;
# only the routers endpoint may archive/rename registrations.
credentials_section=worker.split("async function handleNetworkIngestCredentials(",1)[1].split("async function handleNetworkIngestRouters(",1)[0]
ingest_router_section=worker.split("async function handleNetworkIngestRouters(",1)[1].split("async function handleNetworkIngestStatus(",1)[0]
assert 'mikrotik.https_router.archived' not in credentials_section
assert 'mikrotik.https_router.archived' in ingest_router_section
assert 'mikrotik.https_router.renamed' in ingest_router_section
assert 'UPDATE network_ingest_credentials' not in ingest_router_section
print("PASS: Router live HTTPS freshness, archived/hidden/edit tabs, reversible operations and no token/billing changes")


# Live HTTPS success must never imply public API-SSL connectivity.
# A legacy .invalid:0 inventory placeholder is deliberately not a real API endpoint.
assert "api_ssl_configured" in handler
assert "lower(r.host) NOT LIKE '%.invalid'" in handler
assert "r.port BETWEEN 1 AND 65535" in handler
assert 'router.api_ssl_configured!==0&&router.port>0' in page
assert '!router.host.toLowerCase().endsWith(".invalid")' in page
assert 'probe?t(probe.status)+" · "+localTime(probe.checked_at)' in workspace
sql="SELECT CASE WHEN ? BETWEEN 1 AND 65535 AND length(trim(?))>0 AND lower(?) NOT LIKE '%.invalid' THEN 1 ELSE 0 END"
assert db.execute(sql,(0,"router-agent-123.invalid","router-agent-123.invalid")).fetchone()[0]==0
assert db.execute(sql,(8729,"router-agent-123.invalid","router-agent-123.invalid")).fetchone()[0]==0
assert db.execute(sql,(8729,"router.example.com","router.example.com")).fetchone()[0]==1

# PPPoE health must come only from a real authenticated Agent request, never from telemetry.
assert "CASE WHEN a.last_seen_at >= datetime('now','-120 seconds')" in agent
assert "agent_online" in panel
assert "Never checked in" in panel and "Offline / last check-in stale" in panel
assert "Authenticated heartbeat online" in panel and "Last authenticated agent check-in" in panel
assert "HTTPS Telemetry:" in panel and "PPPoE customer mapping still required for automatic ON/OFF" in panel and "PPPoE commands remain Pending" in panel
assert "Existing sender hook (legacy compatibility)" in panel
assert "No router script is installed automatically." in panel
assert "Rotating invalidates" in panel
assert "UPDATE network_ingest_credentials" not in agent
assert "/system scheduler add" not in installer
# RouterOS 1.17 must accept safe profile warnings while preserving older agent guards.
# This is a read-only code regression guard; no router or database access.
router_agent = (ROOT / "workers" / "lib" / "mikrotik-agent.ts").read_text(encoding="utf-8")
assert 'const supportsProfileWarning = agentVersion !== null' in router_agent
assert 'Number(agentVersion[2]) >= 4' in router_agent
assert 'if (profileWarning && !supportsProfileWarning)' in router_agent
assert "SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL" in router_agent
# Match the actual literal-prefix predicates and execute them against isolated SQLite.
prefixes = (
    "selected pppoe profile is not in the latest profile sync",
    "no mikrotik pppoe profile is mapped to this client",
)
for prefix in prefixes:
    assert f"instr(lower(last_error), '{prefix}')=1" in router_agent
    assert f"last_error LIKE '{prefix}" not in router_agent.lower()
assert "WHERE router_id=? AND status='failed' AND" in router_agent
# Extract the exact production UPDATE, preserving router and failed-status guards.
recovery_sql = router_agent.split("UPDATE mikrotik_agent_commands\n      SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL", 1)[1].split("`)", 1)[0]
recovery_sql = "UPDATE mikrotik_agent_commands\n      SET status='pending',claimed_at=NULL,completed_at=NULL,last_error=NULL" + recovery_sql
# Render the real optional-schema branch; the canonical runtime suite below
# additionally checks that typed jobs stay terminal after this recovery pass.
optional_receipts = '${operationMetadata?"AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_command_metadata m WHERE m.command_id=mikrotik_agent_commands.id)":""}'
assert optional_receipts in recovery_sql
recovery_sql = recovery_sql.replace(optional_receipts, "AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_command_metadata m WHERE m.command_id=mikrotik_agent_commands.id)")
with sqlite3.connect(":memory:") as recovery:
    recovery.execute("CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY, router_id INTEGER, customer_id INTEGER NOT NULL, status TEXT, claimed_at TEXT, completed_at TEXT, last_error TEXT)")
    recovery.execute("CREATE UNIQUE INDEX idx_mikrotik_agent_one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed')")
    recovery.execute("CREATE TABLE mikrotik_agent_command_metadata(command_id INTEGER PRIMARY KEY)")
    samples = [
        (1, 7, "failed", prefixes[0].upper() + " from router"),
        (2, 7, "failed", prefixes[1]),
        (3, 7, "failed", "unrelated " + prefixes[0]),
        (4, 7, "failed", None),
        (5, 8, "failed", prefixes[0]),
        (6, 7, "claimed", prefixes[1]),
        (7, 7, "failed", "different error"),
        (8, 7, "failed", prefixes[1] + " " + "x" * 60000),
        (9, 7, "failed", ""),
        (10, 7, "failed", prefixes[0]),
    ]
    # Each prefix case is an independent customer; use the real customer key
    # and one-open-command constraint required by the production recovery SQL.
    recovery.executemany("INSERT INTO mikrotik_agent_commands VALUES(?,?,?,?,'claimed','completed',?)",
                         [(row_id, router_id, row_id, status, error)
                          for row_id, router_id, status, error in samples])
    recovery.execute("INSERT INTO mikrotik_agent_command_metadata VALUES(10)")
    recovery.execute(recovery_sql, (7,))
    assert recovery.execute("SELECT id FROM mikrotik_agent_commands WHERE status='pending' ORDER BY id").fetchall() == [(1,), (2,), (8,)]
    assert recovery.execute("SELECT COUNT(*) FROM mikrotik_agent_commands WHERE status='pending' AND claimed_at IS NULL AND completed_at IS NULL AND last_error IS NULL").fetchone()[0] == 3
    for row_id, router_id, status, error in samples:
        if row_id not in (1, 2, 8):
            assert recovery.execute("SELECT router_id,status,last_error,claimed_at,completed_at FROM mikrotik_agent_commands WHERE id=?", (row_id,)).fetchone() == (router_id,status,error,"claimed","completed")
print("PASS: literal prefix recovery preserves router/status guards, case matching, long errors and unrelated commands")
assert 'if (profileWarning && !["1.4", "1.5"].includes(version))' not in router_agent
print("PASS: RouterOS agent 1.17 profile-warning fallback is enabled without affecting earlier agents")

print("PASS: legacy API-SSL placeholder and PPPoE Agent status independently diagnosed without secret rotation")


# Router setup remains user-controlled and preserves existing scripts and schedulers.
assert 'token={stagedLegacyKey} legacy' in panel
assert "verify script execution on a test PPPoE account" in panel
assert "No new Scheduler." in panel
assert "Do not add a second scheduler." in panel
assert 'if(operation==="rotate"&&!window.confirm' in panel
assert "UPDATE network_ingest_credentials" not in agent
assert "/system scheduler add" not in installer
assert "/system script set" not in installer
print("PASS: PPPoE installation stays manual, preserves existing scripts/schedulers, and requires rotation approval")

# Exercise the actual TypeScript HTTP parser/ACK handler with isolated SQLite,
# in addition to the migration and generated-source guard assertions above.
subprocess.run(["node", "scripts/test-pppoe-agent-webhook.mjs"], cwd=ROOT, check=True)
subprocess.run(["node", "scripts/test-mikrotik-agent-operations.mjs"], cwd=ROOT, check=True)
