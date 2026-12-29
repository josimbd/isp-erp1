#!/usr/bin/env python3
"""Inspect the existing Oracle JSON receiver without changing its DB or service.
Only explicitly normalized Flow/NAT batches can be staged, never arbitrary logs.
Default mode reports aggregate counts only. Network delivery requires explicit
--sync-once and --enable-send after operator approval."""
import argparse
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing

spec=importlib.util.spec_from_file_location("forwarder",Path(__file__).with_name("cloud-ip-log-forwarder.py"))
forwarder=importlib.util.module_from_spec(spec)
spec.loader.exec_module(forwarder)

def open_receiver(path):
    path=Path(path).resolve(strict=True)
    db=sqlite3.connect(path.as_uri()+"?mode=ro",uri=True,timeout=5)
    db.execute("PRAGMA query_only=ON")
    columns={x[1] for x in db.execute("PRAGMA table_info(events)")}
    if not {"event_id","source","payload","received_at"}<=columns:
        db.close()
        raise ValueError("Unsupported receiver schema")
    return db

def strict_object(pairs):
    out={}
    for k,v in pairs:
        if k in out: raise ValueError("Duplicate JSON field")
        out[k]=v
    return out

def reject_constant(_): raise ValueError("Nonfinite JSON")

def examine(db,source,after,limit,spool=None,namespace=None):
    # Explicit source selection prevents cross-router source inference. Cursor
    # is returned to the operator, not persisted or advanced automatically.
    if not 1<=limit<=500 or after<0:raise ValueError("Invalid batch window")
    result={"examined":0,"eligible":0,"unsupported":0,"staged":0,"duplicate":0,"last_rowid":after,"blocked_at":None}
    rows=db.execute("SELECT rowid,event_id,source,payload FROM events WHERE source=? AND rowid>? ORDER BY rowid LIMIT ?",(source,after,limit))
    for rid,eid,src,raw in rows:
        result["examined"]+=1
        try:
            if not isinstance(raw,str) or len(raw)>32768:raise ValueError("Unsupported payload size")
            event=json.loads(raw,object_pairs_hook=strict_object,parse_constant=reject_constant)
            if not isinstance(event,dict) or set(event)!={"event_id","source","event_type","timestamp","records"}:
                raise ValueError("Not a normalized receiver envelope")
            if event["event_id"]!=eid or event["source"]!=src:raise ValueError("Receiver identity mismatch")
            batch={"source_id":eid,"event_type":event["event_type"],"timestamp":event["timestamp"],"records":event["records"]}
            forwarder.normalize(batch,namespace or "inspection")
        except (ValueError,TypeError,RecursionError,OverflowError):
            result["unsupported"]+=1
            if spool is not None:
                result["blocked_at"]=rid
                break
            result["last_rowid"]=rid
            continue
        result["eligible"]+=1
        if spool is not None:
            if forwarder.enqueue(spool,batch,namespace):result["staged"]+=1
            else:result["duplicate"]+=1
        result["last_rowid"]=rid
    return result

def anchor_at(db, source, rowid):
    row=db.execute("SELECT event_id,source,payload,received_at FROM events WHERE rowid=? AND source=?",(rowid,source)).fetchone()
    if row is None:
        raise ValueError("Source checkpoint missing; reconcile receiver restore or rotation")
    return hashlib.sha256(json.dumps(row,ensure_ascii=True,separators=(",",":")).encode()).hexdigest()

