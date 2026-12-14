#!/usr/bin/env python3
"""Optional isolated archive receiver. Never opens the existing Collector database.

Bind only to configured loopback behind the installation's authenticated TLS
reverse proxy. Store sealed objects in a dedicated private SQLite file. No
installation, activation, or connection to ERP occurs by importing this module.
"""
import argparse
import base64
import hashlib
import hmac
import ipaddress
import json
import math
import os
import pathlib
import re
import sqlite3
import time
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

FAMILIES = ('ping','graph','monitoring','btrc','media','backup')
DAY = 86400000
MAX_WIRE = 256*1024
MAX_REQUEST = 1024*1024
METRICS = {'ping_latency_ms','packet_loss_percent','rx_bps','tx_bps'}
MARKER = 'erp-isolated-storage-archive-v1'
DDL = (
    'CREATE TABLE archive_meta(marker TEXT PRIMARY KEY, tenant TEXT NOT NULL, archive TEXT NOT NULL, families TEXT NOT NULL, metrics INTEGER NOT NULL) WITHOUT ROWID',
    'CREATE TABLE archive_records(object_key TEXT PRIMARY KEY, family TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, wire TEXT NOT NULL, UNIQUE(family,event_id)) WITHOUT ROWID',
    'CREATE INDEX archive_expiry ON archive_records(family,expires_at)',
    'CREATE TABLE archive_metrics(metric TEXT NOT NULL, series TEXT NOT NULL, value REAL NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(metric,series)) WITHOUT ROWID',
)

class ArchiveError(Exception):
    def __init__(self,status): self.status=status


def segment(v,max_len=128):
    return isinstance(v,str) and len(v)<=max_len and re.fullmatch('[A-Za-z0-9][A-Za-z0-9_-]*',v) is not None


def token_ok(v):
    return isinstance(v,str) and re.fullmatch('[A-Za-z0-9_-]{32,128}',v) is not None


def expiry(family,created):
    return created+DAY if family=='ping' else created+90*DAY if family=='monitoring' else 0


def now_ms(): return int(time.time()*1000)


