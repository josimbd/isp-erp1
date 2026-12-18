import csv
import io
import ipaddress
import os
import json
import hmac
import hashlib
import http.client
import time
import logging
import re
import stat
import threading
import sqlite3
import socket
import shutil
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = os.environ.get("COLLECTOR_DB_PATH", "/data/receiver.db")
TOKEN = os.environ["COLLECTOR_TOKEN"]
MAX_BODY = 1024 * 1024
READ_TIMEOUT_SECONDS = 10
TELEMETRY_FAMILIES = {"ping", "bandwidth", "nms", "switch", "btrc", "pppoe", "olt", "router_snapshot", "pppoe_card", "pppoe_summary"}
TELEMETRY_MAX_BYTES = 120 * 1024 * 1024
TELEMETRY_RETENTION_DAYS = 30
MAX_TELEMETRY_PAYLOAD = 8192
MAX_QUERY_ROWS = 500
MAX_EXPORT_PAYLOAD = 4 * 1024 * 1024
MIN_FREE_BYTES = 256 * 1024 * 1024
HISTORY_SNAPSHOT = os.environ.get("COLLECTOR_HISTORY_SNAPSHOT")
INGEST_QUEUE = os.environ.get("COLLECTOR_STANDBY_INGEST_QUEUE")
HISTORY_ENDPOINTS = {
    "/telemetry", "/nms-history", "/ping-history", "/bandwidth-graph",
    "/pppoe-usage", "/pppoe-history",
}

class EventConflict(ValueError):
    """An immutable event ID was reused for different event content."""

def reject_nonfinite(value):
    raise ValueError("Non-finite JSON number")

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON object key")
        result[key] = value
    return result

def parse_event(raw):
    return json.loads(raw, parse_constant=reject_nonfinite, object_pairs_hook=unique_object)

def canonical_event(event):
    return json.dumps(event, sort_keys=True, separators=(",", ":"), allow_nan=False)

