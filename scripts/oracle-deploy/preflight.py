#!/usr/bin/env python3
"""Read release prerequisites from the actual Worker and D1 before publishing."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from urllib.request import Request, urlopen

REVIEWED = (
    "2026-11-29-staff-session-d1-authority.sql",
    "2026-11-29-staff-passkey-recovery.sql",
    "2026-12-09-collector-host-control.sql",
    "2026-12-02-collector-automation.sql",
    "2026-12-02-mikrotik-agent-operations.sql",
    "2026-12-03-vpn-node-registry.sql",
    "2026-12-03-vpn-node-authorities.sql",
    "2026-12-10-router-verification-clock.sql",
    "2026-12-06-unified-configuration.sql",
    "2026-12-12-commercial-licenses.sql",
    "0102_zero_code_master_studio.sql",
    "2026-12-13-zero-code-page-inspector.sql",
    "2026-12-20-bkash-tokenized-v2.sql",
    "2026-12-20-bkash-v2-credential-controls.sql",
    "2026-12-20-payment-suite.sql",
    "2026-12-22-worker-reliability.sql",
    "2026-12-22-bandwidth-buy.sql",
    "2026-12-22-bandwidth-sale.sql",
)
REVIEWED_SHA256 = {
    "2026-12-22-bandwidth-buy.sql": "ecbfb81d3e63c514dbd4b1fe68d9eed3f029adf19bd2eb0f3f2ca05a22c88293",
    "2026-12-22-bandwidth-sale.sql": "a6299f2a24da1a936a1443e8db3163ca3774c471f53944435854972f5d36f67b",
    "2026-12-22-worker-reliability.sql": "3885174be1d0506119c6e0d164f17aef203ef9a0595dd221a71520d46a86dd7a",
    "2026-12-20-payment-suite.sql": "bb977952bbe5072c5443bd8684974baebd49cefcaca28f371cd9f780a288173e",
    "2026-12-20-bkash-tokenized-v2.sql": "e3e8b55bf70b8230c56785a93b8c66988e8f4d4e94f6667cf151f68dd3147276",
    "2026-12-20-bkash-v2-credential-controls.sql": "4003806b7ec7336e624be3fb0c1008bd146f5152ceec6b6177ca433ab7000b29",

    "2026-12-06-unified-configuration.sql": "73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a",
    "2026-12-02-collector-automation.sql": "f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea",
    "2026-12-02-mikrotik-agent-operations.sql": "692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd",
    "2026-12-03-vpn-node-registry.sql": "1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a",
    "2026-12-03-vpn-node-authorities.sql": "1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c",
    "2026-12-10-router-verification-clock.sql": "4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025",
    "2026-12-12-commercial-licenses.sql": "619358acdd4cd8c4ca77fd7420d7b3d5ea480ef4a2bf2f54f91b5f44effa9017",
    "0102_zero_code_master_studio.sql": "96456eeeebeb50b621edebf91fa9b3995ca2a42659840e3d42b32a32e000d3a7",
    "2026-12-13-zero-code-page-inspector.sql": "dbbc26c62a0165a5eaabe6e1f7486b2702fc8b1c5e28f1d16830852a262601ff",
}

# One-use recovery only; the historical SQL is never sent to D1.
# Verify the exact committed blobs and recreate their expected definitions in memory.
RECOVERY_SCHEMA_SOURCES = {
    "migrations/2026-12-17-bkash-paybill-v14-review.sql": "a0221ff75c75672b6080922f9f1493ee90b853adf279ea64b0dfad93d5f87d89",
    "migrations/2026-12-17-bkash-paybill-v14.sql": "bb22edd5cd7305df2c92df437546cb26697436da2473e8bfad507988ae233f7f",
    "migrations/enterprise/0001_inv_setup.sql": "f366be6496b76c3d20a4ea8e03f839f6aeb7beb8fc26b51dd41e562b7459d50a",
    "migrations/enterprise/0002_inv_public_tokens.sql": "8ee1503d486bde6535b1fc76c7a9b45a648f74f9bcaf41f2ae6b7f4060214921",
    "migrations/enterprise/0003_inv_crm.sql": "2052fc47840aef0443203521f0e4a4a6c36fe8d1fa7e3f5e3d348829a995c592",
    "migrations/enterprise/0004_inv_campaign_permission.sql": "4e91a802b8b3c6321f15f873c59703555ca70acc7ac965e5dd7a285ed551fca9",
    "migrations/enterprise/0005_inv_industry.sql": "f58758043d3bac95a618a8ad4c4b0b4219e062a19e4f31a79058f076f679770c",
    "migrations/enterprise/0006_inv_products.sql": "5866a7de15706a9b9852749b606954ea6eb2cffd27d3124c7380467e259bf26f",
    "migrations/enterprise/0007_inv_standalone_presets.sql": "c7d19e33123e8ebdf550106b85acc780a6ab9dc73aef314f311cbe591e44d77c",
    "migrations/enterprise/0008_inv_vendor_purchase_links.sql": "abfa7d367d1c79b7d95223f10a832a53d44964e4c3472188ca8c02c08b688de5",
}

# The original SQL explicitly targets a dedicated archive/local outbox, not ERP DB.
RECOVERY_OUTBOX_PATH = "migrations/2026-12-18-dynamic-storage-outbox.sql"
RECOVERY_OUTBOX_SHA256 = "ef08945b048d21dd5197240736dd275f049504a066788c9a87a9f1c31037c960"

def checked_recovery_source(git, new, path, digest):
    source = subprocess.check_output([*git, "cat-file", "blob", new + ":" + path])
    if hashlib.sha256(source).hexdigest() != digest:
        raise ValueError("Recovery migration digest differs: " + path)
    return source.decode("utf-8")


def verify_recovery_schema(path, git, new):
    # Build expected definitions using only the pinned SQL in a disposable SQLite
    # database. No ERP customer/permission records are inserted or altered.
    expected = sqlite3.connect(":memory:")
    try:
        expected.execute("CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT)")
        for filename, digest in RECOVERY_SCHEMA_SOURCES.items():
            expected.executescript(checked_recovery_source(git, new, filename, digest))
        expected_rows = expected.execute(
            "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name<>'permissions'"
        ).fetchall()
        permission_rows = expected.execute(
            "SELECT permission_key,module,action,description FROM permissions"
        ).fetchall()
    finally:
        expected.close()
    if not expected_rows or len(permission_rows) != 1:
        raise ValueError("Recovery expected schema/permission is incomplete")
    names = [row[0] for row in expected_rows]
    if not all(re.fullmatch("[a-zA-Z0-9_]+", name) for name in names):
        raise ValueError("Unsafe recovery schema identifier")
    quoted = ",".join("'" + name + "'" for name in names)
    observed = request(path, "SELECT name,type,sql FROM sqlite_schema WHERE name IN (" + quoted + ")")[0]["results"]
    def definitions(rows):
        return {name: (kind, sql.replace("\r\n", "\n")) for name, kind, sql in rows}
    observed_rows = [(r["name"], r["type"], r["sql"]) for r in observed if isinstance(r.get("sql"), str)]
    if definitions(expected_rows) != definitions(observed_rows) or len(expected_rows) != len(observed_rows):
        raise ValueError("Recovery historical inventory/PayBill schema differs or is missing")
    permission = request(path, "SELECT permission_key,module,action,description FROM permissions WHERE permission_key='inventory.campaign.manage'")[0]["results"]
    keys = ("permission_key", "module", "action", "description")
    if [tuple(row[k] for k in keys) for row in permission] != permission_rows:
        raise ValueError("Recovery inventory campaign permission differs or is missing")
    print("Verified pre-existing Inventory and PayBill schema, triggers, indexes and permission; no historical SQL or ledger writes.", file=sys.stderr)


def request(path, sql=None):
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch("[0-9a-f]{32}", account):
        raise ValueError("Invalid Cloudflare account")
    headers = {"Authorization":"Bearer " + os.environ["CLOUDFLARE_API_TOKEN"],"Content-Type":"application/json"}
    data = json.dumps({"sql":sql}).encode() if sql else None
    with urlopen(Request("https://api.cloudflare.com/client/v4/accounts/"+account+path, data=data, headers=headers), timeout=30) as r:
        payload = json.load(r)
    if not payload.get("success"):
        raise ValueError("Cloudflare read preflight failed")
    return payload["result"]


def verify_studio_readback(path):
    # Prepare the exact columns used by the Worker without reading tenant data.
    projection = request(path, """SELECT t.tenant_id,t.revision,
           i.tenant_id,i.kind,i.id,i.scope,i.sort_order,i.enabled,i.archived,i.en,i.bn,i.spec,i.revision,
           a.tenant_id,a.revision,a.actor_id,a.operation,a.item_kind,a.item_id,a.created_at,
           m.tenant_id,m.entity,m.record_id,m.metadata,m.schema_revision,m.version,m.actor_id,
           d.kind,d.id,d.en,d.bn,d.spec,d.sort_order,p.tenant_id,p.page_key,p.column_key,p.enabled
        FROM studio_tenant t,studio_item i,studio_change a,studio_metadata m,studio_default d,
             erp_page_table_columns p LIMIT 0""")
    if projection[0].get("results") != [] or projection[0].get("success") is False:
        raise ValueError("Studio schema projection failed")
    guards = request(path, """SELECT name FROM sqlite_schema
        WHERE (type='trigger' AND tbl_name='studio_change' AND name IN ('studio_change_check','studio_change_apply'))
           OR (type='trigger' AND tbl_name='studio_metadata' AND name='studio_metadata_schema')
           OR (type='index' AND tbl_name='studio_item' AND name='studio_siblings')""")[0]["results"]
    if len(guards) != 4:
        raise ValueError("Studio revision, metadata or ordering guard missing")
    # The schema runner compares every pinned template and definition. Recheck
    # catalog adoption prerequisites via the publisher's actual Worker binding.
    minimum = {"card":22, "theme":1, "text":5337, "inspector_page":155, "inspector_tool":37,
               "inspector_area":8, "inspector_grid":38, "inspector_words":89}
    counts = request(path, "SELECT kind,COUNT(*) AS n FROM studio_default GROUP BY kind")[0]["results"]
    found = {row["kind"]:row["n"] for row in counts}
    if any(found.get(kind, 0) < n for kind, n in minimum.items()):
        raise ValueError("Studio default catalog incomplete")
    ready = request(path, """SELECT EXISTS(SELECT 1 FROM studio_default WHERE kind='theme' AND id='appearance'
               AND json_extract(spec,'$.primary')='#0088CC' AND json_extract(spec,'$.secondary')='#7A2382')
        AND EXISTS(SELECT 1 FROM studio_default WHERE kind='text' AND id='studio.inspect.mode' AND en<>'' AND bn<>'')
        AND EXISTS(SELECT 1 FROM studio_default d, json_each(d.spec,'$.columns') c
                   WHERE d.kind='inspector_page' AND d.id='/billing' AND json_extract(c.value,'$.id')='amount')
        AND EXISTS(SELECT 1 FROM studio_default WHERE kind='inspector_page' AND id='/customers/:customerId/edit'
                   AND json_extract(spec,'$.entity')='customer')
        AND EXISTS(SELECT 1 FROM studio_default WHERE kind='inspector_tool' AND id='/modules/sms'
                   AND json_extract(spec,'$.href')='/modules/sms' AND json_extract(spec,'$.preview')=1) AS ready""")
    if ready[0]["results"] != [{"ready":1}]:
        raise ValueError("Studio page, theme or native tool template differs")

def main():
    if len(sys.argv) != 4 and sys.argv[4:] != ["--before-migrations"]:
        raise ValueError("Expected built config, live SHA, candidate SHA and optional --before-migrations")
    cfg = json.loads(Path(sys.argv[1]).read_text())
    if cfg.get("name") != "isp-erp" or cfg.get("main") != "index.js" or not cfg.get("no_bundle") or cfg.get("build"):
        raise ValueError("Expected the built isp-erp Worker")
    live = request("/workers/scripts/isp-erp/settings")
    bindings = {entry["name"]:entry for entry in live["bindings"]}
    db = next(x["database_id"] for x in cfg["d1_databases"] if x["binding"]=="DB")
    if db != bindings["DB"]["id"] or not re.fullmatch(r"[a-f0-9-]{36}",db):
        raise ValueError("D1 binding differs from the live installation")
    # The API exposes secret binding metadata only. A build variable must never replace a secret.
    for name in ("MASTER_INSTALLATION", "LICENSE_SIGNING_SECRET"):
        if name in cfg.get("vars", {}) or bindings.get(name, {}).get("type") != "secret_text":
            raise ValueError("Missing or shadowed production Worker secret: " + name)
    rows = request("/d1/database/"+db+"/query","SELECT name FROM d1_migrations")[0]
    reviewed = set(REVIEWED)
    required = set(reviewed)
    checkout=Path(sys.argv[1]).resolve().parents[2]
    old,new=sys.argv[2:4]
    recovery = old == "cf:adb19b2c-a234-42d0-aed6-6b83757cbb5d"
    if recovery:
        identity = subprocess.check_output([sys.executable, "-I", "/usr/local/lib/jupiter-oracle-deploy/release-identity.py", "--publisher", new], text=True).strip()
        if identity != old:
            raise ValueError("Recovery predecessor identity changed")
        # Recorded ancestor for conservative migration-history comparison only;
        # never represent it as the active Worker's source SHA.
        old = "6d10927cd9debb23ad8d3b3e5d237117c017a420"
        print("Recovery ancestry comparison uses recorded Oracle ancestor; Cloudflare version verified.", file=sys.stderr)
    if not all(re.fullmatch("[a-f0-9]{40}",sha) for sha in (old,new)):
        raise ValueError("Unverified live or candidate revision")
    git=["git","-c","safe.directory="+str(checkout),"-C",str(checkout)]
    subprocess.run([*git,"merge-base","--is-ancestor",old,new],check=True)
    # These are the separately reviewed additions to the installed bundle.
    # Check committed bytes even when a ledger row already exists.
    for name, digest in REVIEWED_SHA256.items():
        source = subprocess.check_output([*git,"cat-file","blob",new+":migrations/"+name])
        if hashlib.sha256(source).hexdigest() != digest:
            raise ValueError("Reviewed migration digest differs: " + name)
    changes=subprocess.check_output([*git,"diff","--no-ext-diff","--no-renames","--name-status",old,new,
                                     "--","migrations/*.sql"],text=True)
    recovery_scope_seen = set()
    for change in changes.splitlines():
        status, path=change.split("\t",1)
        if status!="A":
            raise ValueError("Changed historical SQL requires migration review: "+path)
        if recovery and path in RECOVERY_SCHEMA_SOURCES:
            recovery_scope_seen.add(path)
            continue
        if recovery and path == RECOVERY_OUTBOX_PATH:
            checked_recovery_source(git, new, path, RECOVERY_OUTBOX_SHA256)
            recovery_scope_seen.add(path)
            continue
        required.add(Path(path).name)
    if recovery:
        if recovery_scope_seen != set(RECOVERY_SCHEMA_SOURCES) | {RECOVERY_OUTBOX_PATH}:
            raise ValueError("Recovery migration scope differs from the reviewed historical additions")
        verify_recovery_schema("/d1/database/" + db + "/query", git, new)
        print("Verified dedicated Storage Outbox migration scope; excluded only from ERP recovery ledger.", file=sys.stderr)
    missing = required - {r["name"] for r in rows["results"]}
    before = sys.argv[4:] == ["--before-migrations"]
    if missing - reviewed or (missing and not before):
        raise ValueError("Unapplied migrations: " + ", ".join(sorted(missing)))
    for name,value in {"STAFF_SESSION_D1_MODE":"authoritative","STAFF_WEBAUTHN_ORIGIN":"https://erp.jupiterbd.net"}.items():
        if cfg.get("vars",{}).get(name, bindings.get(name,{}).get("text")) != value:
            raise ValueError("Validate production staff login/passkey binding: "+name)
    if not before:
        request("/d1/database/"+db+"/query",
                "SELECT c.token_hash,a.seq,j.expires_ms,h.challenge_hash,v.token_hash,s.staff_passkey_required FROM collector_hosts c,collector_host_audit a,collector_host_actions j,collector_maintenance_challenges h,collector_vault_downloads v,hrm_staff_account_controls s LIMIT 0")
        request("/d1/database/"+db+"/query",
                "SELECT s.revision,r.capture_id,h.rule_ids,d.status,o.session_incarnation,a.uptime_seconds FROM network_config_backup_schedules s,network_config_backup_schedule_runs r,collector_host_alert_settings h,collector_host_alert_deliveries d,mikrotik_agent_command_metadata o,mikrotik_agent_session_observations a LIMIT 0")
        request("/d1/database/"+db+"/query",
                "SELECT n.configuration_sha256,n.secrets_ciphertext,p.scope,s.subnet_start,g.token_hash,g.consumed_at_ms,a.private_key_ciphertext,d.challenge,f.node_id,r.nonce FROM vpn_nodes n,vpn_node_port_claims p,vpn_node_network_claims s,vpn_node_enrollment_grants g,vpn_node_authorities a,vpn_node_diagnostics d,vpn_node_defaults f,vpn_node_host_reports r LIMIT 0")
        request("/d1/database/"+db+"/query","SELECT connection_config_at FROM erp_mikrotik_routers LIMIT 0")

        request("/d1/database/"+db+"/query","SELECT p.vat_percent,p.assignment_mode,h.version FROM package_configuration_details p,configuration_seed_history h LIMIT 0")
        request("/d1/database/"+db+"/query",
                "SELECT domain,id,customer_name,key_hash,expiry_date,status,revision,created_at,updated_at FROM commercial_licenses LIMIT 0")
        verify_studio_readback("/d1/database/"+db+"/query")
        request("/d1/database/"+db+"/query","SELECT s.scope_enabled,a.paybill,p.node_id,l.destination,w.trx_ref FROM payment_suite_settings s,payment_suite_access a,payment_suite_proxies p,paybill_routing_log l,payment_suite_webhook_queue w LIMIT 0")
        indexes=request("/d1/database/"+db+"/query","SELECT name FROM sqlite_schema WHERE type=\'index\' AND name IN (\'bkash_v2_live_invoice_active\',\'bkash_v2_live_invoice_inflight\')")[0]["results"]
        if indexes != [{"name":"bkash_v2_live_invoice_inflight"}]:
            raise ValueError("V2 live invoice in-flight index replacement not verified")
        request("/d1/database/"+db+"/query","SELECT t.scope,p.merchant_invoice_number,v.ciphertext,m.environment,c.enabled,x.client_code,o.invoice_id FROM bkash_v2_token t,bkash_v2_transactions p,bkash_v2_credential_vault v,bkash_v2_mode_control m,bkash_v2_erp_test_control c,bkash_v2_erp_test_customers x,bkash_v2_erp_test_orders o LIMIT 0")
        request("/d1/database/"+db+"/query","SELECT c.parent_id,i.vat_bps,p.provider_id,b.voucher_id,l.quantity_milli,m.fingerprint,r.discount_minor FROM bw_catalog_categories c,bw_catalog_items i,bw_provider_profiles p,bw_buy_bills b,bw_buy_lines l,bw_buy_mutations m,bw_buy_payments r LIMIT 0")
        request("/d1/database/"+db+"/query","SELECT a.pop_id,t.repeat_day,i.invoice_number,l.quantity_milli,s.sealed_at,v.reason,r.finance_account_id,x.amount_minor,z.sealed_at,e.kind FROM bw_sale_accounts a,bw_sale_templates t,bw_sale_invoices i,bw_sale_invoice_lines l,bw_sale_invoice_seals s,bw_sale_invoice_voids v,bw_sale_receipts r,bw_sale_receipt_allocations x,bw_sale_receipt_seals z,bw_sale_receipt_events e LIMIT 0")
        bw_guards=request("/d1/database/"+db+"/query","SELECT name FROM sqlite_schema WHERE type='trigger' AND name IN ('bw_buy_bill_post_check','bw_buy_payment_link_check','bw_sale_receipt_approve','bw_sale_receipt_reverse','bw_sale_journal_reverse_guard')")[0]["results"]
        if len(bw_guards) != 5:
            raise ValueError("Bandwidth payable, receipt or journal linkage guard missing")

if __name__ == "__main__":
    subprocess.run(["/usr/bin/bash", "/usr/local/lib/jupiter-oracle-deploy/design-gate.sh", "publish", sys.argv[3]], check=True)
    main()
