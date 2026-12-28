#!/usr/bin/env python3
"""Print the reviewed SQL still needed by an isolated SQLite copy of the ERP."""
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

MIGRATIONS=Path(__file__).resolve().parents[1]/"migrations"
STUDIO=("0102_zero_code_master_studio.sql","2026-12-13-zero-code-page-inspector.sql")
BKASH_V2=('2026-12-20-bkash-tokenized-v2.sql', '2026-12-20-bkash-v2-credential-controls.sql')
PAYMENT_SUITE="2026-12-20-payment-suite.sql"
RELIABILITY="2026-12-22-worker-reliability.sql"
SMS_LOGS="2026-12-22-sms-logs.sql"
SMS_COMPAT="2026-12-24-sms-delivery-projection.sql"
FORENSIC="2026-12-24-portable-forensic-jobs.sql"
ACTIVATION="2026-12-28-activation-billing.sql"
CLIENT_SALES="2026-12-28-pos-client-sales.sql"
LEGACY_SMS_SCHEMA="7b796ec1e087dd79f5eea3b5766f2b1d76f0ad0a89959c906c1a7cb469ae723f"
RELEASE=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql","2026-12-09-collector-host-control.sql",
         "2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql",
         "2026-12-03-vpn-node-registry.sql","2026-12-03-vpn-node-authorities.sql","2026-12-10-router-verification-clock.sql","2026-12-06-unified-configuration.sql",
         "2026-12-12-commercial-licenses.sql", *STUDIO, *BKASH_V2, PAYMENT_SUITE, RELIABILITY, SMS_LOGS, FORENSIC, ACTIVATION, CLIENT_SALES)
