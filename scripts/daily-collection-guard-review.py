"""Review-only, read-only plan for the missing Daily Collection database guard.

No production D1 access, release allowlist, connection or CLI is provided.
The caller must validate an isolated schema inside a transaction before using
this plan. A trigger replacement is not approved for a live environment.
"""
from pathlib import Path
import re
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
CANDIDATE = ROOT / "scripts/fixtures/daily-collection-review-v2.sql"
INSTALLED_FIXTURE = ROOT / "scripts/fixtures/daily-collection-review.sql"
LEGACY = ROOT / "migrations/0012_rbac_payment_approvals.sql"
TOKEN = re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|\[[^\]]+\]|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[^\s]""")
OBJECT = re.compile(r"CREATE\s+(TABLE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_0-9]+)", re.I)
SELF = "trg_payment_no_self_approval"
CONTEXT = "daily_collection_review_context"
OLD_SCOPE = "daily_collection_scoped_review"

REQUIRED = {
    "staff": ("id","role","is_active"),
    "payments": ("id","customer_id","invoice_id","payment_status","approved_by","approved_at","entry_by","received_by",
                "transaction_id","payment_method","amount","advance_amount","discount_amount"),
    "invoices": ("id","customer_id","status","archived_at"),
    "customers": ("id","package_id","mikrotik_router_id","archived_at"),
    "packages": ("id","mikrotik_router_id"),
    "erp_mikrotik_routers": ("id","is_active","branch_id","pop_id"),
    "customer_network_devices": ("customer_id","router_id","status"),
    "enterprise_staff_scopes": ("staff_id","branch_id","pop_id"),
    "staff_branch_scopes": ("staff_id","branch_id","pop_id"),
    "staff_direct_pop_scopes": ("staff_id","pop_id"),
    "staff_role_assignments": ("staff_id","role_id"),
    "roles": ("id","role_key"),
    "payment_settlements": ("payment_id",),
    "payment_reference_registry": ("source_type","source_id","normalized_reference"),
    "unmatched_payments": ("transaction_reference","status","assigned_customer_id","assigned_invoice_id"),
}


def normalized(sql):
    tokens = [t if t.startswith(("'", '"', "[")) else t.lower() for t in TOKEN.findall(sql.strip().rstrip(";"))]
    if tokens[0:2] in (["create", "table"], ["create", "trigger"]) and tokens[2:5] == ["if", "not", "exists"]:
        del tokens[2:5]
    return tokens


def objects(path):
    result = {}
    pending = ""
    for line in path.read_text(encoding="utf-8").splitlines(keepends=True):
        if line.lstrip().startswith("--"):
            continue
        pending += line
        if not sqlite3.complete_statement(pending):
            continue
        stmt, pending = pending.strip(), ""
        match = OBJECT.match(stmt)
        if match:
            kind, name = match.groups()
            if name in result:
                raise ValueError("Duplicated review object")
            result[name] = (kind.lower(), stmt)
    if pending.strip():
        raise ValueError("Incomplete review SQL")
    return result


def installed(cx, name):
    return cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE", (name,)).fetchone()


def same(row, expected):
    return bool(row and expected and row[0] == expected[0] and normalized(row[1]) == normalized(expected[1]))


def plan_guard_review(cx):
    for name, cols in REQUIRED.items():
        actual = {row[1] for row in cx.execute(f"PRAGMA table_info({name})")}
        if not set(cols) <= actual:
            raise ValueError("Missing reviewed dependency: " + name)
    desired = objects(CANDIDATE)
    current = objects(INSTALLED_FIXTURE)
    legacy = objects(LEGACY)
    ctx, old = installed(cx, CONTEXT), installed(cx, SELF)
    if ctx:
        if not same(ctx, current[CONTEXT]):
            raise ValueError("Unknown existing review context shape")
        if cx.execute("SELECT 1 FROM daily_collection_review_context LIMIT 1").fetchone():
            raise ValueError("Review context is not empty")
    if not any(same(old, baseline) for baseline in (legacy[SELF], current[SELF], desired[SELF])):
        raise ValueError("Unknown predecessor self-review trigger")
    if not ctx and (same(old, current[SELF]) or same(old, desired[SELF])):
        raise ValueError("Installed self-review trigger missing its context")
    old_scope = installed(cx, OLD_SCOPE)
    if old_scope and not same(old_scope,current[OLD_SCOPE]):
        raise ValueError("Unknown existing scoped review trigger")
    for name in ("daily_collection_context_admission_v2","daily_collection_context_immutable_v2","daily_collection_staff_scope_v2"):
        row = installed(cx,name)
        if row and not same(row,desired[name]):
            raise ValueError("Unknown existing review guard: " + name)
    # Unknown additional triggers on the context could perform side effects.
    if ctx:
        allowed = {"daily_collection_context_admission_v2","daily_collection_context_immutable_v2"}
        for (name,) in cx.execute("SELECT name FROM sqlite_schema WHERE type='trigger' AND tbl_name=?", (CONTEXT,)):
            if name not in allowed:
                raise ValueError("Unexpected review context trigger")
    statements = []
    for name,(kind,stmt) in desired.items():
        row=installed(cx,name)
        if name==SELF and not same(row,desired[name]):
            # Only the exact known legacy/installed trigger is eligible.
            statements.extend(["DROP TRIGGER trg_payment_no_self_approval;",stmt])
        elif not row:
            statements.append(stmt)
    return statements