class StorageArchive:
    def __init__(self, config):
        required={'tenant','archive','database','families','readToken','writeToken','maxBytes','metricsEnabled'}
        if not isinstance(config,dict) or not required<=set(config): raise ValueError('Archive configuration incomplete')
        self.tenant=config['tenant'];self.archive=config['archive'];self.families=tuple(config['families'])
        self.read_token=config['readToken'];self.write_token=config['writeToken'];self.max_bytes=config['maxBytes'];self.metrics=config['metricsEnabled']
        if not segment(self.tenant,64) or not segment(self.archive) or not self.families or len(set(self.families))!=len(self.families) or not set(self.families)<=set(FAMILIES): raise ValueError('Invalid archive scope')
        if not token_ok(self.read_token) or not token_ok(self.write_token) or hmac.compare_digest(self.read_token,self.write_token): raise ValueError('Separate scoped credentials required')
        if type(self.max_bytes) is not int or not 4*1024*1024<=self.max_bytes<=1024**4 or type(self.metrics) is not bool: raise ValueError('Invalid archive quota')
        if self.metrics and not set(self.families)<= {'ping','graph'}: raise ValueError('Metrics archive must contain telemetry only')
        p=pathlib.Path(config['database']).absolute();parent=p.parent.resolve(strict=True)
        if p.parent!=parent or parent.stat().st_mode&0o077 or p.is_symlink(): raise ValueError('Dedicated private archive directory required')
        self.path=p;fresh=not p.exists()
        if fresh:
            fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600);os.close(fd)
            with closing(sqlite3.connect(p)) as db:
                db.execute('PRAGMA auto_vacuum=INCREMENTAL')
                db.execute('BEGIN')
                for sql in DDL: db.execute(sql)
                db.execute('INSERT INTO archive_meta VALUES(?,?,?,?,?)',self.identity())
                db.commit()
        if not p.is_file() or p.stat().st_mode&0o077: raise ValueError('Private archive file required')
        # Read-only inspection before any quota, retention or record operation.
        with closing(sqlite3.connect(p.as_uri()+'?mode=ro',uri=True)) as db:
            names={r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
            if names!={'archive_meta','archive_records','archive_metrics'} or db.execute('SELECT * FROM archive_meta').fetchall()!=[self.identity()]: raise ValueError('Refusing unrelated archive/database')
            actual={r[0] for r in db.execute("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")}
            if actual!=set(DDL) or db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]: raise ValueError('Archive schema or integrity mismatch')

    def identity(self): return (MARKER,self.tenant,self.archive,json.dumps(sorted(self.families)),int(self.metrics))
    def connect(self,write=False):
        db=sqlite3.connect(self.path.as_uri()+('?mode=rw' if write else '?mode=ro'),uri=True,timeout=5)
        db.execute('PRAGMA trusted_schema=OFF')
        if not write: db.execute('PRAGMA query_only=ON')
        else:
            pages=db.execute('PRAGMA page_count').fetchone()[0];size=db.execute('PRAGMA page_size').fetchone()[0];cap=self.max_bytes//size
            if pages>cap: db.close();raise ArchiveError(507)
            db.execute('PRAGMA max_page_count='+str(cap))
        return db

    def health(self): return {'protocol':MARKER,'tenant':self.tenant,'archive':self.archive,'families':list(self.families),'metricsEnabled':self.metrics}

    def validate(self,record,now):
        keys={'tenant','family','id','createdAt','expiresAt','wire','digest'}
        if not isinstance(record,dict) or set(record)!=keys or record['tenant']!=self.tenant or record['family'] not in self.families or not segment(record['id']): raise ArchiveError(400)
        family=record['family'];created=record['createdAt'];expires=record['expiresAt'];wire=record['wire'];digest=record['digest']
        if type(created) is not int or not 0<=created<=now+300000 or type(expires) is not int or expires!=expiry(family,created): raise ArchiveError(400)
        if expires and expires<=now: raise ArchiveError(410)
        if not isinstance(wire,str) or not isinstance(digest,str) or not re.fullmatch('[0-9a-f]{64}',digest): raise ArchiveError(400)
        try: raw=wire.encode('utf-8');v=json.loads(wire)
        except (ValueError,UnicodeError): raise ArchiveError(400)
        if len(raw)>MAX_WIRE or hashlib.sha256(raw).hexdigest()!=digest or not isinstance(v,dict) or v.get('version')!=1 or any(v.get(k)!=record[k] for k in ('tenant','family','id','createdAt','expiresAt')): raise ArchiveError(400)
        if family in ('ping','graph'):
            if not isinstance(v.get('payload'),str): raise ArchiveError(400)
        else:
            try:
                iv=base64.b64decode(v.get('iv',''),validate=True);cipher=base64.b64decode(v.get('ciphertext',''),validate=True)
            except (TypeError,ValueError): raise ArchiveError(400)
            if v.get('algorithm')!='A256GCM' or len(iv)!=12 or len(cipher)<16: raise ArchiveError(400)
        metric=None
        if self.metrics:
            try: metric=json.loads(v['payload'])
            except (ValueError,KeyError): raise ArchiveError(400)
            if not isinstance(metric,dict) or set(metric)!={'metric','series','value'} or metric['metric'] not in METRICS or not segment(metric['series']) or type(metric['value']) not in (int,float) or not math.isfinite(metric['value']) or metric['value']<0: raise ArchiveError(400)
        key='erp-v1/'+self.tenant+'/'+family+'/'+record['id']+'/'+digest+'.json'
        return key,metric

    def put(self,key,record,now=None):
        now=now_ms() if now is None else now
        expected,metric=self.validate(record,now)
        if key!=expected: raise ArchiveError(400)
        with closing(self.connect(True)) as db:
            db.execute('BEGIN IMMEDIATE')
            prior=db.execute('SELECT object_key,digest,wire FROM archive_records WHERE family=? AND event_id=?',(record['family'],record['id'])).fetchone()
            duplicate=prior is not None
            if prior and prior!=(key,record['digest'],record['wire']): raise ArchiveError(409)
            if not prior:
                db.execute('INSERT INTO archive_records VALUES(?,?,?,?,?,?,?)',(key,record['family'],record['id'],record['digest'],record['createdAt'],record['expiresAt'],record['wire']))
            if metric:
                db.execute('INSERT INTO archive_metrics VALUES(?,?,?,?,?) ON CONFLICT(metric,series) DO UPDATE SET value=excluded.value,created_at=excluded.created_at,expires_at=excluded.expires_at WHERE excluded.created_at>archive_metrics.created_at',(metric['metric'],metric['series'],metric['value'],record['createdAt'],record['expiresAt']))
            db.commit()
        return {'state':'verified','key':key,'digest':record['digest'],'duplicate':duplicate}

    def get(self,key,now=None):
        if not isinstance(key,str) or len(key)>400 or not key.startswith('erp-v1/'+self.tenant+'/'): raise ArchiveError(404)
        now=now_ms() if now is None else now
        with closing(self.connect()) as db:
            row=db.execute('SELECT wire FROM archive_records WHERE object_key=? AND (expires_at=0 OR expires_at>?)',(key,now)).fetchone()
        if row is None: raise ArchiveError(404)
        return row[0]

    def cleanup(self,now=None):
        now=now_ms() if now is None else now
        with closing(self.connect(True)) as db:
            db.execute('BEGIN IMMEDIATE')
            n=db.execute("DELETE FROM archive_records WHERE object_key IN (SELECT object_key FROM archive_records WHERE family IN ('ping','monitoring') AND expires_at>0 AND expires_at<=? LIMIT 10000)",(now,)).rowcount
            db.execute('DELETE FROM archive_metrics WHERE expires_at>0 AND expires_at<=?',(now,));db.commit()
            db.execute('PRAGMA incremental_vacuum(256)')
        return n

    def prometheus(self,now=None):
        if not self.metrics: raise ArchiveError(404)
        now=now_ms() if now is None else now
        with closing(self.connect()) as db:
            rows=db.execute('SELECT metric,series,value FROM archive_metrics WHERE expires_at=0 OR expires_at>? ORDER BY metric,series LIMIT 10001',(now,)).fetchall()
        if len(rows)>10000: raise ArchiveError(503)
        if any(m not in METRICS or not segment(s) for m,s,_ in rows): raise ArchiveError(503)
        return ''.join(f'erp_{m}{{tenant="{self.tenant}",series="{s}"}} {v}\n' for m,s,v in rows)