def connect():
    db = sqlite3.connect(DB, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    # An ACK is emitted only after SQLite has durably committed the event.
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""
        CREATE TABLE IF NOT EXISTS events (
            event_id TEXT PRIMARY KEY,
            source TEXT NOT NULL,
            payload TEXT NOT NULL,
            received_at TEXT NOT NULL
        )
    """)
    db.commit()
    return db

def persist_event(event):
    payload = canonical_event(event)
    now = datetime.now(timezone.utc).isoformat()
    # Connection context managers commit/rollback but do not close connections.
    # Close every request's connection as well as committing before its ACK.
    with closing(connect()) as db:
        with db:
            cursor = db.execute(
                "INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?)",
                (event["event_id"], event["source"], payload, now)
            )
            duplicate = cursor.rowcount != 1
            if duplicate:
                existing = db.execute(
                    "SELECT source, payload FROM events WHERE event_id=?",
                    (event["event_id"],)
                ).fetchone()
                try:
                    same_event = (existing is not None
                                  and existing[0] == event["source"]
                                  and canonical_event(parse_event(existing[1])) == payload)
                except (ValueError, TypeError, RecursionError):
                    same_event = False
                if not same_event:
                    # Never acknowledge a different event that INSERT OR IGNORE
                    # did not retain. Preserve the original and keep the sender's
                    # conflicting event pending for operator reconciliation.
                    raise EventConflict("Event ID conflict")
        return duplicate

def connect_telemetry():
    if HISTORY_SNAPSHOT:
        # The backup publisher replaces the file atomically. Each query opens
        # its own immutable snapshot, without WAL or schema initialization.
        return sqlite3.connect(Path(HISTORY_SNAPSHOT).resolve().as_uri() + "?mode=ro&immutable=1", uri=True)
    # A separate database keeps retention independent of the existing event archive.
    db = sqlite3.connect(DB + ".telemetry", timeout=10)
    # Set the mode before creating any tables. Existing databases keep their
    # format and reuse reclaimed pages until migrated with an offline VACUUM.
    db.execute("PRAGMA auto_vacuum=INCREMENTAL")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA max_page_count=32768")
    db.execute("PRAGMA journal_size_limit=8388608")
    db.execute("""
        CREATE TABLE IF NOT EXISTS telemetry (
            family TEXT NOT NULL, source TEXT NOT NULL, event_id TEXT NOT NULL,
            received_at TEXT NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY(family, source, event_id)
        )
    """)
    db.execute("CREATE INDEX IF NOT EXISTS telemetry_received ON telemetry(received_at)")
    db.execute("CREATE INDEX IF NOT EXISTS telemetry_family_received ON telemetry(family,received_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS telemetry_policy (
        id INTEGER PRIMARY KEY CHECK(id=1), retention_days INTEGER NOT NULL,
        max_bytes INTEGER NOT NULL, reserve_bytes INTEGER NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS pppoe_session_facts (
        router_id INTEGER NOT NULL, session_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
        started_at TEXT NOT NULL, observed_until TEXT NOT NULL,
        PRIMARY KEY(router_id,session_id,started_at)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS cef_import_cursor (
        name TEXT PRIMARY KEY, device INTEGER NOT NULL, inode INTEGER NOT NULL, offset INTEGER NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS pppoe_ip_facts (
        router_id INTEGER NOT NULL, session_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
        remote_ip TEXT NOT NULL, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
        PRIMARY KEY(router_id,session_id,customer_id,remote_ip,first_seen)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS pppoe_ip_lookup ON pppoe_ip_facts(router_id,remote_ip,last_seen)")
    db.execute("""CREATE TABLE IF NOT EXISTS pppoe_session_ends (
        router_id INTEGER NOT NULL, session_id TEXT NOT NULL, customer_id INTEGER NOT NULL,
        started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
        PRIMARY KEY(router_id,session_id,customer_id,started_at)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS nms_rollup_receipts (
        source TEXT NOT NULL,event_id TEXT NOT NULL,digest TEXT NOT NULL,sampled_at TEXT NOT NULL,
        PRIMARY KEY(source,event_id)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS nms_rollup_receipt_age ON nms_rollup_receipts(sampled_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS nms_rollup (
        resolution TEXT NOT NULL,device INTEGER NOT NULL,metric TEXT NOT NULL,entity TEXT NOT NULL,bucket TEXT NOT NULL,
        sample_count INTEGER NOT NULL,value_total REAL NOT NULL,min_value REAL NOT NULL,max_value REAL NOT NULL,
        PRIMARY KEY(resolution,device,metric,entity,bucket)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS nms_rollup_age ON nms_rollup(resolution,bucket)")
    db.execute("""CREATE TABLE IF NOT EXISTS nms_rollup_interfaces (
        source TEXT NOT NULL,if_index INTEGER NOT NULL,stamp TEXT NOT NULL,rx INTEGER,tx INTEGER,
        PRIMARY KEY(source,if_index)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS nms_rollup_interface_age ON nms_rollup_interfaces(stamp)")
    db.execute("""CREATE TABLE IF NOT EXISTS nms_sample_alerts (
      id INTEGER PRIMARY KEY, rule_id INTEGER NOT NULL, device_id INTEGER NOT NULL,
      entity_kind TEXT NOT NULL, entity_key TEXT NOT NULL, severity TEXT NOT NULL,
      message TEXT NOT NULL, sampled_at TEXT NOT NULL, detected_at TEXT NOT NULL, resolved_at TEXT,
      UNIQUE(rule_id,device_id,entity_kind,entity_key)
    )""")
    db.execute("CREATE INDEX IF NOT EXISTS nms_sample_alert_scope ON nms_sample_alerts(device_id, sampled_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS nms_alert_deliveries (
        alert_id INTEGER NOT NULL, detected_at TEXT NOT NULL, state TEXT NOT NULL,
        PRIMARY KEY(alert_id,detected_at)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS local_onu_observations (
      device_id INTEGER NOT NULL,pon TEXT NOT NULL,onu TEXT NOT NULL,status TEXT NOT NULL,rx REAL,
      sampled_at TEXT NOT NULL, PRIMARY KEY(device_id,pon,onu)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS local_onu_observation_age ON local_onu_observations(sampled_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS local_onu_macs (
      device_id INTEGER NOT NULL,pon TEXT NOT NULL,onu TEXT NOT NULL,mac TEXT,sampled_at TEXT NOT NULL,
      PRIMARY KEY(device_id,pon,onu)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS local_pppoe_macs (
      router_id INTEGER NOT NULL,session_id TEXT NOT NULL,customer_id INTEGER NOT NULL,mac TEXT,
      sampled_at TEXT NOT NULL,PRIMARY KEY(router_id,session_id)
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS local_pppoe_mac_lookup ON local_pppoe_macs(mac,sampled_at)")
    db.execute("""CREATE TABLE IF NOT EXISTS receiver_session_batches (
        router INTEGER NOT NULL,generation TEXT NOT NULL,expected INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,published INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(router,generation)
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS receiver_session_pages (
        router INTEGER NOT NULL,generation TEXT NOT NULL,page_offset INTEGER NOT NULL,payload TEXT NOT NULL,
        row_count INTEGER NOT NULL,
        PRIMARY KEY(router,generation,page_offset),
        FOREIGN KEY(router,generation) REFERENCES receiver_session_batches(router,generation) ON DELETE CASCADE
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS receiver_session_projection_heads (
        router INTEGER PRIMARY KEY, generation TEXT NOT NULL, expires_at INTEGER NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS receiver_customer_sessions (
        router INTEGER NOT NULL, customer INTEGER NOT NULL, username TEXT NOT NULL,
        state TEXT NOT NULL, session_id TEXT, uptime_seconds INTEGER, incarnation TEXT,
        PRIMARY KEY(router,customer),
        FOREIGN KEY(router) REFERENCES receiver_session_projection_heads(router) ON DELETE CASCADE
    ) WITHOUT ROWID""")
    db.execute("""CREATE TABLE IF NOT EXISTS receiver_session_claims (
        request TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
    ) WITHOUT ROWID""")
    db.execute("CREATE INDEX IF NOT EXISTS receiver_session_batch_expiry ON receiver_session_batches(expires_at)")
    db.execute("PRAGMA foreign_keys=ON")
    return db


RAW_SAMPLE = "NOT (family='btrc' AND source='dis-monthly')"


def telemetry_pressure(db, incoming_bytes=0):
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    free_pages = db.execute("PRAGMA freelist_count").fetchone()[0]
    page_size = db.execute("PRAGMA page_size").fetchone()[0]
    settings = db.execute("SELECT max_bytes,reserve_bytes FROM telemetry_policy WHERE id=1").fetchone()
    maximum, reserve = settings or (TELEMETRY_MAX_BYTES, MIN_FREE_BYTES)
    available = shutil.disk_usage(os.path.dirname(os.path.abspath(DB))).free
    # Keep margin for indexes, headers and WAL growth alongside the payload.
    required = incoming_bytes + 8 * page_size if incoming_bytes else 0
    return (pages - free_pages) * page_size + required > maximum or available < reserve


def rotate_telemetry(db, now, incoming_bytes=0):
    db.execute("DELETE FROM receiver_session_batches WHERE expires_at<=?",(int(now.timestamp()*1000),))
    policy = db.execute("SELECT retention_days FROM telemetry_policy WHERE id=1").fetchone()
    days = policy[0] if policy else TELEMETRY_RETENTION_DAYS
    cutoff = (now - timedelta(days=days)).isoformat()
    db.execute("DELETE FROM telemetry WHERE received_at < ? AND " + RAW_SAMPLE, (cutoff,))
    # Short transactions bound the work per request. Each deletion is always
    # oldest first, with rowid breaking arrival-time ties deterministically.
    return telemetry_pressure(db, incoming_bytes)


def reclaim_telemetry(db, incoming_bytes):
    # Commit each eviction before checking the filesystem again. A failed
    # incoming write must not roll back the disk-pressure cleanup.
    for _ in range(8):
        with db:
            db.execute("BEGIN IMMEDIATE")
            if not telemetry_pressure(db, incoming_bytes):
                return
            removed = db.execute("DELETE FROM telemetry WHERE rowid IN (SELECT rowid FROM telemetry WHERE "
                                 + RAW_SAMPLE + " ORDER BY received_at,rowid LIMIT 128)").rowcount
            if not removed:
                return
            db.execute("PRAGMA incremental_vacuum(256)")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")

def session_timestamp(value):
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if stamp.tzinfo is not None:
            return stamp.astimezone(timezone.utc).isoformat(timespec="milliseconds")
    except (AttributeError, ValueError, OverflowError):
        pass
    return None


def normalized_mac(value):
    if not isinstance(value,str):
        return None
    result=re.sub(r"[:.\-\s]","",value).upper()
    return result if re.fullmatch(r"[0-9A-F]{12}",result) and result not in ("000000000000","FFFFFFFFFFFF") else None


def record_pppoe_sessions(db, source, payload):
    prefix, _, router = source.partition(":")
    is_agent = prefix == "agent-router" and payload.get("event_type") == "agent_accounting_snapshot"
    if not (is_agent or (prefix == "router-accounting" and payload.get("event_type") == "pppoe_session")):
        return
    if not router.isascii() or not router.isdecimal() or len(router) > 15:
        return
    if is_agent and payload.get("session_enabled") is not True:
        return
    records = payload.get("records")
    if not isinstance(records, list):
        return
    observed = session_timestamp(payload.get("source_timestamp"))
    for row in records:
        if not isinstance(row, dict):
            continue
        nested = row.get("customer") if is_agent else row
        customer = nested.get("id" if is_agent else "customer_id") if isinstance(nested, dict) else None
        session = row.get("sessionId" if is_agent else "session_id")
        start = session_timestamp(row.get("sessionStartedAt" if is_agent else "started_at"))
        end = session_timestamp(row.get("ended_at")) if row.get("ended_at") else observed
        if type(customer) is not int or not 0 < customer < 2 ** 53 or not isinstance(session, str) or not 1 <= len(session) <= 128:
            continue
        if not start or not end or end < start:
            continue
        db.execute("""INSERT INTO pppoe_session_facts VALUES (?,?,?,?,?)
            ON CONFLICT(router_id,session_id,started_at) DO UPDATE SET
              observed_until=max(pppoe_session_facts.observed_until,excluded.observed_until)
            WHERE pppoe_session_facts.customer_id=excluded.customer_id""",
                   (int(router), session, customer, start, end))
        mac=normalized_mac(row.get("callerId" if is_agent else "caller_id"))
        if observed and (is_agent or row.get("status") in ("active","closed")):
            db.execute("""INSERT INTO local_pppoe_macs VALUES(?,?,?,?,?)
              ON CONFLICT(router_id,session_id) DO UPDATE SET customer_id=excluded.customer_id,mac=excluded.mac,
                sampled_at=excluded.sampled_at WHERE excluded.sampled_at>local_pppoe_macs.sampled_at""",
                       (int(router),session,customer,mac if row.get("status")!="closed" else None,observed))
        if not is_agent and row.get("status")=="closed" and row.get("ended_at"):
            db.execute("""INSERT INTO pppoe_session_ends VALUES (?,?,?,?,?)
                ON CONFLICT(router_id,session_id,customer_id,started_at) DO UPDATE SET ended_at=max(ended_at,excluded.ended_at)""",
                       (int(router),session,customer,start,end))
        # A snapshot can establish presence at sampling time. Never guess that
        # an IP reported by the agent covered the session's entire history.
        remote = row.get("remoteIp" if is_agent else "remote_ip")
        try:
            remote = str(ipaddress.ip_address(remote))
        except ValueError:
            continue
        # Agent observations are intentionally point-in-time. Explicit session
        # records can describe a full observed address binding.
        first = end if is_agent else start
        db.execute("""INSERT INTO pppoe_ip_facts VALUES (?,?,?,?,?,?)
            ON CONFLICT(router_id,session_id,customer_id,remote_ip,first_seen) DO UPDATE
              SET last_seen=max(last_seen,excluded.last_seen)""",
                   (int(router),session,customer,remote,first,end))


def record_nms_rollup(db, source, event_id, payload, serialized, now):
    parts = source.split(":")
    if len(parts)!=4 or parts[0]!="agent" or parts[2]!="device" or not all(
        part.isascii() and part.isdecimal() and 0<int(part)<2**53 for part in (parts[1],parts[3])
    ):
        return False
    stamp=session_timestamp(payload.get("source_timestamp"))
    cutoff=(now-timedelta(days=90)).isoformat(timespec="milliseconds")
    if not stamp or stamp<cutoff or stamp>(now+timedelta(minutes=5)).isoformat(timespec="milliseconds"):
        return False
    digest=hashlib.sha256(serialized.encode()).hexdigest()
    receipt=db.execute("SELECT digest FROM nms_rollup_receipts WHERE source=? AND event_id=?",
                       (source,event_id)).fetchone()
    if receipt:
        if receipt[0]!=digest:
            raise EventConflict("NMS event ID conflict")
        return True
    metrics=payload.get("metrics")
    samples={}
    for row in metrics[:120] if isinstance(metrics,list) else []:
        if not isinstance(row,dict):
            continue
        metric,entity,value=(row.get(key) for key in ("metric_key","entity_key","value"))
        if (isinstance(metric,str) and 1<=len(metric)<=80 and isinstance(entity,str) and 1<=len(entity)<=120
            and type(value) in (int,float) and abs(value)<=1e18):
            samples[metric,entity]=value
    interfaces=payload.get("interfaces")
    for row in interfaces[:256] if isinstance(interfaces,list) else []:
        if not isinstance(row,dict):
            continue
        name,value=row.get("if_name"),row.get("oper_status")
        if isinstance(name,str) and 1<=len(name)<=120 and type(value) is int and 1<=value<=7:
            samples.setdefault(("oper_status",name),value)
        index=row.get("if_index")
        if not isinstance(name,str) or not 1<=len(name)<=120 or type(index) is not int or not 0<index<2**53:
            continue
        rx,tx=(row.get(key) for key in ("rx_octets","tx_octets"))
        rx,tx=(v if type(v) is int and 0<=v<2**63 else None for v in (rx,tx))
        prior=db.execute("SELECT stamp,rx,tx FROM nms_rollup_interfaces WHERE source=? AND if_index=?",(source,index)).fetchone()
        if prior and prior[0]>=stamp:
            continue
        if prior:
            elapsed=(datetime.fromisoformat(stamp)-datetime.fromisoformat(prior[0])).total_seconds()
            if 1<=elapsed<=3600:
                for metric,current,previous in (("rx_bps",rx,prior[1]),("tx_bps",tx,prior[2])):
                    if current is not None and previous is not None and current>=previous:
                        samples.setdefault((metric,name),(current-previous)*8/elapsed)
        if rx is not None or tx is not None:
            db.execute("INSERT OR REPLACE INTO nms_rollup_interfaces VALUES(?,?,?,?,?)",(source,index,stamp,rx,tx))
    if not samples:
        return False
    db.execute("DELETE FROM nms_rollup_receipts WHERE sampled_at<?",(cutoff,))
    db.execute("DELETE FROM nms_rollup_interfaces WHERE stamp<?",(cutoff,))
    db.execute("DELETE FROM nms_rollup WHERE resolution='hour' AND bucket<?",(cutoff[:13]+":00:00Z",))
    db.execute("DELETE FROM nms_rollup WHERE resolution='day' AND bucket<?",
               ((now-timedelta(days=365)).date().isoformat()+"T00:00:00Z",))
    db.execute("INSERT INTO nms_rollup_receipts VALUES(?,?,?,?)",(source,event_id,digest,stamp))
    db.executemany("""INSERT INTO nms_rollup VALUES(?,?,?,?,?,1,?,?,?)
        ON CONFLICT(resolution,device,metric,entity,bucket) DO UPDATE SET sample_count=sample_count+1,
         value_total=value_total+excluded.value_total,min_value=min(min_value,excluded.min_value),
         max_value=max(max_value,excluded.max_value)""",
        [(resolution,int(parts[3]),metric,entity,bucket,value,value,value)
         for (metric,entity),value in samples.items()
         for resolution,bucket in (("hour",stamp[:13]+":00:00Z"),("day",stamp[:10]+"T00:00:00Z"))])
    return False


def write_sample_alert(db,rule_id,device,entity_kind,entity,severity,message,stamp,active):
    db.execute("""INSERT INTO nms_sample_alerts(rule_id,device_id,entity_kind,entity_key,severity,message,sampled_at,detected_at,resolved_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(rule_id,device_id,entity_kind,entity_key) DO UPDATE SET
        sampled_at=excluded.sampled_at,
        severity=CASE WHEN excluded.resolved_at IS NULL THEN excluded.severity ELSE nms_sample_alerts.severity END,
        message=CASE WHEN excluded.resolved_at IS NULL THEN excluded.message ELSE nms_sample_alerts.message END,
        detected_at=CASE WHEN excluded.resolved_at IS NULL AND nms_sample_alerts.resolved_at IS NOT NULL
                         THEN excluded.detected_at ELSE nms_sample_alerts.detected_at END,
        resolved_at=CASE WHEN excluded.resolved_at IS NULL THEN NULL ELSE coalesce(nms_sample_alerts.resolved_at,excluded.resolved_at) END
      WHERE excluded.sampled_at>nms_sample_alerts.sampled_at""",
               (rule_id,device,entity_kind,entity,severity,message,stamp,stamp,None if active else stamp))


def group_optical_signals(db,device,groups,now):
    if not isinstance(groups,list) or len(groups)>1024:
        return {}
    topology={}
    for member in groups:
        if not isinstance(member,dict):
            continue
        group,pon,onu=(member.get(key) for key in ("group_id","pon","onu"))
        if type(group) is not int or not 0<group<2**53 or not isinstance(pon,str) or not isinstance(onu,str):
            continue
        topology.setdefault(group,set()).add((pon,onu))
    if not topology:
        return {}
    cutoff=(now-timedelta(minutes=5)).isoformat(timespec="milliseconds")
    state={(pon,onu):(status,rx,stamp) for pon,onu,status,rx,stamp in db.execute(
          "SELECT pon,onu,status,rx,sampled_at FROM local_onu_observations WHERE device_id=? AND sampled_at>=?",(device,cutoff))}
    return {group:[state[key] for key in members] for group,members in topology.items()
            if len(members)>=2 and all(key in state for key in members)}


def evaluate_sample_alerts(db, event, now):
    rules=event.get("alert_rules")
    if not isinstance(rules,list):
        rules=[]
    source=event["source"].split(":")
    if len(source)!=4 or source[0]!="agent" or source[2]!="device" or not source[3].isascii() or not source[3].isdecimal() or len(source[3])>15:
        return
    device=int(source[3])
    payload=event["payload"]
    stamp=session_timestamp(payload.get("source_timestamp"))
    cutoff=(now-timedelta(days=30)).isoformat(timespec="milliseconds")
    if not stamp or stamp<cutoff or stamp>(now+timedelta(minutes=5)).isoformat(timespec="milliseconds"):
        return
    signals={}
    metrics=payload.get("metrics")
    for row in metrics[:120] if isinstance(metrics,list) else []:
        if not isinstance(row,dict):
            continue
        metric,entity,value=(row.get(key) for key in ("metric_key","entity_key","value"))
        if isinstance(entity,str) and 1<=len(entity)<=120 and type(value) in (int,float):
            if metric=="temperature_c" and -273.15<=value<=1000:
                signals["high_temperature","sensor",entity]=value
            elif metric=="oper_status" and row.get("entity_kind")=="interface" and value in range(1,8):
                signals["device_down","interface",entity]=value
    interfaces=payload.get("interfaces")
    for row in interfaces[:256] if isinstance(interfaces,list) else []:
        if not isinstance(row,dict):
            continue
        entity,value=row.get("if_name"),row.get("oper_status")
        if isinstance(entity,str) and 1<=len(entity)<=120 and type(value) is int and 1<=value<=7:
            signals["device_down","interface",entity]=value
    onus=payload.get("onus")
    updated_onus=False
    for row in onus[:512] if isinstance(onus,list) else []:
        if not isinstance(row,dict):
            continue
        pon,onu,status,rx=(row.get(key) for key in ("pon_port_key","onu_key","status","rx_power_dbm"))
        if (isinstance(pon,str) and 1<=len(pon)<=80 and isinstance(onu,str) and 1<=len(onu)<=120
            and status in ("online","offline","los","unknown")):
            signals["onu_power","onu",json.dumps([pon,onu],separators=(",",":"))]=(status,rx)
            change=db.execute("""INSERT INTO local_onu_observations VALUES(?,?,?,?,?,?)
              ON CONFLICT(device_id,pon,onu) DO UPDATE SET status=excluded.status,rx=excluded.rx,sampled_at=excluded.sampled_at
              WHERE excluded.sampled_at>local_onu_observations.sampled_at""",
                       (device,pon,onu,status,rx if type(rx) in (int,float) and -100<=rx<=100 else None,stamp))
            updated_onus=updated_onus or change.rowcount>0
            if change.rowcount>0:
                db.execute("""INSERT OR REPLACE INTO local_onu_macs VALUES(?,?,?,?,?)""",
                           (device,pon,onu,normalized_mac(row.get("learned_mac")) if status=="online" else None,stamp))
    db.execute("DELETE FROM local_onu_macs WHERE sampled_at<?",(cutoff,))
    groups=group_optical_signals(db,device,event.get("optical_groups"),now) if updated_onus else {}
    db.execute("DELETE FROM local_onu_observations WHERE sampled_at<?",(cutoff,))
    for rule in rules[:64]:
        if not isinstance(rule,dict):
            continue
        rule_id,kind,threshold=(rule.get(key) for key in ("id","rule_type","threshold"))
        if type(rule_id) is not int or not 0<rule_id<2**53 or (threshold is not None and type(threshold) not in (int,float)):
            continue
        if kind=="group_power_drop":
            for group,members in groups.items():
                minimum=threshold if threshold is not None else -27
                if any(status=="unknown" or (status=="online" and rx is None) for status,rx,_ in members):
                    continue
                impaired=sum(status in ("offline","los") or (rx is not None and rx<=minimum) for status,rx,_ in members)
                write_sample_alert(db,rule_id,device,"splitter",str(group),"critical",
                    f"Splitter {group}: all {len(members)} ONUs are offline or have weak optical power.",
                    now.isoformat(timespec="microseconds"),impaired==len(members))
            continue
        for (signal,entity_kind,entity),value in signals.items():
            if signal!=kind:
                continue
            severity="critical"
            if kind=="onu_power":
                status,rx=value
                active=status in ("offline","los") or (status=="online" and type(rx) in (int,float) and threshold is not None and rx<=threshold)
                if status=="unknown" or (status=="online" and threshold is not None and type(rx) not in (int,float)):
                    continue
                severity="warning" if status=="online" else "critical"
                message=f"ONU {entity}: {status}, Rx {rx if type(rx) in (int,float) else 'unknown'} dBm"
            elif kind=="high_temperature":
                active=threshold is None or value>=threshold
                message=f"{entity}: temperature {value} °C"
            else:
                active=value!=1
                message=f"Port {entity} is down"
            write_sample_alert(db,rule_id,device,entity_kind,entity,severity,message,stamp,active)
    db.execute("DELETE FROM nms_sample_alerts WHERE resolved_at IS NOT NULL AND sampled_at<?",(cutoff,))
    db.execute("DELETE FROM nms_alert_deliveries WHERE detected_at<? AND NOT EXISTS "
               "(SELECT 1 FROM nms_sample_alerts a WHERE a.id=alert_id AND a.detected_at=nms_alert_deliveries.detected_at)",(cutoff,))


def validate_telemetry(event):
    family = event.get("family")
    if not isinstance(family, str) or family not in TELEMETRY_FAMILIES:
        raise ValueError("Unknown telemetry family")
    if not isinstance(event.get("payload"), dict):
        raise ValueError("Telemetry payload must be an object")
    payload = canonical_event(event["payload"])
    budget = MAX_TELEMETRY_PAYLOAD if family in {"ping", "bandwidth"} else MAX_BODY
    if len(payload.encode()) > budget:
        raise ValueError("Telemetry payload exceeds limit")
    return family, payload


def store_telemetry(event):
    family, payload = validate_telemetry(event)
    now = datetime.now(timezone.utc)
    incoming = len(payload.encode())
    with closing(connect_telemetry()) as db:
        with db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT payload FROM telemetry WHERE family=? AND source=? AND event_id=?",
                                 (family, event["source"], event["event_id"])).fetchone()
            if current:
                if current[0] != payload:
                    raise EventConflict("Telemetry ID conflict")
                return True
            if family=="nms":
                receipt=db.execute("SELECT digest FROM nms_rollup_receipts WHERE source=? AND event_id=?",
                                   (event["source"],event["event_id"])).fetchone()
                if receipt:
                    if receipt[0]!=hashlib.sha256(payload.encode()).hexdigest():
                        raise EventConflict("NMS event ID conflict")
                    return True
            pressure = rotate_telemetry(db, now, incoming)
        if pressure:
            reclaim_telemetry(db, incoming)
        with db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT payload FROM telemetry WHERE family=? AND source=? AND event_id=?",
                                 (family, event["source"], event["event_id"])).fetchone()
            if current:
                if current[0] != payload:
                    raise EventConflict("Telemetry ID conflict")
                return True
            if telemetry_pressure(db, incoming):
                raise sqlite3.OperationalError("Telemetry storage limit reached")
            if family=="nms" and record_nms_rollup(db,event["source"],event["event_id"],event["payload"],payload,now):
                return True
            db.execute("INSERT INTO telemetry VALUES (?,?,?,?,?)",
                       (family, event["source"], event["event_id"], now.isoformat(), payload))
            if family == "nms":
                evaluate_sample_alerts(db,event,now)
            if family == "pppoe":
                record_pppoe_sessions(db, event["source"], event["payload"])
                cutoff = (now - timedelta(days=90)).isoformat(timespec="milliseconds")
                db.execute("DELETE FROM pppoe_session_facts WHERE observed_until < ?", (cutoff,))
                db.execute("DELETE FROM pppoe_ip_facts WHERE last_seen < ?", (cutoff,))
                db.execute("DELETE FROM pppoe_session_ends WHERE ended_at < ?", (cutoff,))
                db.execute("DELETE FROM local_pppoe_macs WHERE sampled_at < ?", (cutoff,))
    return False


def connect_ingest_queue():
    db = sqlite3.connect(INGEST_QUEUE, timeout=10)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""CREATE TABLE IF NOT EXISTS pending (
        family TEXT, source TEXT, event_id TEXT, body BLOB NOT NULL,
        PRIMARY KEY (family, source, event_id)
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS cef_import_cursor (
        name TEXT PRIMARY KEY, device INTEGER, inode INTEGER, offset INTEGER
    )""")
    return db


def queue_telemetry(event):
    family, _ = validate_telemetry(event)
    key = (family, event["source"], event["event_id"])
    body = canonical_event(event).encode()
    with closing(connect_ingest_queue()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        prior = db.execute("SELECT body FROM pending WHERE family=? AND source=? AND event_id=?", key).fetchone()
        if prior:
            if prior[0] != body:
                raise EventConflict("Telemetry ID conflict")
            return True
        used = db.execute("SELECT coalesce(sum(length(body)),0) FROM pending").fetchone()[0]
        if used + len(body) > TELEMETRY_MAX_BYTES or shutil.disk_usage(Path(INGEST_QUEUE).parent).free < MIN_FREE_BYTES:
            raise sqlite3.OperationalError("Standby queue storage limit reached")
        db.execute("INSERT INTO pending VALUES(?,?,?,?)", (*key, body))
    return False


def replay_pending(send):
    with closing(connect_ingest_queue()) as db:
        rows = db.execute("SELECT family,source,event_id,body FROM pending ORDER BY rowid LIMIT 16").fetchall()
        for family, source, event_id, body in rows:
            if not send(event_id, body):
                return False
            with db:
                db.execute("DELETE FROM pending WHERE family=? AND source=? AND event_id=? AND body=?",
                           (family, source, event_id, body))
    return True


def standby_replay_destination():
    primary = urlsplit(os.environ["COLLECTOR_STANDBY_PRIMARY_ORIGIN"])
    token = os.environ["COLLECTOR_STANDBY_PRIMARY_WRITE_TOKEN"]
    if (primary.scheme != "https" or not primary.hostname or primary.username is not None
            or primary.password is not None or primary.path not in ("", "/") or primary.query or primary.fragment
            or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", token) or token == TOKEN):
        raise ValueError("Invalid standby replay configuration")
    return primary, token


def poll_primary_ingest(primary, token):
    def send(event_id, body):
        with closing(http.client.HTTPSConnection(primary.hostname, primary.port, timeout=10)) as connection:
            connection.request("POST", "/telemetry", body, {
                "Authorization": "Bearer " + token, "Content-Type": "application/json",
            })
            with connection.getresponse() as response:
                if response.status != 200:
                    return False
                receipt = parse_event(response.read(4097))
                return (isinstance(receipt, dict) and receipt.get("ack") is True
                        and receipt.get("event_id") == event_id and type(receipt.get("duplicate")) is bool)

    while True:
        try:
            if not replay_pending(send):
                logging.warning("Primary did not acknowledge the queued telemetry; retrying")
        except (OSError, ValueError, http.client.HTTPException, sqlite3.Error) as error:
            logging.warning("Telemetry replay deferred (%s)", type(error).__name__)
        time.sleep(5)


def query_telemetry(family, limit, source=None, event_id=None):
    with closing(connect_telemetry()) as db, db:
        if not HISTORY_SNAPSHOT:
            rotate_telemetry(db, datetime.now(timezone.utc))
        condition = "family=?"
        args = [family]
        if source is not None:
            condition += " AND source=?"
            args.append(source)
        if event_id is not None:
            condition += " AND event_id=?"
            args.append(event_id)
        order = "json_extract(payload,'$.source_timestamp') DESC," if family == "switch" and source is not None else ""
        cursor = db.execute("SELECT received_at,source,event_id,payload FROM telemetry WHERE " +
                            condition + " ORDER BY " + order + "received_at DESC,rowid DESC LIMIT ?", (*args, limit))
        rows = []
        remaining = MAX_EXPORT_PAYLOAD
        for row in cursor:
            if family == "btrc" and row[1].startswith("router-accounting:"):
                row = (*row[:3], correlate_accounting(db,row[1],row[3]))
            remaining -= sum(len(value.encode()) for value in row)
            if remaining < 0:
                break
            rows.append(row)
        return rows


def csv_safe(value):
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")) else value


PPPOE_COUNTERS = """
            WITH counters AS (
              SELECT CAST(substr(source,instr(source,':')+1) AS INTEGER) AS router,
                coalesce(json_extract(r.value,'$.sessionId'),json_extract(r.value,'$.session_id')) AS session,
                julianday(coalesce(json_extract(r.value,'$.sampled_at'),json_extract(t.payload,'$.source_timestamp'))) AS stamp,
                coalesce(json_extract(r.value,'$.upload'),json_extract(r.value,'$.upload_bytes_total')) AS up,
                coalesce(json_extract(r.value,'$.download'),json_extract(r.value,'$.download_bytes_total')) AS down,
                t.rowid AS order_id
              FROM telemetry t, json_each(t.payload,'$.records') r
              WHERE t.family='pppoe'
                AND ((source GLOB 'agent-router:*' AND json_extract(t.payload,'$.event_type')='agent_accounting_snapshot'
                       AND json_extract(t.payload,'$.usage_enabled')=1)
                     OR (source GLOB 'router-accounting:*' AND json_extract(t.payload,'$.event_type')='pppoe_usage_sample'))
                AND coalesce(json_extract(r.value,'$.customer.id'),json_extract(r.value,'$.customer_id'))=?
            ), dedup AS (
              SELECT *,row_number() OVER(PARTITION BY router,session,stamp ORDER BY order_id DESC) AS duplicate
              FROM counters WHERE router>0 AND session IS NOT NULL AND stamp IS NOT NULL
               AND typeof(up)='integer' AND typeof(down)='integer' AND up>=0 AND down>=0
            )
"""


def pppoe_usage(customer, days, now=None):
    now = now or datetime.now(timezone.utc)
    bd_day = (now + timedelta(hours=6)).date()
    cutoff = (bd_day - timedelta(days=days - 1)).isoformat()
    with closing(connect_telemetry()) as db:
        rows = db.execute(PPPOE_COUNTERS + """
            SELECT date(stamp,'+6 hours'),up,down,
                lag(up) OVER session_time,lag(down) OVER session_time
            FROM dedup WHERE duplicate=1
            WINDOW session_time AS (PARTITION BY router,session ORDER BY stamp)
            ORDER BY stamp
        """, (customer,))
        totals = {}
        for day, up, down, previous_up, previous_down in rows:
            if day is None or previous_up is None or not cutoff <= day <= bd_day.isoformat():
                continue
            daily = totals.setdefault(day, {"date":day,"upload_bytes":0,"download_bytes":0})
            # The first retained counter establishes the baseline. A genuine
            # reset contributes the bytes measured since the reset.
            daily["upload_bytes"] += up - previous_up if up >= previous_up else up
            daily["download_bytes"] += down - previous_down if down >= previous_down else down
    return [{**row,"total_bytes":row["upload_bytes"]+row["download_bytes"]} for row in totals.values()]


def pppoe_history(customer, start, end):
    with closing(connect_telemetry()) as db:
        db.row_factory=sqlite3.Row
        traffic=db.execute(PPPOE_COUNTERS+""", deltas AS (
             SELECT *,lag(stamp) OVER series AS prev_stamp,lag(up) OVER series AS prev_up,lag(down) OVER series AS prev_down
             FROM dedup WHERE duplicate=1 WINDOW series AS (PARTITION BY router,session ORDER BY stamp)
          )
          SELECT router AS router_id,session AS session_id,strftime('%Y-%m-%dT%H:%M:%fZ',stamp) AS sampled_at,
            strftime('%Y-%m-%dT%H:%M:%fZ',prev_stamp) AS prev_at,up AS upload_bytes_total,down AS download_bytes_total,
            CASE WHEN (stamp-prev_stamp)*86400 BETWEEN 0.999 AND 180.001 AND up>=prev_up
                 THEN (up-prev_up)*8/((stamp-prev_stamp)*86400) END AS upload_bps,
            CASE WHEN (stamp-prev_stamp)*86400 BETWEEN 0.999 AND 180.001 AND down>=prev_down
                 THEN (down-prev_down)*8/((stamp-prev_stamp)*86400) END AS download_bps
          FROM deltas ORDER BY stamp DESC LIMIT 60""",(customer,)).fetchall()
        sessions=db.execute("""SELECT f.router_id,f.session_id,f.started_at AS session_start,
            CASE WHEN e.ended_at>=f.observed_until THEN e.ended_at END AS session_end,
            f.observed_until AS last_seen_at,CASE WHEN e.ended_at>=f.observed_until THEN 'closed' ELSE 'observed' END AS status,
            max(0,round((julianday(f.observed_until)-julianday(f.started_at))*86400)) AS duration_sec,
            (SELECT remote_ip FROM pppoe_ip_facts ip WHERE ip.router_id=f.router_id AND ip.session_id=f.session_id
              AND ip.customer_id=f.customer_id AND ip.first_seen>=f.started_at AND ip.last_seen<=f.observed_until
              ORDER BY ip.last_seen DESC LIMIT 1) AS ip_address
          FROM pppoe_session_facts f LEFT JOIN pppoe_session_ends e
            ON e.router_id=f.router_id AND e.session_id=f.session_id AND e.customer_id=f.customer_id AND e.started_at=f.started_at
          WHERE f.customer_id=? AND (?='' OR julianday(f.started_at)>=julianday(?))
            AND (?='' OR julianday(f.started_at)<julianday(?))
          ORDER BY f.started_at DESC LIMIT 500""",(customer,start,start,end,end)).fetchall()
    return {"traffic":[dict(row) for row in traffic],"sessions":[dict(row) for row in sessions]}


def pppoe_ip_match(db, router, remote, at):
    matches = db.execute("""SELECT DISTINCT session_id,customer_id FROM pppoe_ip_facts
      WHERE router_id=? AND remote_ip=? AND first_seen<=? AND last_seen>=? LIMIT 2""",
                         (router,remote,at,at)).fetchall()
    if len(matches) != 1:
        return None
    return {"session_id":matches[0][0],"customer_id":matches[0][1]}


def correlate_accounting(db, source, raw_payload):
    prefix, _, router = source.partition(":")
    if prefix != "router-accounting" or not router.isascii() or not router.isdecimal() or len(router) > 15:
        return raw_payload
    payload = json.loads(raw_payload)
    fields = {
        "flow_batch": ("source_ip","first_seen_at"),
        "nat_mapping_batch": ("private_ip","mapping_started_at"),
        "dns_activity_batch": ("client_ip","queried_at"),
    }.get(payload.get("event_type"))
    records = payload.get("records")
    if fields is None or not isinstance(records,list):
        return raw_payload
    for record in records:
        if not isinstance(record,dict) or record.get("customer_id") is not None:
            continue
        at = session_timestamp(record.get(fields[1]))
        if not at:
            continue
        try:
            ip = str(ipaddress.ip_address(record.get(fields[0])))
        except ValueError:
            continue
        match = pppoe_ip_match(db,int(router),ip,at)
        if match:
            record["session_match"] = match
    return canonical_event(payload)


def nms_graph(device, metric, entity, start, end, bucket):
    # Observations retain the authenticated agent/device source namespace.
    base = """WITH events AS (
        SELECT payload,json_extract(payload,'$.source_timestamp') AS at
        FROM telemetry WHERE family='nms' AND source LIKE ?
    ), measurements AS (
        SELECT at AS source_timestamp,json_extract(row.value,'$.value') AS metric_value,
          json_extract(row.value,'$.text') AS metric_text,json_extract(row.value,'$.entity_key') AS entity
        FROM events,json_each(events.payload,'$.metrics') row
        WHERE json_extract(row.value,'$.metric_key')=?
    ), interfaces AS (
        SELECT at,json_extract(row.value,'$.if_name') AS entity,json_extract(row.value,'$.if_index') AS if_index,
          json_extract(row.value,'$.rx_octets') AS rx,json_extract(row.value,'$.tx_octets') AS tx,
          json_extract(row.value,'$.oper_status') AS oper
        FROM events,json_each(events.payload,'$.interfaces') row
    ), deltas AS (
        SELECT *,lag(at) OVER series AS prior_at,lag(rx) OVER series AS prior_rx,lag(tx) OVER series AS prior_tx
        FROM interfaces WHERE if_index IS NOT NULL
        WINDOW series AS (PARTITION BY if_index ORDER BY julianday(at))
    ), combined AS (
        SELECT * FROM measurements
        UNION ALL SELECT at,CASE ?
          WHEN 'oper_status' THEN oper
          WHEN 'rx_bps' THEN CASE WHEN rx>=prior_rx AND (julianday(at)-julianday(prior_at))*86400 BETWEEN 1 AND 3600
             THEN (rx-prior_rx)*8/((julianday(at)-julianday(prior_at))*86400) END
          WHEN 'tx_bps' THEN CASE WHEN tx>=prior_tx AND (julianday(at)-julianday(prior_at))*86400 BETWEEN 1 AND 3600
             THEN (tx-prior_tx)*8/((julianday(at)-julianday(prior_at))*86400) END END,NULL,entity FROM deltas
    ), selected AS (
        SELECT * FROM combined WHERE (?='' OR entity=?) AND julianday(source_timestamp) IS NOT NULL
          AND (?='' OR julianday(source_timestamp)>=julianday(?)) AND (?='' OR julianday(source_timestamp)<julianday(?))
          AND (typeof(metric_value) IN ('integer','real') OR typeof(metric_text)='text')
    ) """
    args = (f"agent:%:device:{device}",metric,metric,entity,entity,start,start,end,end)
    with closing(connect_telemetry()) as db:
        db.row_factory=sqlite3.Row
        if bucket!="raw":
            durable=db.execute("""SELECT bucket AS source_timestamp,sum(value_total)/sum(sample_count) AS metric_value,
              NULL AS metric_text,sum(sample_count) AS samples,min(min_value) AS minimum_value,max(max_value) AS maximum_value
              FROM nms_rollup WHERE resolution=? AND device=? AND metric=? AND (?='' OR entity=?)
              AND (?='' OR julianday(bucket)>=julianday(?)) AND (?='' OR julianday(bucket)<julianday(?))
              GROUP BY bucket ORDER BY bucket LIMIT 2000""",
              (bucket,device,metric,entity,entity,start,start,end,end)).fetchall()
            if durable:
                return [dict(row) for row in durable]
        if bucket=="raw":
            rows=db.execute(base+"SELECT source_timestamp,metric_value,metric_text FROM selected "
                            "ORDER BY julianday(source_timestamp) DESC LIMIT 2000",args).fetchall()[::-1]
        else:
            pattern="%Y-%m-%dT%H:00:00Z" if bucket=="hour" else "%Y-%m-%dT00:00:00Z"
            rows=db.execute(base+"""SELECT strftime(?,source_timestamp) AS source_timestamp,
                  avg(metric_value) AS metric_value,NULL AS metric_text,count(*) AS samples
                FROM selected WHERE typeof(metric_value) IN ('integer','real')
                GROUP BY strftime(?,source_timestamp) ORDER BY strftime(?,source_timestamp) LIMIT 2000""",
                (*args,pattern,pattern,pattern)).fetchall()
        return [dict(row) for row in rows]


def ping_history(routers, target, start, end, limit, offset):
    fields = ("target_key","target_label","target_address","source_ip","gateway_ip","destination_ip",
              "wan_interface","packet_loss","latency_ms","source_timestamp")
    projected = ",".join(f"json_extract(payload,'$.{field}') AS {field}" for field in fields)
    base = """WITH points AS (
        SELECT rowid AS id,CAST(substr(source,8) AS INTEGER) AS router_id,event_id,received_at,"""+projected+"""
        FROM telemetry WHERE family='ping' AND source IN
          (SELECT 'router:'||value FROM json_each(?))
    ), selected AS (
      SELECT * FROM points WHERE typeof(packet_loss) IN ('integer','real') AND packet_loss BETWEEN 0 AND 100
       AND (?='' OR target_key=?) AND (?='' OR julianday(source_timestamp)>=julianday(?))
       AND (?='' OR julianday(source_timestamp)<julianday(?))
    ) """
    args = (json.dumps(routers),target,target,start,start,end,end)
    with closing(connect_telemetry()) as db:
        db.row_factory=sqlite3.Row
        rows = db.execute(base+"SELECT * FROM selected WHERE packet_loss>=1 ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT ? OFFSET ?",(*args,limit,offset)).fetchall()
        stats = db.execute(base+"""SELECT target_key,target_label,count(*) AS incidents,round(avg(packet_loss),2) AS average_loss,
            max(packet_loss) AS maximum_loss,max(source_timestamp) AS last_occurrence
            FROM selected WHERE packet_loss>=1 GROUP BY target_key,target_label ORDER BY incidents DESC""",args).fetchall()
        meta = db.execute(base+"""SELECT count(*) AS records,count(nullif(trim(source_ip),'')) AS source_ips,
            count(nullif(trim(gateway_ip),'')) AS gateway_ips,count(nullif(trim(wan_interface),'')) AS wan_interfaces,
            coalesce(sum(CASE WHEN nullif(trim(destination_ip),'') IS NOT NULL OR
                (target_address GLOB '[0-9]*.[0-9]*.[0-9]*.[0-9]*' AND target_address NOT GLOB '*[^0-9.]*')
                THEN 1 ELSE 0 END),0) AS destination_ips FROM selected WHERE packet_loss>=1""",args).fetchone()
        hourly = db.execute(base+"""SELECT cast(strftime('%H',source_timestamp,'+6 hours') AS INTEGER) AS hour,
            count(*) AS samples,sum(CASE WHEN packet_loss>=1 THEN 1 ELSE 0 END) AS loss_events,
            round(avg(packet_loss),2) AS average_loss,round(max(packet_loss),2) AS peak_loss
            FROM selected WHERE julianday(source_timestamp) IS NOT NULL
              AND (?=0 OR julianday(source_timestamp)>=julianday('now','-7 days'))
            GROUP BY hour ORDER BY hour""",(*args,int(not start and not end))).fetchall()
    return {"rows":[dict(row) for row in rows],"summary":[dict(row) for row in stats],"total":meta["records"],
            "metadata":dict(meta),"hourly":[dict(row) for row in hourly],"limit":limit,"offset":offset,
            "hourlyPeriod":"selected_dates" if start or end else "last_7_days"}


def bandwidth_graph(router, interface, start, end, group):
    base = """WITH points AS (
        SELECT rowid AS id, json_extract(payload,'$.interface_name') AS port,
         json_extract(payload,'$.rx_bps') AS rx_bps, json_extract(payload,'$.tx_bps') AS tx_bps,
         json_extract(payload,'$.source_timestamp') AS source_timestamp,received_at
        FROM telemetry WHERE family='bandwidth' AND source=?
    ), valid AS (
        SELECT * FROM points WHERE typeof(port)='text' AND julianday(source_timestamp) IS NOT NULL
          AND typeof(rx_bps) IN ('integer','real') AND typeof(tx_bps) IN ('integer','real')
          AND rx_bps BETWEEN 0 AND 1000000000000 AND tx_bps BETWEEN 0 AND 1000000000000
    ) """
    source = f"router:{router}"
    with closing(connect_telemetry()) as db:
        db.row_factory = sqlite3.Row
        ports = db.execute(base + "SELECT DISTINCT port FROM valid ORDER BY port LIMIT 300",(source,)).fetchall()
        measured = db.execute(base + """SELECT port AS name,max(source_timestamp) AS last_source_timestamp,count(*) AS sample_count
             FROM valid WHERE julianday(source_timestamp)>=julianday('now','-24 hours')
             GROUP BY port ORDER BY last_source_timestamp DESC LIMIT 300""",(source,)).fetchall()
        points = []
        if interface:
            where = (" FROM valid WHERE port=? AND (? IS NULL OR julianday(source_timestamp)>=julianday(?))"
                     " AND (? IS NULL OR julianday(source_timestamp)<julianday(?))")
            args = (source,interface,start,start,end,end)
            if group == "raw":
                points = db.execute(base + """SELECT id,rx_bps,tx_bps,rx_bps AS peak_rx_bps,tx_bps AS peak_tx_bps,
                    1 AS sample_count,source_timestamp,received_at""" + where +
                    " ORDER BY julianday(source_timestamp) DESC,id DESC LIMIT 3000",args).fetchall()[::-1]
            else:
                unit = "hour" if group == "hourly_avg" else "day"
                if group == "lifetime_avg":
                    bounds = db.execute(base + "SELECT max(julianday(source_timestamp))-min(julianday(source_timestamp)) AS span" + where,args).fetchone()
                    span = bounds["span"] or 0
                    unit = "minute" if span<=1 else "hour" if span<=45 else "day" if span<=730 else "month"
                pattern = {"minute":"%Y-%m-%dT%H:%M:00","hour":"%Y-%m-%dT%H:00:00","day":"%Y-%m-%d","month":"%Y-%m"}[unit]
                points = db.execute(base + """SELECT min(id) AS id,avg(rx_bps) AS rx_bps,avg(tx_bps) AS tx_bps,
                    max(rx_bps) AS peak_rx_bps,max(tx_bps) AS peak_tx_bps,count(*) AS sample_count,
                    min(source_timestamp) AS source_timestamp,max(source_timestamp) AS last_source_timestamp,
                    max(received_at) AS received_at,strftime(?,source_timestamp,'+6 hours') AS bucket,? AS bucket_unit"""
                    + where + " GROUP BY bucket ORDER BY bucket LIMIT 2000",(source,pattern,unit,*args[1:])).fetchall()
    return {"interfaces":[row[0] for row in ports],"measured":[dict(row) for row in measured],
            "samples":[dict(row) for row in points]}


def import_cef(root, now=None, limit=100):
    """Import complete lines from the WireGuard syslog receiver's daily spool."""
    root = Path(root).resolve(strict=True)
    now = now or datetime.now(timezone.utc)
    if HISTORY_SNAPSHOT and not INGEST_QUEUE:
        raise ValueError("Standby CEF import requires a local ingest queue")
    connect_cursor = connect_ingest_queue if HISTORY_SNAPSHOT else connect_telemetry
    persist = queue_telemetry if HISTORY_SNAPSHOT else store_telemetry
    imported = 0
    active_days = [(now.date() - timedelta(days=age)).strftime("%Y/%m/%d") for age in range(30, -1, -1)]
    for day in active_days:
        name = day + "/jupiter-r5.cef.log"
        candidate = root / name
        if not candidate.exists() or candidate.resolve() != candidate:
            continue
        fd = os.open(candidate, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as spool:
            meta = os.fstat(spool.fileno())
            if not stat.S_ISREG(meta.st_mode):
                continue
            with closing(connect_cursor()) as db:
                saved = db.execute("SELECT device,inode,offset FROM cef_import_cursor WHERE name=?", (name,)).fetchone()
            if saved and saved[:2] == (meta.st_dev, meta.st_ino) and saved[2] <= meta.st_size:
                spool.seek(saved[2])
            while imported < limit:
                offset = spool.tell()
                line = spool.readline(16385)
                if not line:
                    break
                oversized = len(line) > 16384
                if oversized:
                    # Drain a malformed oversized line without loading it into memory.
                    for _ in range(64):
                        if not line or line.endswith(b"\n"):
                            break
                        line = spool.readline(16385)
                if not line.endswith(b"\n"):
                    break
                if oversized:
                    logging.warning("Oversized CEF record retained only in source archive")
                else:
                    # The standby salt keeps independent spool identities
                    # distinct even if device and inode numbers overlap.
                    identity = f"{name}:{meta.st_dev}:{meta.st_ino}:{offset}:"
                    if HISTORY_SNAPSHOT:
                        identity = "standby:" + identity
                    digest = hashlib.sha256(identity.encode() + line).hexdigest()
                    persist({"family":"btrc","source":"wireguard-cef","event_id":digest,
                                     "payload":{"archive_date":day.replace("/", "-"),
                                                "line":line.rstrip(b"\r\n").decode("utf-8",errors="replace")}})
                with closing(connect_cursor()) as db, db:
                    db.execute("INSERT OR REPLACE INTO cef_import_cursor VALUES(?,?,?,?)",
                               (name,meta.st_dev,meta.st_ino,spool.tell()))
                imported += 1
        if imported >= limit:
            break
    oldest = active_days[0]
    with closing(connect_cursor()) as db, db:
        db.execute("DELETE FROM cef_import_cursor WHERE name < ?", (oldest,))
    return imported


def poll_cef(root):
    tick = threading.Event()
    while True:
        try:
            import_cef(root)
        except (OSError,sqlite3.Error,ValueError):
            logging.warning("CEF ingestion unavailable; source archive retained")
        tick.wait(5)


def project_customer_sessions(db, router, generation, expires, customers):
    if (not isinstance(customers,list) or len(customers)>50000 or any(
        not isinstance(entry,dict) or set(entry)!={"id","username"}
        or type(entry["id"]) is not int or not 0<entry["id"]<2**53
        or not isinstance(entry["username"],str) or not 1<=len(entry["username"])<=255
        for entry in customers)):
        raise ValueError("Invalid customer mapping")
    if len({entry["id"] for entry in customers}) != len(customers):
        raise ValueError("Duplicate customer mapping")
    head=db.execute("SELECT generation,expires_at FROM receiver_session_projection_heads WHERE router=?", (router,)).fetchone()
    if head and head[1]>=expires:
        if head==(generation,expires):
            return
        raise EventConflict("Stale customer session projection")
    mapping=canonical_event(customers)
    db.execute("""INSERT INTO receiver_session_projection_heads VALUES(?,?,?)
       ON CONFLICT(router) DO UPDATE SET generation=excluded.generation,expires_at=excluded.expires_at""",
       (router,generation,expires))
    db.execute("""WITH mapped AS MATERIALIZED (
         SELECT json_extract(value,'$.id') customer,lower(trim(json_extract(value,'$.username'))) username
         FROM json_each(?)
       ), names AS MATERIALIZED (SELECT username,count(*) amount FROM mapped GROUP BY username),
       sessions AS MATERIALIZED (
         SELECT lower(trim(json_extract(j.value,'$.name'))) username,count(*) amount,
           min(json_extract(j.value,'$.session_id')) session_id,min(json_extract(j.value,'$.uptime_seconds')) uptime
         FROM receiver_session_pages p,json_each(p.payload) j WHERE p.router=? AND p.generation=? GROUP BY username
       )
       INSERT INTO receiver_customer_sessions
       SELECT ?,m.customer,m.username,
         CASE WHEN n.amount<>1 THEN 'unknown' WHEN s.username IS NULL THEN 'offline' ELSE 'online' END,
         CASE WHEN n.amount=1 AND s.amount=1 THEN s.session_id END,
         CASE WHEN n.amount=1 AND s.amount=1 THEN s.uptime END,
         CASE WHEN n.amount=1 AND s.amount=1 THEN lower(hex(randomblob(16))) END
       FROM mapped m JOIN names n USING(username) LEFT JOIN sessions s USING(username) WHERE 1
       ON CONFLICT(router,customer) DO UPDATE SET
         incarnation=CASE WHEN excluded.session_id IS NOT NULL
           AND receiver_customer_sessions.username=excluded.username
           AND receiver_customer_sessions.session_id=excluded.session_id
           AND receiver_customer_sessions.uptime_seconds<=excluded.uptime_seconds
           THEN receiver_customer_sessions.incarnation ELSE excluded.incarnation END,
         username=excluded.username,state=excluded.state,session_id=excluded.session_id,uptime_seconds=excluded.uptime_seconds""",
       (mapping,router,generation,router))
    db.execute("""DELETE FROM receiver_customer_sessions WHERE router=? AND customer NOT IN (
         SELECT json_extract(value,'$.id') FROM json_each(?))""", (router,mapping))


def session_page_action(data):
    if not isinstance(data,dict):
        raise ValueError()
    op=data.get("op")
    router,generation,expected,expires=(data.get(key) for key in ("router","generation","expected","expires_at"))
    keys={"op","router","generation","expected","expires_at"}
    if op=="page":
        keys|={"offset","rows"}
    if op=="publish" and "customers" in data:
        keys.add("customers")
    now=int(datetime.now(timezone.utc).timestamp()*1000)
    if (set(data)!=keys or op not in ("page","validate","project","publish") or type(router) is not int or not 0<router<2**53
        or not isinstance(generation,str) or not re.fullmatch("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}",generation)
        or type(expected) is not int or not 0<=expected<=50000 or type(expires) is not int
        or not now<expires<=now+125000):
        raise ValueError()
    with closing(connect_telemetry()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM receiver_session_batches WHERE expires_at<?",(now,))
        db.execute("DELETE FROM receiver_session_projection_heads WHERE expires_at<?",(now,))
        db.execute("INSERT OR IGNORE INTO receiver_session_batches VALUES(?,?,?,?,0)",(router,generation,expected,expires))
        saved=db.execute("SELECT expected,expires_at,published FROM receiver_session_batches WHERE router=? AND generation=?",
                         (router,generation)).fetchone()
        if saved[:2]!=(expected,expires):
            raise EventConflict("Session manifest changed")
        if op=="page":
            rows,offset=data.get("rows"),data.get("offset")
            if type(offset) is not int or not isinstance(rows,list) or not 1<=len(rows)<=200 or not 0<=offset<=expected-len(rows):
                raise ValueError()
            for row in rows:
                if (not isinstance(row,dict) or set(row)!={"name","session_id","uptime_seconds"}
                    or not isinstance(row["name"],str) or not 1<=len(row["name"])<=255
                    or not isinstance(row["session_id"],str) or not re.fullmatch(r"[A-Za-z0-9:._-]{1,128}",row["session_id"])
                    or type(row["uptime_seconds"]) is not int or row["uptime_seconds"]<0):
                    raise ValueError()
            payload=canonical_event(rows)
            size=len(payload.encode())
            if size>=48000:
                raise ValueError()
            prior=db.execute("SELECT payload FROM receiver_session_pages WHERE router=? AND generation=? AND page_offset=?",
                             (router,generation,offset)).fetchone()
            if prior:
                if prior[0]!=payload:
                    raise EventConflict("Session page changed")
                return {"duplicate":True}
            if saved[2]:
                raise EventConflict("Session manifest already published")
            next_offset,pages,bytes_used=db.execute("""SELECT coalesce(sum(row_count),0),count(*),coalesce(sum(length(CAST(payload AS BLOB))),0)
                FROM receiver_session_pages WHERE router=? AND generation=?""",(router,generation)).fetchone()
            if pages>=1024 or bytes_used+size>16*1024*1024:
                raise EventConflict("Session manifest exceeds capacity")
            if offset!=next_offset:
                raise EventConflict("Session page out of sequence")
            if telemetry_pressure(db,size):
                raise sqlite3.OperationalError("Receiver session storage limit reached")
            db.execute("INSERT INTO receiver_session_pages VALUES(?,?,?,?,?)",(router,generation,offset,payload,len(rows)))
        elif not saved[2] or op=="project":
            count,distinct=db.execute("""SELECT count(*),count(DISTINCT json_extract(j.value,'$.session_id'))
               FROM receiver_session_pages p,json_each(p.payload) j WHERE p.router=? AND p.generation=?""",
               (router,generation)).fetchone()
            if count!=expected or distinct!=expected:
                raise EventConflict("Incomplete or nonunique session manifest")
            if op=="publish":
                if "customers" in data:
                    project_customer_sessions(db,router,generation,expires,data["customers"])
                db.execute("UPDATE receiver_session_batches SET published=1 WHERE router=? AND generation=?",(router,generation))
            if op=="project":
                pages = db.execute("""SELECT payload FROM receiver_session_pages
                    WHERE router=? AND generation=? ORDER BY page_offset""", (router,generation))
                return {"rows":[row for (payload,) in pages for row in json.loads(payload)]}
    return {"duplicate":False}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(READ_TIMEOUT_SECONDS)

    def log_request(self, code="-", size="-"):
        if getattr(self,"path","").partition("?")[0] == "/qa/development/receipt":
            return self.log_message('"%s" %s %s',"Development QA receipt",str(code),str(size))
        return super().log_request(code,size)

    def reply(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_telemetry(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            values = parse_qs(query, strict_parsing=True, max_num_fields=5, keep_blank_values=True)
            if not values.keys() <= {"family", "format", "limit", "source", "event_id"} or any(len(v) != 1 for v in values.values()):
                raise ValueError()
            family = values.get("family", [""])[0]
            format_name = values.get("format", ["json"])[0]
            limit = int(values.get("limit", ["100"])[0])
            source = values.get("source", [None])[0]
            event_id = values.get("event_id", [None])[0]
            if event_id is not None and (source is None or not 1 <= len(event_id) <= 200):
                raise ValueError()
            if source is not None and not 1 <= len(source) <= 200:
                raise ValueError()
            if family not in TELEMETRY_FAMILIES or format_name not in {"json", "csv"} or not 1 <= limit <= MAX_QUERY_ROWS:
                raise ValueError()
        except ValueError:
            return self.reply(400, {"error": "invalid_query"})
        try:
            rows = query_telemetry(family, limit, source, event_id)
        except sqlite3.Error:
            return self.reply(503, {"error": "storage_unavailable"})
        if format_name == "json":
            return self.reply(200, {"family": family, "rows": [
                {"received_at": at, "source": source, "event_id": event_id, "payload": json.loads(payload)}
                for at, source, event_id, payload in rows
            ]})
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(("received_at", "source", "event_id", "payload"))
        writer.writerows(map(csv_safe, row) for row in rows)
        body = output.getvalue().encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", 'attachment; filename="collector-' + family + '.csv"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def retention(self, update=False):
        token = TOKEN if update else os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or (not update and token == TOKEN) or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            with closing(connect_telemetry()) as db, db:
                if update:
                    if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                        return self.reply(400, {"error": "invalid_request_framing"})
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 1 <= size <= 512:
                        return self.reply(413, {"error": "invalid_size"})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        return self.reply(400, {"error": "incomplete_request"})
                    policy = parse_event(raw)
                    keys = ("retention_days", "max_mib", "reserve_mib")
                    if not isinstance(policy, dict) or set(policy) != set(keys) or any(type(policy[key]) is not int for key in keys):
                        raise ValueError()
                    days, limit, reserve = (policy[key] for key in keys)
                    if not (1 <= days <= 365 and 16 <= limit <= 120 and 64 <= reserve <= 8192):
                        raise ValueError()
                    db.execute("INSERT OR REPLACE INTO telemetry_policy VALUES (1,?,?,?)", (days, limit * 1048576, reserve * 1048576))
                else:
                    current = db.execute("SELECT retention_days,max_bytes,reserve_bytes FROM telemetry_policy WHERE id=1").fetchone()
                    days, maximum, minimum = current or (TELEMETRY_RETENTION_DAYS, TELEMETRY_MAX_BYTES, MIN_FREE_BYTES)
                    limit, reserve = maximum // 1048576, minimum // 1048576
            return self.reply(200, {"retention_days": days, "max_mib": limit, "reserve_mib": reserve})
        except (ValueError, TypeError, RecursionError):
            return self.reply(400, {"error": "invalid_retention_policy"})
        except (sqlite3.Error, OSError):
            return self.reply(503, {"error": "storage_unavailable"})

    def dis_participants(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            params = parse_qs(query, strict_parsing=True, max_num_fields=3)
            if set(params) != {"start", "end", "after"} or any(len(values) != 1 for values in params.values()):
                raise ValueError()
            start, end = (session_timestamp(params[key][0]) for key in ("start", "end"))
            after = int(params["after"][0])
            if not start or not end or not start < end or not 0 <= after < 2 ** 53:
                raise ValueError()
            with closing(connect_telemetry()) as db:
                rows = db.execute("""SELECT customer_id,count(DISTINCT printf('%d:%d:%s',router_id,length(session_id),session_id))
                    FROM pppoe_session_facts WHERE started_at < ? AND observed_until >= ? AND customer_id > ?
                    GROUP BY customer_id ORDER BY customer_id LIMIT 250""", (end,start,after)).fetchall()
            return self.reply(200, {"rows": [{"customer_id": customer, "session_count": count} for customer,count in rows]})
        except (ValueError, TypeError):
            return self.reply(400, {"error": "invalid_query"})
        except sqlite3.Error:
            return self.reply(503, {"error": "storage_unavailable"})

    def pppoe_query(self, path, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        authorization = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(authorization, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            params = parse_qs(query, strict_parsing=True, max_num_fields=3, keep_blank_values=True)
            if any(len(value) != 1 for value in params.values()):
                raise ValueError()
            if path == "/pppoe-usage" and set(params) == {"customer", "days"}:
                customer, days = (int(params[key][0]) for key in ("customer","days"))
                if not 0 < customer < 2 ** 53 or not 1 <= days <= 90:
                    raise ValueError()
                return self.reply(200, {"rows":pppoe_usage(customer,days)})
            if path == "/pppoe-history" and set(params) == {"customer", "start", "end"}:
                customer=int(params["customer"][0])
                start,end=(params[key][0] for key in ("start","end"))
                if not 0<customer<2**53 or (start and not session_timestamp(start)) or (end and not session_timestamp(end)):
                    raise ValueError()
                return self.reply(200,pppoe_history(customer,start,end))
            if path == "/pppoe-session" and set(params) == {"router", "ip", "at"}:
                router = int(params["router"][0])
                remote = str(ipaddress.ip_address(params["ip"][0]))
                at = session_timestamp(params["at"][0])
                if not 0 < router < 2 ** 53 or not at:
                    raise ValueError()
                with closing(connect_telemetry()) as db:
                    return self.reply(200, {"match":pppoe_ip_match(db,router,remote,at)})
            raise ValueError()
        except (ValueError, TypeError):
            return self.reply(400, {"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503, {"error":"storage_unavailable"})

    def nms_history(self, query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=6,keep_blank_values=True)
            keys=("device","metric","entity","start","end","bucket")
            if set(params)!=set(keys) or any(len(values)!=1 for values in params.values()):
                raise ValueError()
            raw_device,metric,entity,start,end,bucket=(params[key][0] for key in keys)
            device=int(raw_device)
            if (not 0<device<2**53 or not 1<=len(metric)<=80 or len(entity)>120 or bucket not in {"raw","hour","day"}
                or (start and not session_timestamp(start)) or (end and not session_timestamp(end))):
                raise ValueError()
            return self.reply(200,{"rows":nms_graph(device,metric,entity,start,end,bucket)})
        except (TypeError,ValueError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def router_ping(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth = self.headers.get("Authorization","").encode()
        if not token or token == TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params = parse_qs(query,strict_parsing=True,max_num_fields=6,keep_blank_values=True)
            if set(params)!={"routers","target","start","end","limit","offset"} or any(len(v)!=1 for v in params.values()):
                raise ValueError()
            routers = [int(raw) for raw in params["routers"][0].split(",")]
            target,start,end = (params[key][0] for key in ("target","start","end"))
            limit,offset = (int(params[key][0]) for key in ("limit","offset"))
            if (not 1<=len(routers)<=500 or any(not 0<router<2**53 for router in routers) or len(target)>64 or
                not 1<=limit<=200 or not 0<=offset<=100000 or
                (start and not session_timestamp(start)) or (end and not session_timestamp(end))):
                raise ValueError()
            return self.reply(200,ping_history(routers,target,start,end,limit,offset))
        except (TypeError,ValueError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def router_graph(self, query):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth = self.headers.get("Authorization","").encode()
        if not token or token == TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params = parse_qs(query,strict_parsing=True,max_num_fields=5,keep_blank_values=True)
            if set(params) != {"router","interface","start","end","group"} or any(len(values)!=1 for values in params.values()):
                raise ValueError()
            router = int(params["router"][0])
            interface, start, end, group = (params[key][0] for key in ("interface","start","end","group"))
            if (not 0<router<2**53 or len(interface)>128 or
                group not in {"raw","hourly_avg","daily_avg","lifetime_avg"} or
                (start and not session_timestamp(start)) or (end and not session_timestamp(end))):
                raise ValueError()
            return self.reply(200,bandwidth_graph(router,interface,start or None,end or None,group))
        except (TypeError,ValueError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def sample_alerts(self, query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=2)
            if set(params)!={"devices","rules"} or any(len(v)!=1 for v in params.values()):
                raise ValueError()
            devices,rules=([int(v) for v in params[key][0].split(",")] for key in ("devices","rules"))
            if len(devices)>500 or len(rules)>500 or any(not 0<v<2**53 for v in devices+rules):
                raise ValueError()
            with closing(connect_telemetry()) as db:
                db.row_factory=sqlite3.Row
                rows=db.execute("""SELECT a.id,a.device_id,a.entity_kind,a.entity_key,a.severity,a.message,a.detected_at,a.resolved_at,
                    d.state AS delivery_status
                  FROM nms_sample_alerts a LEFT JOIN nms_alert_deliveries d ON d.alert_id=a.id AND d.detected_at=a.detected_at
                  WHERE a.device_id IN (SELECT value FROM json_each(?)) AND a.rule_id IN (SELECT value FROM json_each(?))
                    AND (a.resolved_at IS NULL OR a.resolved_at>a.detected_at)
                  ORDER BY a.detected_at DESC,a.id DESC LIMIT 100""",(json.dumps(devices),json.dumps(rules))).fetchall()
            return self.reply(200,{"rows":[dict(row) for row in rows]})
        except (TypeError,ValueError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def webhook_delivery(self):
        auth=self.headers.get("Authorization","").encode()
        if not hmac.compare_digest(auth,("Bearer "+TOKEN).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length",[]))!=1:
                raise ValueError()
            size=int(self.headers.get("Content-Length","0"))
            if not 1<=size<=512:
                raise ValueError()
            raw=self.rfile.read(size)
            if len(raw)!=size:
                raise ValueError()
            data=parse_event(raw)
            if not isinstance(data,dict):
                raise ValueError()
            op=data.get("op")
            if op=="list" and set(data)=={"op"}:
                with closing(connect_telemetry()) as db:
                    db.row_factory=sqlite3.Row
                    rows=db.execute("""SELECT a.id,a.rule_id,a.device_id,a.severity,a.message,a.detected_at
                        FROM nms_sample_alerts a WHERE a.resolved_at IS NULL
                          AND julianday(a.sampled_at)>=julianday('now','-1 day')
                          AND NOT EXISTS(SELECT 1 FROM nms_alert_deliveries d
                                         WHERE d.alert_id=a.id AND d.detected_at=a.detected_at)
                        ORDER BY a.detected_at,a.id LIMIT 25""").fetchall()
                return self.reply(200,{"rows":[dict(row) for row in rows]})
            alert,stamp=data.get("id"),data.get("detected_at")
            if type(alert) is not int or not 0<alert<2**53 or not isinstance(stamp,str) or not session_timestamp(stamp):
                raise ValueError()
            with closing(connect_telemetry()) as db, db:
                if op=="claim" and set(data)=={"op","id","detected_at"}:
                    changed=db.execute("""INSERT OR IGNORE INTO nms_alert_deliveries
                          SELECT id,detected_at,'claimed' FROM nms_sample_alerts WHERE id=? AND detected_at=?
                            AND resolved_at IS NULL AND julianday(sampled_at)>=julianday('now','-1 day')""",(alert,stamp)).rowcount
                elif op=="finish" and set(data)=={"op","id","detected_at","state"} and data["state"] in ("sent","failed","unknown","skipped"):
                    changed=db.execute("UPDATE nms_alert_deliveries SET state=? WHERE alert_id=? AND detected_at=? AND state='claimed'",
                                       (data["state"],alert,stamp)).rowcount
                else:
                    raise ValueError()
            return self.reply(200,{"changed":changed==1})
        except (ValueError,TypeError,RecursionError):
            return self.reply(400,{"error":"invalid_delivery_request"})
        except (OSError,sqlite3.Error):
            return self.reply(503,{"error":"delivery_storage_unavailable"})

    def onu_matches(self, query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=1)
            if set(params)!={"links"} or len(params["links"])!=1:
                raise ValueError()
            raw=params["links"][0].split(",")
            if not 1<=len(raw)<=250:
                raise ValueError()
            links=[]
            for pair in raw:
                device,router=map(int,pair.split(":"))
                if not 0<device<2**53 or not 0<router<2**53:
                    raise ValueError()
                links.append((device,router))
            with closing(connect_telemetry()) as db:
                db.row_factory=sqlite3.Row
                rows=db.execute("""WITH eligible AS (
                    SELECT json_extract(value,'$[0]') AS device,json_extract(value,'$[1]') AS router FROM json_each(?)
                  ) SELECT o.device_id,o.pon,o.onu,o.mac,p.customer_id,p.router_id,o.sampled_at
                  FROM local_onu_macs o JOIN eligible e ON e.device=o.device_id
                  JOIN local_pppoe_macs p ON p.router_id=e.router AND p.mac=o.mac
                  WHERE julianday(o.sampled_at)>=julianday('now','-5 minutes')
                    AND julianday(o.sampled_at)<=julianday('now','+1 minute')
                    AND julianday(p.sampled_at)>=julianday('now','-5 minutes')
                    AND julianday(p.sampled_at)<=julianday('now','+1 minute')
                    AND NOT EXISTS(SELECT 1 FROM local_pppoe_macs other WHERE other.mac=p.mac
                      AND other.customer_id<>p.customer_id AND julianday(other.sampled_at)>=julianday('now','-5 minutes'))
                    AND NOT EXISTS(SELECT 1 FROM local_onu_macs other WHERE other.mac=o.mac
                      AND (other.device_id,other.pon,other.onu)<>(o.device_id,o.pon,o.onu)
                      AND julianday(other.sampled_at)>=julianday('now','-5 minutes'))
                  GROUP BY o.device_id,o.pon,o.onu HAVING count(DISTINCT p.router_id)=1
                  ORDER BY o.sampled_at DESC LIMIT 300""",(json.dumps(links),)).fetchall()
            return self.reply(200,{"rows":[dict(row) for row in rows]})
        except (TypeError,ValueError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def device_snapshots(self,query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=2)
            if set(params)!={"family","ids"} or any(len(v)!=1 for v in params.values()):
                raise ValueError()
            family=params["family"][0]
            ids=[int(value) for value in params["ids"][0].split(",")]
            if family not in {"olt","router_snapshot","pppoe_card","pppoe_summary"} or not 1<=len(ids)<=500 or any(not 0<key<2**53 for key in ids):
                raise ValueError()
            prefix="device:" if family=="olt" else "router:"
            with closing(connect_telemetry()) as db:
                db.row_factory=sqlite3.Row
                if family=="olt":
                    rows=db.execute("""WITH ranked AS (
                      SELECT CAST(substr(source,8) AS INTEGER) AS device_id,
                        json_extract(r.value,'$.type') AS sample_type,json_extract(r.value,'$.key') AS item_key,
                        json_extract(r.value,'$.status') AS status,json_extract(r.value,'$.rx') AS rx_power_dbm,
                        json_extract(r.value,'$.tx') AS tx_power_dbm, json_extract(t.payload,'$.source_timestamp') AS source_timestamp,
                        received_at,json_object('pon_key',json_extract(r.value,'$.pon'),'distance_m',json_extract(r.value,'$.distance')) AS payload_json,
                        row_number() OVER(PARTITION BY source,json_extract(r.value,'$.type'),json_extract(r.value,'$.key')
                          ORDER BY julianday(json_extract(t.payload,'$.source_timestamp')) DESC,t.rowid DESC) AS rank
                      FROM telemetry t,json_each(t.payload,'$.readings') r WHERE family=? AND source IN (SELECT value FROM json_each(?))
                    ) SELECT * FROM ranked WHERE rank=1 ORDER BY device_id,sample_type,item_key LIMIT 5000""",
                    (family,json.dumps([prefix+str(id_) for id_ in ids]))).fetchall()
                    return self.reply(200,{"rows":[dict(row) for row in rows]})
                rows=db.execute("""WITH ranked AS (
                  SELECT source,payload,event_id,received_at,row_number() OVER(PARTITION BY source
                    ORDER BY julianday(json_extract(payload,'$.source_timestamp')) DESC,rowid DESC) AS rank
                  FROM telemetry WHERE family=? AND source IN (SELECT value FROM json_each(?))
                ) SELECT * FROM ranked WHERE rank=1""",(family,json.dumps([prefix+str(id_) for id_ in ids]))).fetchall()
                return self.reply(200,{"rows":[{**json.loads(row["payload"]),"source":row["source"],"received_at":row["received_at"],
                         "event_id":row["event_id"]} for row in rows]})
        except (ValueError,TypeError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def customer_presence(self):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        if not token or token==TOKEN or not hmac.compare_digest(self.headers.get("Authorization","").encode(),("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length",[]))!=1:
                raise ValueError()
            size=int(self.headers["Content-Length"])
            if not 1<=size<=65536:
                return self.reply(413,{"error":"invalid_size"})
            routers=parse_event(self.rfile.read(size))
            if not isinstance(routers,list) or not 1<=len(routers)<=500 or any(
                not isinstance(row,list) or len(row)!=2 or type(row[0]) is not int or not 0<row[0]<2**53
                or not isinstance(row[1],str) or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}",row[1])
                for row in routers):
                raise ValueError()
            now=int(datetime.now(timezone.utc).timestamp()*1000)
            with closing(connect_telemetry()) as db:
                rows=db.execute("""SELECT s.customer,s.router,s.username,s.state,h.expires_at-120000
                    FROM receiver_customer_sessions s JOIN receiver_session_projection_heads h USING(router)
                    JOIN json_each(?) r ON json_extract(r.value,'$[0]')=h.router AND json_extract(r.value,'$[1]')=h.generation
                    WHERE h.expires_at>? AND h.expires_at<=? AND s.state IN ('online','offline')
                    LIMIT 25001""",(json.dumps(routers),now,now+120000)).fetchall()
            if len(rows)>25000:
                return self.reply(503,{"error":"presence_limit_exceeded"})
            return self.reply(200,{"rows":rows})
        except (ValueError,TypeError,RecursionError):
            return self.reply(400,{"error":"invalid_customer_presence"})
        except (OSError,sqlite3.Error):
            return self.reply(503,{"error":"storage_unavailable"})

    def customer_sessions(self, claim=False):
        token=TOKEN if claim else os.environ.get("COLLECTOR_QUERY_TOKEN","")
        if not token or (not claim and token==TOKEN) or not hmac.compare_digest(
            self.headers.get("Authorization","").encode(),("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length",[]))!=1:
                raise ValueError()
            size=int(self.headers["Content-Length"])
            if not 1<=size<=8192:
                return self.reply(413,{"error":"invalid_size"})
            data=parse_event(self.rfile.read(size))
            keys={"router","customers","generation"}|({"request","session_id","incarnation"} if claim else set())
            if not isinstance(data,dict) or set(data)!=keys:
                raise ValueError()
            router,customers,generation=(data[key] for key in ("router","customers","generation"))
            uuid=r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
            if (type(router) is not int or not 0<router<2**53 or not isinstance(generation,str) or not re.fullmatch(uuid,generation)
                or not isinstance(customers,list) or not 1<=len(customers)<=251
                or any(type(customer) is not int or not 0<customer<2**53 for customer in customers)):
                raise ValueError()
            if claim and (len(customers)!=1 or not isinstance(data["request"],str) or not re.fullmatch(uuid,data["request"])
                or not isinstance(data["incarnation"],str) or not re.fullmatch("[a-f0-9]{32}",data["incarnation"])
                or not isinstance(data["session_id"],str) or not re.fullmatch("[A-Za-z0-9:._-]{1,128}",data["session_id"])):
                raise ValueError()
            now=int(datetime.now(timezone.utc).timestamp()*1000)
            with closing(connect_telemetry()) as db, db:
                if claim:
                    db.execute("BEGIN IMMEDIATE")
                db.row_factory=sqlite3.Row
                rows=[dict(row) for row in db.execute("""SELECT s.customer,s.username,s.session_id,s.uptime_seconds,s.incarnation,
                    h.expires_at-120000 AS observed_at_ms FROM receiver_customer_sessions s
                    JOIN receiver_session_projection_heads h USING(router)
                    WHERE s.router=? AND h.generation=? AND h.expires_at>? AND h.expires_at<=?
                      AND s.state='online' AND s.uptime_seconds>=3
                      AND s.customer IN (SELECT value FROM json_each(?))""",
                    (router,generation,now,now+125000,json.dumps(customers)))]
                if claim:
                    if len(rows)!=1 or rows[0]["session_id"]!=data["session_id"] or rows[0]["incarnation"]!=data["incarnation"]:
                        rows=[]
                    else:
                        db.execute("DELETE FROM receiver_session_claims WHERE expires_at<?",(now,))
                        reserved=db.execute("INSERT OR IGNORE INTO receiver_session_claims VALUES(?,?)",
                                            (data["request"],now+600000)).rowcount
                        if not reserved:
                            rows=[]
            return self.reply(200,{"rows":rows})
        except (ValueError,TypeError,RecursionError):
            return self.reply(400,{"error":"invalid_customer_sessions"})
        except (OSError,sqlite3.Error):
            return self.reply(503,{"error":"storage_unavailable"})

    def published_session_identity(self, query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=4)
            if set(params)!={"router","generation","username","session_id"} or any(len(v)!=1 for v in params.values()):
                raise ValueError()
            router=int(params["router"][0])
            generation,username,session=(params[key][0] for key in ("generation","username","session_id"))
            if (not 0<router<2**53 or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}",generation)
                or not 1<=len(username)<=255 or not re.fullmatch(r"[A-Za-z0-9:._-]{1,128}",session)):
                raise ValueError()
            now=int(datetime.now(timezone.utc).timestamp()*1000)
            with closing(connect_telemetry()) as db:
                rows=db.execute("""SELECT json_extract(j.value,'$.session_id'),json_extract(j.value,'$.uptime_seconds')
                  FROM receiver_session_batches b JOIN receiver_session_pages p
                    ON p.router=b.router AND p.generation=b.generation,json_each(p.payload) j
                  WHERE b.router=? AND b.generation=? AND b.published=1 AND b.expires_at>?
                    AND lower(trim(json_extract(j.value,'$.name')))=lower(trim(?)) LIMIT 2""",
                    (router,generation,now,username)).fetchall()
            if len(rows)!=1 or rows[0][0]!=session:
                return self.reply(200,{"match":None})
            return self.reply(200,{"match":{"session_id":session,"uptime_seconds":rows[0][1]}})
        except (ValueError,TypeError):
            return self.reply(400,{"error":"invalid_session_identity"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def published_session_page(self, query):
        token=os.environ.get("COLLECTOR_QUERY_TOKEN","")
        auth=self.headers.get("Authorization","").encode()
        if not token or token==TOKEN or not hmac.compare_digest(auth,("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            params=parse_qs(query,strict_parsing=True,max_num_fields=3)
            if set(params)!={"router","generation","offset"} or any(len(v)!=1 for v in params.values()):
                raise ValueError()
            router,offset=int(params["router"][0]),int(params["offset"][0])
            generation=params["generation"][0]
            if not 0<router<2**53 or not 0<=offset<=50000:
                raise ValueError()
            now=int(datetime.now(timezone.utc).timestamp()*1000)
            with closing(connect_telemetry()) as db:
                published=db.execute("""SELECT expected FROM receiver_session_batches
                     WHERE router=? AND generation=? AND published=1 AND expires_at>?""",(router,generation,now)).fetchone()
                if not published:
                    return self.reply(404,{"error":"snapshot_unavailable"})
                page=db.execute("SELECT payload,row_count FROM receiver_session_pages WHERE router=? AND generation=? AND page_offset=?",
                                (router,generation,offset)).fetchone()
            if page:
                return self.reply(200,{"rows":json.loads(page[0]),"next_offset":offset+page[1],"total":published[0]})
            if offset==published[0]:
                return self.reply(200,{"rows":[],"next_offset":offset,"total":published[0]})
            return self.reply(404,{"error":"page_unavailable"})
        except (ValueError,TypeError):
            return self.reply(400,{"error":"invalid_query"})
        except sqlite3.Error:
            return self.reply(503,{"error":"storage_unavailable"})

    def history_snapshot(self):
        path = os.environ.get("COLLECTOR_HISTORY_EXPORT_FILE")
        token = os.environ.get("COLLECTOR_HISTORY_SNAPSHOT_TOKEN", "")
        query_token = os.environ.get("COLLECTOR_QUERY_TOKEN")
        if not path or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", token) or token in {TOKEN, query_token}:
            return self.reply(404, {"error": "not_found"})
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            snapshot = open(path, "rb")
        except OSError:
            return self.reply(503, {"error": "snapshot_unavailable"})
        with snapshot:
            metadata = os.fstat(snapshot.fileno())
            if not stat.S_ISREG(metadata.st_mode) or not 0 < metadata.st_size <= 128 * 1024 * 1024:
                return self.reply(503, {"error": "snapshot_unavailable"})
            self.send_response(200)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(metadata.st_size))
            self.end_headers()
            try:
                shutil.copyfileobj(snapshot, self.wfile, 1024 * 1024)
            except OSError:
                self.close_connection = True

    def development_qa_receipt(self, query):
        path=os.environ.get("COLLECTOR_DEVELOPMENT_QA_RECEIPT_FILE","")
        token=os.environ.get("COLLECTOR_DEVELOPMENT_QA_READ_TOKEN","")
        if not os.path.isabs(path) or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}",token) or token==TOKEN or any(
                k.startswith("COLLECTOR_") and k.endswith("_TOKEN") and
                k!="COLLECTOR_DEVELOPMENT_QA_READ_TOKEN" and v==token for k,v in os.environ.items()):
            return self.reply(404,{"error":"not_found"})
        auth=self.headers.get_all("Authorization",[])
        if len(auth)!=1 or not hmac.compare_digest(auth[0].encode(),("Bearer "+token).encode()):
            return self.reply(401,{"error":"unauthorized"})
        if query:
            return self.reply(400,{"error":"invalid_query"})
        try:
            with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),"rb") as source:
                meta=os.fstat(source.fileno())
                if (not stat.S_ISREG(meta.st_mode) or meta.st_uid!=0 or meta.st_mode&0o022 or
                    not 0<meta.st_size<=8192):
                    raise ValueError("Unsafe signed development receipt")
                raw=source.read(8193)
            if not 0<len(raw)<=8192:
                raise ValueError("Invalid signed development receipt size")
            envelope=json.loads(raw.decode("utf-8"))
            if (not isinstance(envelope,dict) or set(envelope)!={"payload","signature"} or
                not isinstance(envelope["payload"],str) or not 0<len(envelope["payload"])<=4096 or
                not isinstance(envelope["signature"],str) or not re.fullmatch(r"[0-9a-f]{128}",envelope["signature"])):
                raise ValueError("Invalid signed development receipt")
            payload=json.loads(envelope["payload"])
            known_ids={"billing-date-modes","pop-security"}
            if (not isinstance(payload,dict) or
                set(payload)-{"development_plan"}!={"lane","tenant","installation","candidate","attempt","observed_at_ms","checks"} or
                payload["lane"]!="development-only" or
                not all(isinstance(payload[k],str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}",payload[k])
                        for k in ("tenant","installation")) or
                not isinstance(payload["candidate"],str) or not re.fullmatch(r"[0-9a-f]{40}",payload["candidate"]) or
                type(payload["attempt"]) is not int or not 1<=payload["attempt"]<=128 or
                type(payload["observed_at_ms"]) is not int or not 0<payload["observed_at_ms"]<=int(time.time()*1000) or
                not isinstance(payload["checks"],list) or len(payload["checks"])!=len(known_ids)):
                raise ValueError("Invalid scoped development projection")
            seen=set()
            for check in payload["checks"]:
                if not isinstance(check,dict) or not isinstance(check.get("id"),str) or check["id"] not in known_ids-seen:
                    raise ValueError("Unknown or duplicate development check")
                seen.add(check["id"])
                if check.get("status")=="Reused Evidence":
                    if (set(check)!={"id","status","evidence_attempt"} or type(check["evidence_attempt"]) is not int or
                        not 1<=check["evidence_attempt"]<payload["attempt"]):
                        raise ValueError("Invalid development evidence lineage")
                elif set(check)!={"id","status"} or check["status"] not in ("Pending","PASS","FAIL","Not Applicable"):
                    raise ValueError("Invalid development check")
            if "development_plan" in payload:
                plan=payload["development_plan"]
                if (not isinstance(plan,dict) or set(plan)!={"mode","base_sha","module"} or
                    plan["mode"] not in ("smart","quick","module") or not isinstance(plan["base_sha"],str) or
                    not re.fullmatch(r"[0-9a-f]{40}",plan["base_sha"]) or plan["base_sha"]==payload["candidate"]):
                    raise ValueError("Invalid scoped development plan")
                selected={row["id"] for row in payload["checks"] if row["status"]!="Not Applicable"}
                field=plan["module"]
                expected={"billing-date-modes":"billing-date-modes","pop-security-smoke":"pop-security"}
                if not selected or (plan["mode"]=="module" and
                    (not isinstance(field,str) or field not in expected or selected!={expected[field]})) or (
                    plan["mode"]!="module" and field is not None):
                    raise ValueError("Invalid scoped development plan selection")
            # The ERP checks the Ed25519 signature and exact installation scope.
            # Never expose the private QA DB or staging key through this receiver.
            if len(json.dumps(envelope).encode())>16384:
                raise ValueError("Invalid serialized development receipt size")
        except (OSError,ValueError,UnicodeError):
            return self.reply(503,{"error":"development_receipt_unavailable"})
        return self.reply(200,envelope)

    def do_GET(self):
        route = self.path.partition("?")
        if HISTORY_SNAPSHOT and route[0] not in HISTORY_ENDPOINTS:
            return self.reply(404, {"error": "not_found"})
        if route[0] == "/qa/development/receipt":
            return self.development_qa_receipt(route[2])
        if self.path == "/history-snapshot":
            return self.history_snapshot()
        if route[0] == "/session-identity":
            return self.published_session_identity(route[2])
        if route[0] == "/session-pages":
            return self.published_session_page(route[2])
        if route[0] == "/device-snapshots":
            return self.device_snapshots(route[2])
        if route[0] == "/onu-matches":
            return self.onu_matches(route[2])
        if route[0] == "/nms-history":
            return self.nms_history(route[2])
        if route[0] == "/ping-history":
            return self.router_ping(route[2])
        if route[0] == "/bandwidth-graph":
            return self.router_graph(route[2])
        if route[0] in {"/pppoe-usage","/pppoe-session","/pppoe-history"}:
            return self.pppoe_query(route[0],route[2])
        if self.path.startswith("/nms-sample-alerts?"):
            return self.sample_alerts(urlsplit(self.path).query)
        if self.path.startswith("/dis-participants?"):
            return self.dis_participants(urlsplit(self.path).query)
        if self.path == "/retention":
            return self.retention()
        if self.path.startswith("/telemetry?"):
            return self.send_telemetry(urlsplit(self.path).query)
        if self.path == "/health":
            self.reply(200, {"status": "ok"})
        else:
            self.reply(404, {"error": "not_found"})

    def session_pages(self):
        auth=self.headers.get("Authorization","").encode()
        if not hmac.compare_digest(auth,("Bearer "+TOKEN).encode()):
            return self.reply(401,{"error":"unauthorized"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length",[]))!=1:
                raise ValueError()
            size=int(self.headers.get("Content-Length","0"))
            if not 1<=size<=16*1024*1024:
                raise ValueError()
            raw=self.rfile.read(size)
            if len(raw)!=size:
                raise ValueError()
            data=parse_event(raw)
            if size>50000 and (not isinstance(data,dict) or data.get("op")!="publish" or "customers" not in data):
                raise ValueError()
            result=session_page_action(data)
            return self.reply(200,{"ack":True,**result})
        except EventConflict:
            return self.reply(409,{"error":"session_manifest_conflict"})
        except (ValueError,TypeError,RecursionError):
            return self.reply(400,{"error":"invalid_session_page"})
        except (OSError,sqlite3.Error):
            return self.reply(503,{"error":"session_storage_unavailable"})

    def session_membership(self):
        token = os.environ.get("COLLECTOR_QUERY_TOKEN", "")
        auth = self.headers.get("Authorization", "").encode()
        if not token or token == TOKEN or not hmac.compare_digest(auth, ("Bearer " + token).encode()):
            return self.reply(401, {"error": "unauthorized"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                raise ValueError()
            size = int(self.headers["Content-Length"])
            if not 1 <= size <= 16 * 1024 * 1024:
                return self.reply(413, {"error": "invalid_size"})
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError()
            data = parse_event(raw)
            if not isinstance(data, dict) or set(data) != {"router", "generation", "names"}:
                raise ValueError()
            router, generation, names = (data[key] for key in ("router", "generation", "names"))
            if (type(router) is not int or not 0 < router < 2**53
                    or not isinstance(generation, str)
                    or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", generation)
                    or not isinstance(names, list) or len(names) > 50000
                    or any(not isinstance(name, str) or not 1 <= len(name) <= 255 for name in names)):
                raise ValueError()
            now = int(datetime.now(timezone.utc).timestamp() * 1000)
            with closing(connect_telemetry()) as db:
                result = db.execute("""WITH published AS MATERIALIZED (
                      SELECT router,generation FROM receiver_session_batches
                      WHERE router=? AND generation=? AND published=1 AND expires_at>?
                    ), active AS MATERIALIZED (
                      SELECT DISTINCT json_extract(j.value,'$.name') name
                      FROM published b JOIN receiver_session_pages p USING(router,generation), json_each(p.payload) j
                    )
                    SELECT (SELECT count(*) FROM published), count(*)
                    FROM (SELECT DISTINCT value FROM json_each(?)) inventory JOIN active ON active.name=inventory.value""",
                    (router, generation, now, json.dumps(names, ensure_ascii=False))).fetchone()
            if not result[0]:
                return self.reply(404, {"error": "snapshot_unavailable"})
            return self.reply(200, {"online": result[1]})
        except (ValueError, TypeError, RecursionError):
            return self.reply(400, {"error": "invalid_session_membership"})
        except (OSError, sqlite3.Error):
            return self.reply(503, {"error": "session_storage_unavailable"})

    def do_POST(self):
        if HISTORY_SNAPSHOT and (not INGEST_QUEUE or self.path != "/telemetry"):
            self.close_connection = True
            return self.reply(503, {"error": "read_only_receiver"})
        if self.path == "/customer-presence":
            return self.customer_presence()
        if self.path == "/customer-sessions":
            return self.customer_sessions()
        if self.path == "/customer-session-claim":
            return self.customer_sessions(claim=True)
        if self.path == "/session-membership":
            return self.session_membership()
        if self.path == "/session-pages":
            return self.session_pages()
        if self.path == "/nms-webhook-delivery":
            return self.webhook_delivery()
        if self.path == "/retention":
            return self.retention(update=True)
        if self.path not in {"/ingest", "/telemetry"}:
            return self.reply(404, {"error": "not_found"})

        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth.encode("utf-8"), ("Bearer " + TOKEN).encode("utf-8")):
            return self.reply(401, {"error": "unauthorized"})

        try:
            # This endpoint reads a bounded Content-Length body, never a chunked
            # or ambiguously framed request. Do not wait forever for short bodies.
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                return self.reply(400, {"error": "invalid_request_framing"})
            size = int(self.headers.get("Content-Length", "0"))
            max_body = MAX_BODY + 512 * 1024 if self.path == "/telemetry" else MAX_BODY
            if size <= 0 or size > max_body:
                return self.reply(413, {"error": "invalid_size"})

            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.reply(400, {"error": "incomplete_request"})
            event = parse_event(raw)
            if not isinstance(event, dict):
                return self.reply(400, {"error": "invalid_event"})

            event_id = event.get("event_id")
            source = event.get("source")

            if not isinstance(event_id, str) or not (1 <= len(event_id) <= 200):
                return self.reply(400, {"error": "invalid_event_id"})
            if not isinstance(source, str) or not (1 <= len(source) <= 200):
                return self.reply(400, {"error": "invalid_source"})

            if HISTORY_SNAPSHOT:
                duplicate = queue_telemetry(event)
            else:
                duplicate = store_telemetry(event) if self.path == "/telemetry" else persist_event(event)

            self.reply(200, {
                "ack": True,
                "event_id": event_id,
                "duplicate": duplicate
            })

        except EventConflict:
            self.reply(409, {"ack": False, "error": "event_id_conflict"})
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, {"error": "invalid_request"})
        except (socket.timeout, TimeoutError):
            self.close_connection = True
            self.reply(408, {"error": "request_timeout"})
        except sqlite3.Error:
            self.reply(503, {"error": "storage_unavailable"})

if __name__ == "__main__":
    os.umask(0o077)
    if not HISTORY_SNAPSHOT:
        with closing(connect()):
            pass
    cef_root = os.environ.get("COLLECTOR_CEF_DIR") if os.name != "nt" else None
    if HISTORY_SNAPSHOT and INGEST_QUEUE:
        if Path(INGEST_QUEUE).resolve() in {Path(HISTORY_SNAPSHOT).resolve(), Path(DB).resolve(), Path(DB + ".telemetry").resolve()}:
            raise SystemExit("Standby queue must have a separate database")
        threading.Thread(target=poll_primary_ingest, args=standby_replay_destination(), daemon=True).start()
    if cef_root and (not HISTORY_SNAPSHOT or INGEST_QUEUE):
        threading.Thread(target=poll_cef, args=(cef_root,), daemon=True).start()
    bind = "127.0.0.1" if os.name == "nt" else os.environ.get("COLLECTOR_BIND", "0.0.0.0")
    ThreadingHTTPServer((bind, 8080), Handler).serve_forever()