def checkpointed_stage(db,spool,source,namespace,limit):
    # This metadata lives only in the separate private forwarder spool.
    # Never change the existing receiver DB, D1, or the saved raw events.
    db_path=db.execute("PRAGMA database_list").fetchone()[2]
    identity=os.stat(db_path)
    source_key=hashlib.sha256(json.dumps([db_path,identity.st_dev,identity.st_ino,source],ensure_ascii=True).encode()).hexdigest()
    with spool:
        spool.execute("BEGIN IMMEDIATE")
        spool.execute("""CREATE TABLE IF NOT EXISTS oracle_sync_checkpoint(
            id INTEGER PRIMARY KEY CHECK(id=1), source_key TEXT NOT NULL,
            last_rowid INTEGER NOT NULL, anchor TEXT NOT NULL)""")
        saved=spool.execute("SELECT source_key,last_rowid,anchor FROM oracle_sync_checkpoint WHERE id=1").fetchone()
        if saved is None:
            # Do not silently adopt an existing manually staged queue with
            # an unverified source mapping or replay cursor.
            if spool.execute("SELECT EXISTS(SELECT 1 FROM spool)").fetchone()[0]:
                raise ValueError("Existing unbound spool; reconcile before scheduled sync")
            spool.execute("INSERT INTO oracle_sync_checkpoint VALUES(1,?,0,'')",(source_key,))
            saved=(source_key,0,"")
        if saved[0]!=source_key:
            raise ValueError("Receiver source binding mismatch")
    after,anchor=saved[1:]
    if type(after) is not int or after<0 or (after==0 and anchor!=""):
        raise ValueError("Invalid checkpoint")
    # Hold a consistent read snapshot across anchor check and staging.
    # A source restore/rotation that changes the saved anchor fails closed.
    with db:
        db.execute("BEGIN")
        if after and anchor_at(db,source,after)!=anchor:
            raise ValueError("Source checkpoint changed; reconcile receiver")
        if not 1<=limit<=500:
            raise ValueError("Invalid sync limit")
        pending,total=spool.execute("SELECT SUM(state!='acked'),COUNT(*) FROM spool").fetchone()
        # A full pending queue must still be able to drain on the next cycle.
        # Bound this staging window to available capacity; never drop records.
        slots=max(0,min(limit,forwarder.MAX_PENDING-(pending or 0),forwarder.MAX_ROWS-total))
        if slots:
            result=examine(db,source,after,slots,spool,namespace)
        else:
            result={"examined":0,"eligible":0,"unsupported":0,"staged":0,
                    "duplicate":0,"last_rowid":after,"blocked_at":None}
        result["capacity_limited"]=slots<limit
        last=result["last_rowid"]
        current=os.stat(db_path)
        if (current.st_dev,current.st_ino)!=(identity.st_dev,identity.st_ino):
            raise ValueError("Receiver replaced during staging; reconcile before sync")
        if last>after:
            new_anchor=anchor_at(db,source,last)
            # Every eligible row was committed to the spool first. A crash
            # before this cursor commit safely replays stable event IDs.
            with spool:
                cursor=spool.execute("""UPDATE oracle_sync_checkpoint SET last_rowid=?,anchor=?
                    WHERE id=1 AND source_key=? AND last_rowid=? AND anchor=?""",
                    (last,new_anchor,source_key,after,anchor))
                if cursor.rowcount!=1:
                    raise ValueError("Concurrent sync checkpoint changed; replay safely")
    return result

def sync_once(db,spool,source,namespace,router,limit,enable_send=False,token="",
              drain_limit=20,retry_attempts=3,send=forwarder.post,pause=forwarder.time.sleep):
    if spool.execute("SELECT router_id,source FROM binding WHERE id=1").fetchone()!=(router,namespace):
        raise ValueError("Spool router/source binding mismatch")
    if not 1<=limit<=500 or not 1<=drain_limit<=100 or not 1<=retry_attempts<=5:
        raise ValueError("Invalid sync bounds")
    if enable_send and not re.fullmatch(r"[a-fA-F0-9]{64}",token or ""):
        raise ValueError("Router token required in protected environment")
    result=checkpointed_stage(db,spool,source,namespace,limit)
    # An unsupported source row blocks delivery until reconciliation. Already
    # staged records remain intact; a capacity-only limit can still drain.
    result["delivery_attempted"]=bool(enable_send and result["blocked_at"] is None)
    result["acked_batches"]=0
    if result["delivery_attempted"]:
        result["acked_batches"]=forwarder.drain(spool,router,token,drain_limit,
                                                  send=send,pause=pause,retry_attempts=retry_attempts)
    # Report post-drain headroom separately from the pre-stage window flag.
    # ACKed rows still consume the durable event-ID/digest ledger limit.
    # Never roll over, purge, or increase either limit automatically.
    pending,unacked,total=spool.execute("""SELECT
        COUNT(CASE WHEN state='pending' THEN 1 END),
        COUNT(CASE WHEN state!='acked' THEN 1 END),
        COUNT(*) FROM spool""").fetchone()
    result["pending_batches"]=pending
    result["capacity"]={
        "unacked_batches":unacked,
        "pending_limit":forwarder.MAX_PENDING,
        "pending_slots":max(0,forwarder.MAX_PENDING-unacked),
        "ledger_rows":total,
        "ledger_limit":forwarder.MAX_ROWS,
        "ledger_slots":max(0,forwarder.MAX_ROWS-total),
        "pending_limit_reached":unacked>=forwarder.MAX_PENDING,
        "ledger_limit_reached":total>=forwarder.MAX_ROWS,
    }
    return result