def make_handler(archive):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass  # never log URLs, bearer tokens or payloads
        def reply(self,status,body,kind='application/json'):
            data=(json.dumps(body,separators=(',',':')) if kind=='application/json' else body).encode('utf-8')
            self.send_response(status);self.send_header('Content-Type',kind);self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
        def process(self,write=False):
            token=archive.write_token if write else archive.read_token
            if not hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+token): raise ArchiveError(401)
            u=urlsplit(self.path)
            if not write and u.path=='/storage-archive/v1/health' and not u.query: return self.reply(200,archive.health())
            if not write and u.path=='/metrics' and not u.query: return self.reply(200,archive.prometheus(),'text/plain; version=0.0.4')
            if u.path!='/storage-archive/v1/record': raise ArchiveError(404)
            q=parse_qs(u.query,strict_parsing=True,max_num_fields=1)
            if set(q)!={'key'} or len(q['key'])!=1: raise ArchiveError(400)
            key=q['key'][0]
            if not write: return self.reply(200,archive.get(key),'application/octet-stream')
            size=int(self.headers.get('Content-Length','0'))
            if not 0<size<=MAX_REQUEST or self.headers.get('Transfer-Encoding'): raise ArchiveError(413)
            record=json.loads(self.rfile.read(size));return self.reply(200,archive.put(key,record))
        def handle_archive(self,write):
            try: self.process(write)
            except ArchiveError as e: self.reply(e.status,{'error':'archive_request_rejected'})
            except (ValueError,TypeError,KeyError,UnicodeError): self.reply(400,{'error':'invalid_archive_request'})
            except sqlite3.Error: self.reply(503,{'error':'archive_unavailable'})
        def do_GET(self): self.handle_archive(False)
        def do_PUT(self): self.handle_archive(True)
    return Handler


class ArchiveServer(ThreadingHTTPServer):
    daemon_threads=True
    def __init__(self,address,archive,interval):
        if not ipaddress.ip_address(address[0]).is_loopback: raise ValueError('Loopback-only service required')
        self.archive=archive;self.interval=interval;self.next_cleanup=time.monotonic()+interval
        super().__init__(address,make_handler(archive))
    def service_actions(self):
        if time.monotonic()>=self.next_cleanup:
            self.next_cleanup=time.monotonic()+self.interval
            try:self.archive.cleanup()
            except (ArchiveError,sqlite3.Error):pass


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('config',type=pathlib.Path);a=p.parse_args()
    if not a.config.is_file() or a.config.stat().st_mode&0o077: raise ValueError('Private configuration required')
    config=json.loads(a.config.read_text());port=config['bindPort'];interval=config['cleanupSeconds']
    if type(port) is not int or not 1<=port<=65535 or type(interval) is not int or not 1<=interval<=3600: raise ValueError('Invalid listener configuration')
    with ArchiveServer((config['bindHost'],port),StorageArchive(config),interval) as server: server.serve_forever()

if __name__=='__main__': main()