# These are the explicitly reviewed additions to the installed release bundle.
# No glob, pending-directory scan or arbitrary migration input expands this set.
REVIEWED_SHA256={
    ACTIVATION:"710daf237b052adc526d004d12bcf5716de94ce614281265a59c7d023e2db11e",
    CLIENT_SALES:"5e4622c3f58f381c47a6a3258064832a1322ede0d2ddcab2a05d060ed7cd8a1c",
    FORENSIC:"49ccb83250e61e5bc33d9300f8d935809c3d5564dc14b191ea7c0833ed16919f",
    SMS_COMPAT:"387be29f7756707a43c3a165d016990720ebae6366c36d9e57d15728c10bad66",
    SMS_LOGS:"7582b5d0a324ed16745394f1eddfe6352f06ff726dd2b64618a35b7c3eea61d6",
    RELIABILITY:"3885174be1d0506119c6e0d164f17aef203ef9a0595dd221a71520d46a86dd7a",
    "2026-12-20-payment-suite.sql":"bb977952bbe5072c5443bd8684974baebd49cefcaca28f371cd9f780a288173e",
    "2026-12-20-bkash-tokenized-v2.sql":"e3e8b55bf70b8230c56785a93b8c66988e8f4d4e94f6667cf151f68dd3147276",
    "2026-12-20-bkash-v2-credential-controls.sql":"4003806b7ec7336e624be3fb0c1008bd146f5152ceec6b6177ca433ab7000b29",

    "2026-12-06-unified-configuration.sql":"73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a",
    "2026-12-02-collector-automation.sql":"f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea",
    "2026-12-02-mikrotik-agent-operations.sql":"692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd",
    "2026-12-03-vpn-node-registry.sql":"1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a",
    "2026-12-03-vpn-node-authorities.sql":"1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c",
    "2026-12-10-router-verification-clock.sql":"4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025",
    "2026-12-12-commercial-licenses.sql":"619358acdd4cd8c4ca77fd7420d7b3d5ea480ef4a2bf2f54f91b5f44effa9017",
    "0102_zero_code_master_studio.sql":"96456eeeebeb50b621edebf91fa9b3995ca2a42659840e3d42b32a32e000d3a7",
    "2026-12-13-zero-code-page-inspector.sql":"dbbc26c62a0165a5eaabe6e1f7486b2702fc8b1c5e28f1d16830852a262601ff",
}
# Owner-approved 28 December coordinated tenant release. Central schemas are excluded.
MASTER_ADDITIONS = (
    "2026-12-22-bandwidth-buy.sql",
    "2026-12-22-bandwidth-sale.sql",
    "2026-12-22-client-request-workflow.sql",
    "2026-12-22-customer-staff-identity.sql",
    "2026-12-22-left-client-recovery-workflow.sql",
    "2026-12-24-ai-constitution.sql",
    "2026-12-24-platform-security-audit.sql",
    "2026-12-24-system-hub-security.sql",
    "2026-12-25-customer-connected-device-history.sql",
    "2026-12-25-customer-fiber-traces.sql",
    "2026-12-27-ai-command-center.sql",
    "2026-12-27-ai-command-storage.sql",
    "2026-12-27-optical-distribution-proposed.sql",
    "2026-12-27-permanent-monthly-discount.sql",
    "2026-12-28-activation-discount-compatibility.sql",
    "2026-12-28-btrc-upstream-vat.sql",
    "2026-12-28-commercial-lifecycle-review.sql",
    "2026-12-28-hrm-salary-advances.sql",
    "add_cache_server_module.sql",
    "add_cache_enrollment_intents.sql",
    "add_cache_storage_selection.sql",
)
MASTER_SHA256 = {
    "2026-12-22-bandwidth-buy.sql":"ecbfb81d3e63c514dbd4b1fe68d9eed3f029adf19bd2eb0f3f2ca05a22c88293",
    "2026-12-22-bandwidth-sale.sql":"a6299f2a24da1a936a1443e8db3163ca3774c471f53944435854972f5d36f67b",
    "2026-12-22-client-request-workflow.sql":"246ae97c375bd5bb96d397a92e69c7c56a2b37d670183823e92fa94ff970959d",
    "2026-12-22-customer-staff-identity.sql":"062dfbf26c0bacc1b557ec17af3a43a937a63870f2754beb606fef13ed7b8df2",
    "2026-12-22-left-client-recovery-workflow.sql":"d6804c9b34c37f0e79af79885f7038987c8c65e0b27a4acf946b9373ea9a68bb",
    "2026-12-24-ai-constitution.sql":"d3efcf86908210d88f9d284c951506ee1e8e3672a6bba7453369910f2510135c",
    "2026-12-24-platform-security-audit.sql":"bc2ab421b849f9ab465056240712698c173f8b63ebe3435b399826e6e285d6f7",
    "2026-12-24-system-hub-security.sql":"a84cd723f2f32db409233860ac2e54746acffbf16e8a5842a113f8fbd022189f",
    "2026-12-25-customer-connected-device-history.sql":"51aba0b9bbb328678cc542cf4a2d913e552c4243fb12b221e36b2f0ae1e80584",
    "2026-12-25-customer-fiber-traces.sql":"1f2f1f90f77cf4a8268373d8c5b9e65ab88ef4b68550104d518a89d650e22662",
    "2026-12-27-ai-command-center.sql":"eb190c67eaa9f7acafb7f11ee97fcc0fee310c787b49e5839fbf399e18dc3fa4",
    "2026-12-27-ai-command-storage.sql":"beadb7ad1031aa474556fbd4bd258c69415f36957043fd165a019e0d875a70e9",
    "2026-12-27-optical-distribution-proposed.sql":"3069ca503a9b1f33852aa61df0ccab1306affc2d8084d094a75b18e6a30564cb",
    "2026-12-27-permanent-monthly-discount.sql":"0f4b50a52e3c2f681fefe8b3092df0f1c665076649ca6dd5f770f949cbae0d69",
    "2026-12-28-activation-discount-compatibility.sql":"1e2f52449abd5ecf5e51060dcdaee162783c6e4dd9474c83d7c83a18056ee581",
    "2026-12-28-btrc-upstream-vat.sql":"b085a6e555f8a5104d461b9cbbdacc4f2c77a437db07ee5ed3a2e3f85cb6aa1f",
    "2026-12-28-commercial-lifecycle-review.sql":"d2e81591ad55cd7d0c5c752020e4907b5f3702f96ba057cf96503736c730e9ca",
    "2026-12-28-hrm-salary-advances.sql":"6a08e86bc25e2b56f9ec6c63673a2d78f2c9be4281393e11c86d1c260798d244",
    "add_cache_server_module.sql":"464da5740b1a9adfe654242f2756594687dace6446997b5f1895ae3252dade6e",
    "add_cache_enrollment_intents.sql":"6430cac7cfb99fc51d784b030d1911e2b3881885f2366481a9b5759627d74a44",
    "add_cache_storage_selection.sql":"7f142a447e0b59556ee708cb85552cef4e1a71af6f8f933fa70746f10cb31bc6",
}
MASTER_PERMISSION_FILES={"2026-12-27-permanent-monthly-discount.sql","2026-12-28-btrc-upstream-vat.sql","2026-12-28-hrm-salary-advances.sql"}
MASTER_COLUMN_FILES={"2026-12-27-permanent-monthly-discount.sql","2026-12-28-btrc-upstream-vat.sql"}
PREREQUISITES={
    ACTIVATION:{
        "customers":("id","package_id","monthly_bill","billing_day","archived_at","status","billing_status",
                     "client_type","billing_start_month","connection_date","phone","email"),
        "invoices":("id","invoice_number","customer_id","package_id","amount","status","issue_date","due_date",
                    "notes","billing_period","billing_run_id"),
        "monthly_billing_settings":("id","enabled","generation_mode","fixed_billing_day","invoice_due_day","notify_sms","notify_email"),
        "invoice_generation_runs":("id","run_id","billing_period","due_date","initiated_by_name","initiated_by_email",
                                   "source","invoice_count","total_amount","sms_requested","email_requested"),
        "invoice_notification_queue":("id","invoice_id","channel"),
    },
    CLIENT_SALES:{
        "inventory_pos_documents":("id","tenant_id","kind"),
        "accounting_vouchers":("id",),
        "accounting_journal_corrections":("id","original_voucher_id","replacement_voucher_id"),
    },
    "2026-12-20-bkash-tokenized-v2.sql":{"customers":("id",),"invoices":("id",),"payment_merchant_accounts":("id",)},
    "2026-12-20-bkash-v2-credential-controls.sql":{"customers":("id",),"invoices":("id",)},
    "2026-12-06-unified-configuration.sql":{"config_options":("id","category","name","code","description","status"),"packages":("id",),"customers":("id","district","upazila")},
    "2026-12-02-collector-automation.sql":{
        "staff":("id",),
        "nms_alert_events":("id","rule_id","entity_kind","entity_key","resolved_at"),
    },
    "2026-12-02-mikrotik-agent-operations.sql":{
        "staff":("id",),"customers":("id",),"erp_mikrotik_routers":("id",),"mikrotik_agent_commands":("id",),
    },
    "2026-12-03-vpn-node-registry.sql":{"staff":("id",)},
    "2026-12-03-vpn-node-authorities.sql":{"staff":("id",)},
    "2026-12-10-router-verification-clock.sql":{"erp_mikrotik_routers":("id","updated_at")},
}
TOKENS=re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|\[([^\]]+)\]|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[^\s]""")
CREATE=re.compile(r"CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER|VIEW)\s+IF\s+NOT\s+EXISTS\s+([a-z_0-9]+)",re.I)
COLUMN="staff_passkey_required"
def norm(sql):
    tokens=[m[0] if m[0].startswith(("'",'"',"[")) else m[0].lower() for m in TOKENS.finditer(sql.strip().rstrip(";"))]
    if tokens[:1]==["create"] and "exists" in tokens[:7]:
        i=tokens.index("exists")
        if tokens[i-2:i+1]==["if","not","exists"]:
            del tokens[i-2:i+1]
    return tokens
def statements(name):
    if name not in RELEASE and name != SMS_COMPAT:
        raise ValueError("Unreviewed release migration "+name)
    source=(MIGRATIONS/name).read_bytes()
    digest=REVIEWED_SHA256.get(name)
    if digest and hashlib.sha256(source).hexdigest()!=digest:
        raise ValueError("Reviewed migration digest differs: "+name)
    buffer=[]
    for line in source.decode("utf-8").splitlines(keepends=True):
        if line.lstrip().startswith("--"):
            continue
        buffer.append(line)
        statement="".join(buffer).strip()
        if statement.endswith(";") and sqlite3.complete_statement(statement):
            if len(statement.encode("utf-8"))>100_000:
                raise ValueError("Reviewed statement exceeds the D1 byte limit: "+name)
            yield statement
            buffer.clear()
    if "".join(buffer).strip():
        raise ValueError("Incomplete source migration "+name)

def check_prerequisites(cx,file):
    for table,required in PREREQUISITES.get(file,{}).items():
        kind=cx.execute("SELECT type FROM sqlite_schema WHERE name=? COLLATE NOCASE",(table,)).fetchone()
        columns=cx.execute("PRAGMA table_info("+table+")").fetchall()
        present={column[1] for column in columns}
        primary=[column[1] for column in columns if column[5]]
        if not kind or kind[0]!="table" or not set(required)<=present or primary!=["id"]:
            raise ValueError("Missing or incompatible migration prerequisite: "+table)
    if file==ACTIVATION:
        cx.execute("SELECT key,value FROM settings LIMIT 0")
        if not cx.execute("SELECT 1 FROM monthly_billing_settings WHERE id=1 AND enabled=1").fetchone():
            raise ValueError("Activation billing requires an enabled billing schedule")
    if file==CLIENT_SALES:
        cx.execute("SELECT document_id,line_minor FROM inventory_pos_lines LIMIT 0")
        cx.execute("SELECT id,tenant_id,posted_on,reference,actor_id,net_minor,vat_minor,sd_minor,posting_sign,reversed_by_reference,kind FROM accounting_journal_documents LIMIT 0")
    if file=="2026-12-02-collector-automation.sql" and not cx.execute(
        "SELECT 1 FROM sqlite_schema WHERE name='nms_collector_host_open_alert' COLLATE NOCASE").fetchone():
        # Match SQLite UNIQUE's null semantics. Never delete or merge prior
        # alerts to make the new index fit an unexpected production database.
        if cx.execute("SELECT 1 FROM nms_alert_events WHERE entity_kind='collector_host' AND resolved_at IS NULL "
                      "AND rule_id IS NOT NULL AND entity_key IS NOT NULL "
                      "GROUP BY rule_id,entity_kind,entity_key HAVING count(*)>1 LIMIT 1").fetchone():
            raise ValueError("Conflicting unresolved collector-host alerts prevent the reviewed unique index")

def verify_studio_templates(cx, tracked):
    """Verify immutable installation templates. Tenant edits live in separate tables."""
    if STUDIO[1] in tracked and STUDIO[0] not in tracked:
        raise ValueError("Studio Inspector ledger requires the Master Studio migration")
    table=cx.execute("SELECT type FROM sqlite_schema WHERE name='studio_default' COLLATE NOCASE").fetchone()
    if not table:
        if any(name in tracked for name in STUDIO):
            raise ValueError("Tracked Studio migration missing template table")
        return
    if table[0]!="table":
        raise ValueError("Existing object differs: studio_default")
    # Seed writes must not execute a pre-existing, unreviewed trigger on this table.
    if cx.execute("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name='studio_default' COLLATE NOCASE LIMIT 1").fetchone():
        raise ValueError("Unexpected trigger on Studio template table")
    # Match only reviewed keys. A bounded read returns at most one mismatch and
    # never fetches tenant data or exports any template contents from production.
    compare="""SELECT json_extract(j.value,'$[0]'),json_extract(j.value,'$[1]'),d.kind IS NULL
        FROM json_each(?) AS j LEFT JOIN studio_default AS d
        ON d.kind=json_extract(j.value,'$[0]') AND d.id=json_extract(j.value,'$[1]')
        WHERE (d.kind IS NULL AND ?='1') OR (d.kind IS NOT NULL AND
        (d.en IS NOT json_extract(j.value,'$[2]') OR d.bn IS NOT json_extract(j.value,'$[3]')
        OR d.spec IS NOT json_extract(j.value,'$[4]') OR d.sort_order IS NOT json_extract(j.value,'$[5]')))
        LIMIT 1"""
    seen=set()
    with closing(sqlite3.connect(":memory:")) as reference:
        for name in STUDIO:
            if name not in RELEASE:
                continue
            for stmt in statements(name):
                reference.execute(stmt)
            # Both files intentionally use INSERT OR IGNORE on overlapping keys.
            # Only new keys belong to the later migration's ledger entry.
            rows=reference.execute("SELECT kind,id,en,bn,spec,sort_order FROM studio_default ORDER BY kind,id")
            fresh=[row for row in rows if row[:2] not in seen]
            seen.update(row[:2] for row in fresh)
            for start in range(0,len(fresh),256):
                expected=json.dumps(fresh[start:start+256],ensure_ascii=False,separators=(",",":"))
                mismatch=cx.execute(compare,(expected,"1" if name in tracked else "0")).fetchone()
                if mismatch:
                    reason="Tracked Studio migration missing template" if mismatch[2] else "Existing Studio template differs"
                    raise ValueError(f"{reason}: {name} ({mismatch[0]}, {mismatch[1]})")

def plan_statements(cx):
    output=[]
    studio_ledger=set()
    suite_tracked=PAYMENT_SUITE in RELEASE and bool(cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(PAYMENT_SUITE,)).fetchone())
    for file in RELEASE:
        if file == SMS_LOGS:
            # A pre-existing customer history table must never be renamed or overwritten.
            row=cx.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='sms_logs'").fetchone()
            legacy=bool(row and hashlib.sha256(" ".join(row[0].split()).encode()).hexdigest()==LEGACY_SMS_SCHEMA)
            other=SMS_LOGS if legacy else SMS_COMPAT
            if cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(other,)).fetchone():
                raise ValueError("SMS ledger conflicts with the installed table")
            if legacy:
                file=SMS_COMPAT
        pending=[]
        check_prerequisites(cx,file)
        tracked=cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone()
        if tracked and file in STUDIO:
            studio_ledger.add(file)
        for stmt in statements(file):
            m=CREATE.match(stmt)
            if m:
                kind,name=m.groups()
                if kind.lower()=="view" and (file,name) not in (
                    (ACTIVATION,"first_service_cycle"),(CLIENT_SALES,"pos_recorded_cash")):
                    raise ValueError("Unreviewed release view "+name)
                row=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE",(name,)).fetchone()
                if not row:
                    if name=="bkash_v2_live_invoice_active" and file==BKASH_V2[0] and suite_tracked:
                        continue  # Exact replacement is verified by the tracked suite migration below.
                    pending.append(stmt)
                elif row[0]!=kind.lower() or norm(row[1])!=norm(stmt):
                    raise ValueError("Existing object differs: "+name)
            elif file==PAYMENT_SUITE and stmt=="DROP INDEX IF EXISTS bkash_v2_live_invoice_active;":
                if not tracked or cx.execute("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='bkash_v2_live_invoice_active'").fetchone():
                    pending.append(stmt)
            elif stmt.startswith("ALTER TABLE hrm_staff_account_controls ADD COLUMN "+COLUMN+" "):
                columns=cx.execute("PRAGMA table_info(hrm_staff_account_controls)").fetchall()
                if not columns:
                    raise ValueError("Missing canonical account controls")
                col=next((v for v in columns if v[1]==COLUMN),None)
                if col is None:
                    pending.append(stmt)
                else:
                    table_sql=cx.execute("SELECT sql FROM sqlite_schema WHERE name='hrm_staff_account_controls'").fetchone()[0]
                    constraint=norm(stmt[stmt.index(COLUMN):])
                    full=norm(table_sql)
                    if (col[2].upper(),col[3],col[4])!=("INTEGER",1,"0") or not any(full[i:i+len(constraint)]==constraint for i in range(len(full))):
                        raise ValueError("Existing passkey column definition differs")
            elif file=="2026-12-10-router-verification-clock.sql" and stmt=="ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_config_at TEXT;":
                col=next((v for v in cx.execute("PRAGMA table_xinfo(erp_mikrotik_routers)").fetchall() if v[1]=="connection_config_at"),None)
                if col is None:
                    pending.append(stmt)
                elif (col[2].upper(),col[3],col[4],col[5],col[6])!=("TEXT",0,None,0,0):
                    raise ValueError("Existing router verification clock definition differs")
            elif file=="2026-12-10-router-verification-clock.sql" and stmt=="UPDATE erp_mikrotik_routers SET connection_config_at=updated_at WHERE connection_config_at IS NULL;":
                if not tracked:
                    pending.append(stmt)
            elif file=="2026-12-06-unified-configuration.sql" and (stmt.startswith("WITH defaults(category,name,code,description) AS (VALUES") or stmt=="INSERT OR IGNORE INTO configuration_seed_history(version) VALUES(1);"):
                # statements() verified the entire migration against its reviewed digest.
                if not tracked:
                    pending.append(stmt)
            elif file in STUDIO and re.match(r"INSERT OR IGNORE INTO studio_default\(kind,id,en,bn(?:,spec(?:,sort_order)?)?\) VALUES\s*\(",stmt):
                if not tracked:
                    pending.append(stmt)
            else:
                raise ValueError("Unrecognized release statement in "+file)
        if tracked and pending:
            raise ValueError("Ledger/schema mismatch for "+file)
        if not tracked:
            pending.append("INSERT INTO d1_migrations(name) SELECT '"+file+"' WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name='"+file+"');")
        output.extend(pending)
    if any(name in RELEASE for name in STUDIO):
        verify_studio_templates(cx,studio_ledger)
    return output

def master_statements(name):
    # The reviewed source hash covers every byte; parse complete SQL statements,
    # including multiple statements on one line, never split trigger bodies.
    if name not in MASTER_ADDITIONS:
        raise ValueError("Unreviewed master migration "+name)
    source=(MIGRATIONS/name).read_bytes()
    if hashlib.sha256(source).hexdigest()!=MASTER_SHA256[name]:
        raise ValueError("Reviewed migration digest differs: "+name)
    source="\n".join(line for line in source.decode("utf-8").splitlines() if not line.lstrip().startswith("--"))
    start=0
    for i,char in enumerate(source):
        if char==";" and sqlite3.complete_statement(source[start:i+1]):
            statement=source[start:i+1].strip();start=i+1
            if len(statement.encode("utf-8"))>100_000:
                raise ValueError("Reviewed statement exceeds the D1 byte limit: "+name)
            yield statement
    if source[start:].strip():
        raise ValueError("Incomplete source migration "+name)


def check_master_column(cx,file,stmt,tracked):
    match=re.fullmatch(r"ALTER TABLE ([a-z_0-9]+) ADD COLUMN ([a-z_0-9]+) (.+);",stmt,re.I|re.S)
    if not match or file not in MASTER_COLUMN_FILES:
        raise ValueError("Unreviewed master column statement: "+file)
    table,column,definition=match.groups()
    if table not in {"invoices","btrc_upstream_records"}:
        raise ValueError("Unreviewed master column table: "+table)
    columns=cx.execute("PRAGMA table_xinfo("+table+")").fetchall()
    row=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE",(table,)).fetchone()
    if not row or row[0]!="table" or not columns:
        raise ValueError("Missing master column prerequisite: "+table)
    col=next((v for v in columns if v[1].lower()==column.lower()),None)
    if not tracked:
        if col is not None:
            raise ValueError("Untracked master column already exists: "+table+"."+column)
        return True
    with closing(sqlite3.connect(":memory:")) as reference:
        others=['"'+v[1].replace('"','""')+'"' for v in columns if v[1].lower()!=column.lower()]
        reference.execute("CREATE TABLE dummy("+",".join(others)+")")
        reference.execute("ALTER TABLE dummy ADD COLUMN "+column+" "+definition)
        expected=reference.execute("PRAGMA table_xinfo(dummy)").fetchall()[-1]
    constraint=norm(column+" "+definition)
    full=norm(row[1])
    if col is None or tuple(col[1:])!=tuple(expected[1:]) or not any(full[i:i+len(constraint)]==constraint for i in range(len(full))):
        raise ValueError("Existing master column definition differs: "+table+"."+column)
    return False


def check_master_permissions(cx,file,stmt,tracked):
    if file not in MASTER_PERMISSION_FILES:
        raise ValueError("Unreviewed master permission seed: "+file)
    if stmt.startswith("INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)"):
        # The pinned SQL grants only the new permission keys to existing admin roles.
        # Later legitimate owner changes to role grants must not be rewritten.
        return not tracked
    if not stmt.startswith("INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES"):
        raise ValueError("Unreviewed master permission seed: "+file)
    with closing(sqlite3.connect(":memory:")) as reference:
        reference.execute("CREATE TABLE permissions(permission_key TEXT PRIMARY KEY,module TEXT,action TEXT,description TEXT)")
        reference.execute(stmt)
        expected=reference.execute("SELECT permission_key,module,action,description FROM permissions ORDER BY permission_key").fetchall()
    if not expected:
        raise ValueError("Empty master permission seed")
    if not tracked and cx.execute("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('permissions','role_permissions') LIMIT 1").fetchone():
        raise ValueError("Unexpected trigger on master permission seed tables")
    for permission in expected:
        current=cx.execute("SELECT permission_key,module,action,description FROM permissions WHERE permission_key=?",(permission[0],)).fetchone()
        if (tracked and (not current or tuple(current)!=permission)) or (not tracked and current):
            raise ValueError("Master permission seed state differs: "+permission[0])
    return not tracked


def master_plan_statements(cx):
    # Historical reviewed release plan remains mandatory. Every new migration is
    # either wholly absent or already tracked and definition-verified; no partial repair.
    for file in RELEASE:
        if file in (ACTIVATION, CLIENT_SALES):
            continue
        names=(SMS_LOGS,SMS_COMPAT) if file==SMS_LOGS else (file,)
        if not any(cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(name,)).fetchone() for name in names):
            raise ValueError("Historical migration is missing; not in approved master release: "+file)
    for file in (ACTIVATION,CLIENT_SALES):
        if cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone():
            continue
        for stmt in statements(file):
            match=CREATE.match(stmt)
            if match and cx.execute("SELECT 1 FROM sqlite_schema WHERE name=? COLLATE NOCASE",(match.group(2),)).fetchone():
                raise ValueError("Untracked master object already exists: "+match.group(2))
    output=plan_statements(cx)
    for file in MASTER_ADDITIONS:
        tracked=bool(cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone())
        pending=[]
        for stmt in master_statements(file):
            m=CREATE.match(stmt)
            if m:
                kind,name=m.groups();kind=kind.lower()
                if kind=="view":
                    raise ValueError("Unreviewed master view: "+name)
                row=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE",(name,)).fetchone()
                if tracked:
                    if not row or row[0]!=kind or norm(row[1])!=norm(stmt):
                        raise ValueError("Ledger/schema mismatch for "+file+": "+name)
                elif row:
                    raise ValueError("Untracked master object already exists: "+name)
                else:
                    pending.append(stmt)
            elif stmt.upper().startswith("ALTER TABLE "):
                if check_master_column(cx,file,stmt,tracked):pending.append(stmt)
            elif stmt.startswith("INSERT OR IGNORE INTO "):
                if check_master_permissions(cx,file,stmt,tracked):pending.append(stmt)
            else:
                raise ValueError("Unrecognized master release statement in "+file)
        if not tracked:
            pending.append("INSERT INTO d1_migrations(name) SELECT '"+file+"' WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name='"+file+"');")
        output.extend(pending)
    verify_d1_column_capacity(cx,output)
    return output

def verify_d1_column_capacity(cx,output):
    # D1 limits each table to 100 columns, unlike offline SQLite. Check the
    # aggregate proposed additions (not only each ALTER in isolation).
    additions={}
    for stmt in output:
        match=re.match(r"ALTER TABLE ([a-z_0-9]+) ADD COLUMN ",stmt,re.I)
        if match:
            table=match.group(1)
            additions[table]=additions.get(table,0)+1
    for table,count in additions.items():
        current=len(cx.execute("PRAGMA table_xinfo("+table+")").fetchall())
        if not current or current+count>100:
            raise ValueError("D1 table column limit would be exceeded: "+table)

def plan(cx):
    return "\n".join(plan_statements(cx))
if __name__=="__main__":
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True) as cx:
        print(plan(cx))
