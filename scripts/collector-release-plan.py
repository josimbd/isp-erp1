#!/usr/bin/env python3
"""Print the reviewed SQL still needed by an isolated SQLite copy of the ERP."""
import hashlib
import re
import sqlite3
import sys
from pathlib import Path

MIGRATIONS=Path(__file__).resolve().parents[1]/"migrations"
APPROVAL="2026-12-11-daily-collection-admin-approval.sql"
RELEASE=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql","2026-12-09-collector-host-control.sql",
         "2026-12-02-collector-automation.sql","2026-12-02-mikrotik-agent-operations.sql",
         "2026-12-03-vpn-node-registry.sql","2026-12-03-vpn-node-authorities.sql","2026-12-10-router-verification-clock.sql","2026-12-06-unified-configuration.sql",
         APPROVAL,"2026-12-08-expired-profile-lifecycle.sql")
# These are the explicitly reviewed additions to the installed release bundle.
# No glob, pending-directory scan or arbitrary migration input expands this set.
REVIEWED_SHA256={
    APPROVAL:"0575724191bca4f5137169137cfb331cc4b82dbd7276ac5a39c19a863259f5e0",
    "2026-12-06-unified-configuration.sql":"73183a55097fe53a1e9d6e5d8565700fae0f1004d208950d7e737b5e7215fe0a",
    "2026-12-02-collector-automation.sql":"f03b7d3ed99e8f86b9e56be8c62513e7a723a928d2e253626b0e292a0caaefea",
    "2026-12-02-mikrotik-agent-operations.sql":"692ca298c050a524828bed775535e6fc5ce91c859fb39a67fee731aaab7943bd",
    "2026-12-03-vpn-node-registry.sql":"1509b201cfc7f3c143859916328a73829a0e2a0e1ec14c75f4751dcaaf6dd53a",
    "2026-12-03-vpn-node-authorities.sql":"1e7654fa6130a887a6b93b89402fa19451825e44b921ea2229dc7705252f9c1c",
    "2026-12-10-router-verification-clock.sql":"4d9961ddc31c370938d5794ac635b8a16be60272352bd0896fdb4358b96ab025",
    "2026-12-08-expired-profile-lifecycle.sql":"6b7824f5bff5be6fc634d83da0fa4ddd435bcb968d84f0a4427d1bdf62ada9d5",
}
PREREQUISITES={
    APPROVAL:{
        "staff":("id","role","is_active"),
        "payments":("id","customer_id","invoice_id","transaction_id","entry_by","received_by","payment_status","approved_by","approved_at"),
        "payment_reference_registry":("id","source_type","source_id","normalized_reference"),
        "unmatched_payments":("id","transaction_reference","status","assigned_customer_id","assigned_invoice_id"),
    },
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
    "2026-12-08-expired-profile-lifecycle.sql":{
        "staff":("id",),"customers":("id",),"erp_mikrotik_routers":("id",),"mikrotik_agent_commands":("id",),
    },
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
    if file=="2026-12-02-collector-automation.sql" and not cx.execute(
        "SELECT 1 FROM sqlite_schema WHERE name='nms_collector_host_open_alert' COLLATE NOCASE").fetchone():
        # Match SQLite UNIQUE's null semantics. Never delete or merge prior
        # alerts to make the new index fit an unexpected production database.
        if cx.execute("SELECT 1 FROM nms_alert_events WHERE entity_kind='collector_host' AND resolved_at IS NULL "
                      "AND rule_id IS NOT NULL AND entity_key IS NOT NULL "
                      "GROUP BY rule_id,entity_kind,entity_key HAVING count(*)>1 LIMIT 1").fetchone():
            raise ValueError("Conflicting unresolved collector-host alerts prevent the reviewed unique index")

# Only the original 0012 guard and the exact observed legacy context-enabled
# guard may be replaced. The latter was read from the live schema without a write.
# A missing/unknown trigger, unexpected table, nonempty context, or drift in a
# tracked migration is never repaired by guessing or dropping other objects.
APPROVAL_LEGACY_GUARD="21d8cd5b3e3bb3336d3ea0e833134a8621af2cb21853e91195ae40e624f78477"
APPROVAL_CONTEXT_GUARD="b1f4206747515c0113f81c5e6efc85321c14080669aea673b9f3bf335944515c"

def plan_daily_collection(cx, tracked):
    source=list(statements(APPROVAL))
    if len(source)!=3 or source[1]!="DROP TRIGGER IF EXISTS trg_payment_no_self_approval;" or not source[2].startswith("CREATE TRIGGER IF NOT EXISTS trg_payment_no_self_approval\n"):
        raise ValueError("Unexpected reviewed Daily Collection migration structure")
    context=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name='daily_collection_review_context' COLLATE NOCASE").fetchone()
    guard=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name='trg_payment_no_self_approval' COLLATE NOCASE").fetchone()
    if context and (context[0]!="table" or norm(context[1])!=norm(source[0])):
        raise ValueError("Existing object differs: daily_collection_review_context")
    if context and cx.execute("SELECT 1 FROM daily_collection_review_context LIMIT 1").fetchone():
        raise ValueError("Daily Collection review context is not empty")
    if not guard or guard[0]!="trigger" or not guard[1]:
        raise ValueError("Missing or incompatible Daily Collection approval trigger")
    if norm(guard[1])==norm(source[2]):
        if not context:
            raise ValueError("Daily Collection approval trigger has no review context")
        return []
    if tracked:
        raise ValueError("Ledger/schema mismatch for "+APPROVAL)
    previous=hashlib.sha256(chr(31).join(norm(guard[1])).encode()).hexdigest()
    if previous not in (APPROVAL_LEGACY_GUARD,APPROVAL_CONTEXT_GUARD):
        raise ValueError("Existing object differs: trg_payment_no_self_approval")
    if previous==APPROVAL_CONTEXT_GUARD and not context:
        raise ValueError("Daily Collection approval trigger has no review context")
    return ([] if context else [source[0]])+source[1:]

def plan_statements(cx):
    output=[]
    for file in RELEASE:
        pending=[]
        check_prerequisites(cx,file)
        tracked=cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone()
        if file==APPROVAL:
            pending.extend(plan_daily_collection(cx,tracked))
        for stmt in (() if file==APPROVAL else statements(file)):
            m=CREATE.match(stmt)
            if m:
                kind,name=m.groups()
                row=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE",(name,)).fetchone()
                if not row:
                    pending.append(stmt)
                elif row[0]!=kind.lower() or norm(row[1])!=norm(stmt):
                    raise ValueError("Existing object differs: "+name)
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
            else:
                raise ValueError("Unrecognized release statement in "+file)
        if tracked and pending:
            raise ValueError("Ledger/schema mismatch for "+file)
        if not tracked:
            pending.append("INSERT INTO d1_migrations(name) SELECT '"+file+"' WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name='"+file+"');")
        output.extend(pending)
    return output

def plan(cx):
    return "\n".join(plan_statements(cx))
if __name__=="__main__":
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True) as cx:
        print(plan(cx))
