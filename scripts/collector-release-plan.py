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
BANDWIDTH=("2026-12-22-bandwidth-buy.sql","2026-12-22-bandwidth-sale.sql")
RELEASE=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql","2026-12-09-collector-host-control.sql",
         "2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql",
         "2026-12-03-vpn-node-registry.sql","2026-12-03-vpn-node-authorities.sql","2026-12-10-router-verification-clock.sql","2026-12-06-unified-configuration.sql",
         "2026-12-12-commercial-licenses.sql", *STUDIO, *BKASH_V2, PAYMENT_SUITE, RELIABILITY, *BANDWIDTH)
# These are the explicitly reviewed additions to the installed release bundle.
# No glob, pending-directory scan or arbitrary migration input expands this set.
REVIEWED_SHA256={
    BANDWIDTH[0]:"ecbfb81d3e63c514dbd4b1fe68d9eed3f029adf19bd2eb0f3f2ca05a22c88293",
    BANDWIDTH[1]:"a6299f2a24da1a936a1443e8db3163ca3774c471f53944435854972f5d36f67b",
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
PREREQUISITES={
    BANDWIDTH[0]:{
        "staff":("id","name","role","is_active"),"bw_providers":("id","name","company","contact_person","phone","email","status","bandwidth_mbps","cost_per_mbps","monthly_cost"),
        "finance_accounts":("id","account_name","status","branch_id","pop_id"),
        "accounting_vouchers":("id","tenant_id","reference","kind","counterparty","net_minor","vat_minor","sd_minor","vendor_invoice"),
        "accounting_journal_corrections":("id","tenant_id","original_voucher_id","replacement_voucher_id"),
        "accounting_journal_reversals":("id","tenant_id","original_voucher_id","reference"),
    },
    BANDWIDTH[1]:{
        "staff":("id","name","role","is_active"),"pops":("id","name","branch_id","pop_code","status","archived_at"),"bw_resellers":("id","name","status"),
        "finance_accounts":("id","account_name","account_type","status","branch_id","pop_id"),
        "finance_ledger_entries":("id","account_id","direction","amount","currency","entry_type","reference_type","reference_id","description","created_by","created_at","branch_id","pop_id"),
        "accounting_vouchers":("id","tenant_id","reference","posted_on","kind","counterparty","net_minor","vat_minor","sd_minor","return_note","source_entry","actor_id"),
        "accounting_journal_reversals":("id","tenant_id","reference","original_voucher_id","posted_on","reason","actor_id"),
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
CREATE=re.compile(r"CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+([a-z_0-9]+)",re.I)
COLUMN="staff_passkey_required"
def norm(sql):
    tokens=[m[0] if m[0].startswith(("'",'"',"[")) else m[0].lower() for m in TOKENS.finditer(sql.strip().rstrip(";"))]
    if tokens[:1]==["create"] and "exists" in tokens[:7]:
        i=tokens.index("exists")
        if tokens[i-2:i+1]==["if","not","exists"]:
            del tokens[i-2:i+1]
    return tokens
def statements(name):
    if name not in RELEASE:
        raise ValueError("Unreviewed release migration "+name)
    source=(MIGRATIONS/name).read_bytes()
    if name in REVIEWED_SHA256 and hashlib.sha256(source).hexdigest()!=REVIEWED_SHA256[name]:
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
    if file in BANDWIDTH:
        # Canonical journals may include views and composite-key scope tables.
        required={"accounting_journal_documents":("view",("id","tenant_id","reference","net_minor","vat_minor","source_entry","posting_sign","reversed_by_reference")),
                  "enterprise_staff_scopes":("view",("staff_id","branch_id","pop_id")),
                  "staff_branch_scopes":("table",("staff_id","branch_id","pop_id")),
                  "staff_direct_pop_scopes":("table",("staff_id","pop_id")),
                  "accounting_journal_seals":("table",("voucher_id",)),
                  "accounting_postings":("table",("voucher_id","account","amount_minor"))}
        for name,(expected_kind,columns) in required.items():
            kind=cx.execute("SELECT type FROM sqlite_schema WHERE name=? COLLATE NOCASE",(name,)).fetchone()
            present={column[1] for column in cx.execute("PRAGMA table_info("+name+")").fetchall()}
            if not kind or kind[0]!=expected_kind or not set(columns)<=present:
                raise ValueError("Missing or incompatible migration prerequisite: "+name)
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
        pending=[]
        check_prerequisites(cx,file)
        tracked=cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone()
        if tracked and file in STUDIO:
            studio_ledger.add(file)
        for stmt in statements(file):
            m=CREATE.match(stmt)
            if m:
                kind,name=m.groups()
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

def plan(cx):
    return "\n".join(plan_statements(cx))
if __name__=="__main__":
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True) as cx:
        print(plan(cx))