def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--db",default="/opt/jupiterbd-collector/data/receiver.db")
    p.add_argument("--source",required=True,help="Verified existing event source; not a guessed router ID")
    p.add_argument("--after-rowid",type=int,default=0)
    p.add_argument("--limit",type=int,default=100)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument("--stage",action="store_true")
    mode.add_argument("--sync-once",action="store_true",
                      help="Resume a bounded checkpointed cycle; stage only unless --enable-send")
    p.add_argument("--enable-send",action="store_true")
    p.add_argument("--drain-limit",type=int,choices=range(1,101),default=20)
    p.add_argument("--retry-attempts",type=int,choices=range(1,6),default=3)
    p.add_argument("--spool")
    p.add_argument("--router-id",type=int)
    p.add_argument("--namespace")
    a=p.parse_args()
    if not 1<=len(a.source)<=200 or not 1<=a.limit<=500 or a.after_rowid<0:p.error("Invalid inspection range")
    staging=a.stage or a.sync_once
    if staging and (not a.spool or not a.router_id or a.router_id<1 or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}",a.namespace or "")):
        p.error("Staging requires explicit verified router ID, namespace and private spool")
    if not staging and any(x is not None for x in (a.spool,a.router_id,a.namespace)):
        p.error("Staging options require --stage or --sync-once")
    if a.enable_send and not a.sync_once:
        p.error("--enable-send requires --sync-once")
    if a.sync_once and a.after_rowid!=0:
        p.error("Checkpointed sync does not accept a manual cursor")
    token=os.environ.get("JUPITER_ROUTER_TOKEN","") if a.enable_send else ""
    if a.enable_send and not re.fullmatch(r"[a-fA-F0-9]{64}",token):
        p.error("Router token required in protected environment")
    with closing(open_receiver(a.db)) as db:
        if staging:
            receiver_path,spool_path=Path(a.db).resolve(),Path(a.spool).resolve()
            if receiver_path==spool_path or (spool_path.exists() and os.path.samefile(receiver_path,spool_path)):
                raise ValueError("Spool must be a separate file")
            with closing(forwarder.open_spool(a.spool,a.router_id,a.namespace)) as spool:
                if a.sync_once:
                    result=sync_once(db,spool,a.source,a.namespace,a.router_id,a.limit,
                                     a.enable_send,token,a.drain_limit,a.retry_attempts)
                else:
                    if spool.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='oracle_sync_checkpoint'").fetchone():
                        raise ValueError("Use checkpointed sync for this bound spool")
                    result=examine(db,a.source,a.after_rowid,a.limit,spool,a.namespace)
        else:result=examine(db,a.source,a.after_rowid,a.limit)
    print(json.dumps(result,sort_keys=True))
    return 2 if result["blocked_at"] is not None or result.get("capacity_limited",False) or (a.enable_send and result["pending_batches"]>0) else 0
if __name__=="__main__":
    try:sys.exit(main())
    except (ValueError,TypeError,OSError,sqlite3.Error):
        print("Inspection stopped; verify receiver schema, source mapping and private spool. No raw event printed.",file=sys.stderr)
        sys.exit(1)
