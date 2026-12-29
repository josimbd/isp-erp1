#!/usr/bin/env python3
"""Offline same-installation rehearsal for wholly absent module tables.

Private hash-pinned SQLite inputs only. Original files are never opened
writable. A successful receipt is not D1 migration or cutover authorization.
A private SQL plan is optional; never publish its customer contents.
"""
import argparse
import hashlib
import json
import math
import os
import pathlib
import re
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing

def sha(p):
    digest=hashlib.sha256()
    with p.open("rb") as file:
        for data in iter(lambda:file.read(1024*1024),b""): digest.update(data)
    return digest.hexdigest()


def private_file(path,expected,max_bytes):
    p=pathlib.Path(path).absolute()
    if p.resolve(strict=True)!=p or not re.fullmatch("[0-9a-f]{64}",expected):
        raise ValueError("Exact private path and SHA-256 required")
    st=p.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.geteuid() or st.st_mode & 0o077 or not 0<st.st_size<=max_bytes:
        raise ValueError("Private owned snapshot within the size limit required")
    if any(pathlib.Path(str(p)+suffix).exists() for suffix in ("-wal","-shm","-journal")):
        raise ValueError("Quiescent snapshot required")
    if sha(p)!=expected:
        raise ValueError("Pinned file hash mismatch")
    return p


def copy_pinned(source,dest,expected,max_bytes):
    # Input paths remain read-only; work exclusively on private hashed copies.
    fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    with os.fdopen(fd,"rb") as inp:
        st=os.fstat(inp.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.geteuid() or st.st_mode&0o077 or st.st_size>max_bytes:
            raise ValueError("Unsafe snapshot file")
        out_fd=os.open(dest,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_CLOEXEC,0o600)
        with os.fdopen(out_fd,"wb") as out:
            remaining=max_bytes
            while data:=inp.read(min(1024*1024,remaining+1)):
                remaining-=len(data)
                if remaining<0: raise ValueError("Snapshot size limit")
                out.write(data)
    if sha(dest)!=expected:
        raise ValueError("Snapshot changed during copying")


def private_output(path):
    out=pathlib.Path(path).absolute()
    parent=out.parent.resolve(strict=True)
    st=parent.stat()
    if parent!=out.parent or not stat.S_ISDIR(st.st_mode) or st.st_uid!=os.geteuid() or st.st_mode&0o077:
        raise ValueError("Explicit owned private output parent required")
    if out.exists() or out.is_symlink():
        raise ValueError("Output must be a new directory")
    return out


def installation(db):
    rows=db.execute("SELECT singleton,tenant_id FROM reseller_wallet_installation").fetchall()
    if len(rows)!=1 or rows[0][0]!=1 or not isinstance(rows[0][1],str) or not rows[0][1].strip():
        raise ValueError("Verified installation identity required")
    return rows[0][1]


def row_manifest(manifest,role,selected):
    roles=manifest.get("roles")
    if not isinstance(roles,dict) or not roles or role not in roles:
        raise ValueError("Explicit module roles required")
    allocated=[]
    for key,spec in roles.items():
        if not isinstance(key,str) or not isinstance(spec,dict) or not isinstance(spec.get("tables"),list):
            raise ValueError("Invalid table manifest")
        allocated.extend(spec["tables"])
    if any(not isinstance(t,str) or not t or t.casefold().startswith(("sqlite_","_cf_")) for t in allocated) or len({t.casefold() for t in allocated})!=len(allocated):
        raise ValueError("Invalid or duplicate table allocation")
    if not isinstance(selected,(list,tuple)) or not selected or any(not isinstance(t,str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,127}",t) for t in selected) or len({t.casefold() for t in selected})!=len(selected):
        raise ValueError("Explicit distinct new tables required")
    if not set(selected)<=set(roles[role]["tables"]):
        raise ValueError("Selected table is not assigned to the requested role")
    return set(allocated)


def write_private(path,content):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_CLOEXEC,0o600)
    with os.fdopen(fd,"w",encoding="utf-8") as out:
        out.write(content)


def qi(s):
    return '"' + s.replace('"','""') + '"'


def sql_value(v):
    if v is None: return 'NULL'
    if type(v) is int: return str(v)
    if type(v) is float:
        if not math.isfinite(v): raise ValueError('Nonfinite SQLite value')
        return repr(v)
    if type(v) is bytes: return "X'"+v.hex()+"'"
    if type(v) is str: return "CAST(X'"+v.encode('utf-8').hex()+"' AS TEXT)"
    raise ValueError('Unsupported SQLite value')


def restrict_schema_programs(db):
    # Never attach another file, load extension code, add executable schema
    # or execute destructive DDL, even if an input snapshot contains odd SQL.
    banned={getattr(sqlite3,name) for name in (
        "SQLITE_ATTACH","SQLITE_DETACH","SQLITE_ALTER_TABLE","SQLITE_CREATE_VTABLE",
        "SQLITE_DROP_VTABLE","SQLITE_CREATE_TRIGGER","SQLITE_CREATE_TEMP_TRIGGER",
        "SQLITE_CREATE_VIEW","SQLITE_CREATE_TEMP_VIEW","SQLITE_DROP_TABLE",
        "SQLITE_DROP_TEMP_TABLE","SQLITE_DROP_TRIGGER","SQLITE_DROP_VIEW","SQLITE_DROP_INDEX"
    ) if hasattr(sqlite3,name)}
    def authorize(action,arg,other,database,trigger):
        if action in banned or action==sqlite3.SQLITE_PRAGMA and str(arg).lower() in (
            "writable_schema","temp_store_directory","data_store_directory"
        ) or action==sqlite3.SQLITE_FUNCTION and str(other).lower() in ("load_extension","readfile","writefile"):
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK
    db.set_authorizer(authorize)


def open_ro(p):
    db=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True)
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
    restrict_schema_programs(db)
    db.execute('BEGIN')
    return db


def tables(db):
    return {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table'") if not r[0].startswith(('sqlite_','_cf_'))}


def schema(db, table):
    return {name:(kind,sql) for kind,name,sql in db.execute("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('table','index') AND sql IS NOT NULL",(table,))}


def columns(db,t):
    info=db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?",(t,)).fetchone()
    cs=list(db.execute('PRAGMA table_xinfo('+qi(t)+')'))
    if not info or info[1]!='table' or not cs or any(c[6] not in (0,2,3) for c in cs):
        raise ValueError('Unsupported table: '+t)
    names=[c[1] for c in cs]
    if info[0]:
        ids=[c[1] for c in sorted(cs,key=lambda x:x[5]) if c[5]]
        if not ids: raise ValueError('Missing primary key: '+t)
        return cs,ids,names,[c[1] for c in cs if c[6]==0]
    alias=next((k for k in ('_rowid_','rowid','oid') if k.casefold() not in {n.casefold() for n in names}),None)
    if alias is None: raise ValueError('Shadowed rowid: '+t)
    return cs,[alias],[alias,*names],[alias,*[c[1] for c in cs if c[6]==0]]


def typed(v):
    return (type(v).__name__, v)


def read_rows(db,t,desc,max_rows):
    _,ids,all_cols,writable=desc
    result={}
    for n,row in enumerate(db.execute('SELECT '+','.join(map(qi,all_cols))+' FROM '+qi(t)),1):
        if n>max_rows: raise ValueError('Row review limit: '+t)
        values=dict(zip(all_cols,row))
        identity=tuple(typed(values[k]) for k in ids)
        if any(v[1] is None for v in identity) or identity in result:
            raise ValueError('Invalid row identity: '+t)
        result[identity]=(tuple(map(typed,row)),tuple(values[k] for k in writable))
    return result


def create_if_missing(sql,kind):
    pat=r'^CREATE\s+(?:(UNIQUE)\s+)?'+kind+r'\s+(?:IF\s+NOT\s+EXISTS\s+)?'
    match=re.match(pat,sql,re.I)
    if not match: raise ValueError('Unrecognized DDL')
    return 'CREATE '+('UNIQUE ' if match.group(1) else '')+kind+' IF NOT EXISTS '+sql[match.end():]


def seq(db,t):
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone(): return None
    rows=db.execute('SELECT seq FROM sqlite_sequence WHERE name=?',(t,)).fetchall()
    if len(rows)>1 or (rows and (type(rows[0][0]) is not int or rows[0][0]<0)):
        raise ValueError('Invalid sequence: '+t)
    return rows[0][0] if rows else None


def rehearse(source,target,allocated,role,selected,max_rows):
    selected=sorted(selected)
    def objects(db):
        return list(db.execute('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name'))

    def sequence_rows(db):
        if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
            return []
        return list(db.execute('SELECT rowid,name,seq FROM sqlite_sequence ORDER BY rowid'))

    with closing(open_ro(source)) as src, closing(open_ro(target)) as dst:
        if tables(src)!=allocated: raise ValueError('Source manifest incomplete')
        if installation(src)!=installation(dst): raise ValueError('Installation identity mismatch')
        for db in (src,dst):
            if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:
                raise ValueError('Integrity check failed')
            if db.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Snapshot FK violation')
        original_objects=objects(dst)
        occupied={row[1].casefold() for row in original_objects}
        original_sequences=sequence_rows(dst)
        existing={};remaining=max_rows
        for kind,name,_,_ in original_objects:
            if kind=='table' and name!='sqlite_sequence':
                desc=columns(dst,name)
                retained=read_rows(dst,name,desc,remaining);remaining-=len(retained)
                existing[name]=(desc,retained)
        ddl=[];indexes=[];inserts=[];desired={};report={};new_objects=[];deferred=[]
        for t in selected:
            if dst.execute("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=? COLLATE NOCASE",(t,)).fetchone():
                raise ValueError('Existing target trigger requires independent rehearsal: '+t)
            if t.casefold() in occupied:
                raise ValueError('New-table target object already exists: '+t)
            if any(str(name).casefold()==t.casefold() for _,name,_ in original_sequences):
                raise ValueError('New-table target sequence already exists: '+t)
            desc=columns(src,t);source_schema=schema(src,t)
            for f in src.execute('PRAGMA foreign_key_list('+qi(t)+')'):
                if f[2].casefold() not in {name.casefold() for name in selected}:
                    raise ValueError('New tables require self-contained foreign keys: '+t)
            owned=list(src.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('table','index') ORDER BY type,name",(t,)))
            if any(name.casefold() in occupied for _,name,_,_ in owned):
                raise ValueError('New-table schema name collision: '+t)
            new_objects.extend(owned)
            ddl.append(create_if_missing(source_schema[t][1],'TABLE'))
            for _,(kind,sql) in sorted(source_schema.items()):
                if kind=='index': indexes.append(create_if_missing(sql,'INDEX'))
            for name,sql in src.execute("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name=? ORDER BY name",(t,)):
                deferred.append({'name':name,'table':t,'sql_sha256':hashlib.sha256(sql.encode('utf-8')).hexdigest()})
            left=read_rows(src,t,desc,remaining);remaining-=len(left)
            for identity in sorted(left,key=repr):
                vals=left[identity][1]
                where=' AND '.join(qi(k)+' IS '+sql_value(v[1]) for k,v in zip(desc[1],identity))
                inserts.append('INSERT INTO '+qi(t)+'('+','.join(map(qi,desc[3]))+') SELECT '+','.join(map(sql_value,vals))+' WHERE NOT EXISTS(SELECT 1 FROM '+qi(t)+' WHERE '+where+')')
            desired[t]=(desc,left,seq(src,t))
            report[t]={'source_rows':len(left),'target_before':0,'inserts':len(left),'target_after':len(left)}
        statements=[*ddl,*indexes,*inserts]
        for t,(_,_,s) in desired.items():
            if s is not None:
                statements.extend([
                    'INSERT INTO sqlite_sequence(name,seq) SELECT '+sql_value(t)+','+str(s)+' WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='+sql_value(t)+')',
                    'UPDATE sqlite_sequence SET seq='+str(s)+' WHERE name='+sql_value(t)+' AND seq<'+str(s),
                ])
        expected_objects=original_objects+new_objects
        if 'sqlite_sequence' not in occupied and src.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone() and any(re.search(r'\bAUTOINCREMENT\b',schema(src,t)[t][1],re.I) for t in selected):
            expected_objects.extend(src.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name='sqlite_sequence'"))
        expected_objects.sort(key=lambda row:(row[0],row[1]))
        source_views=[r[0] for r in src.execute("SELECT name FROM sqlite_schema WHERE type='view' ORDER BY name")]
        with tempfile.TemporaryDirectory(dir=target.parent) as temp:
            copy=pathlib.Path(temp)/'rehearsal.sqlite';shutil.copyfile(target,copy);copy.chmod(0o600)
            with closing(sqlite3.connect(copy)) as db:
                db.execute('PRAGMA foreign_keys=ON');db.execute('PRAGMA trusted_schema=OFF')
                restrict_schema_programs(db)
                for _ in range(2):
                    db.execute('BEGIN');db.execute('PRAGMA defer_foreign_keys=ON')
                    for stmt in statements: db.execute(stmt)
                    if objects(db)!=expected_objects:
                        raise ValueError('New-table rehearsal schema mismatch')
                    for t,(desc,expected,s) in desired.items():
                        if schema(db,t)!=schema(src,t) or read_rows(db,t,desc,max_rows)!=expected or seq(db,t)!=s:
                            raise ValueError('New-table rehearsal parity failed: '+t)
                    for t,(desc,expected) in existing.items():
                        if columns(db,t)!=desc or read_rows(db,t,desc,max_rows)!=expected:
                            raise ValueError('Existing target content changed: '+t)
                    retained=[row for row in sequence_rows(db) if row[1] not in selected]
                    if retained!=original_sequences:
                        raise ValueError('Existing target sequence changed')
                    if db.execute('PRAGMA foreign_key_check').fetchone():
                        raise ValueError('Rehearsal FK violation')
                    db.commit()
                    if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:
                        raise ValueError('Rehearsal integrity failed')
    sql='-- PRIVATE OFFLINE REHEARSAL ONLY. Source triggers and views remain deferred.\nPRAGMA foreign_keys=ON;\nBEGIN;\nPRAGMA defer_foreign_keys=ON;\n'+';\n'.join(statements)+';\nCOMMIT;\n'
    return sql,{"mode":"absent_tables_only_offline_rehearsal","role":role,"tables":report,
      "existing_target_tables_preserved":len(existing),"existing_target_schema_preserved":True,
      "existing_target_triggers_preserved":sum(r[0]=="trigger" for r in original_objects),
      "deferred_source_triggers":deferred,"source_views_not_rehearsed":source_views,
      "offline_typed_parity":True,"parity_scope":"selected_absent_tables_only",
      "replayed_twice":True,"production_ready":False,"remote_apply_authorized":False,"deletion_authorized":False}


def generate_new_tables(source,target,manifest,role,output,selected,source_hash,target_hash,manifest_hash,max_rows=100000,max_bytes=1024**3,emit_private_sql=False):
    if type(max_rows) is not int or not 1<=max_rows<=2000000 or type(max_bytes) is not int or not 4096<=max_bytes<=4*1024**3:
        raise ValueError("Invalid rehearsal limits")
    source=private_file(source,source_hash,max_bytes)
    target=private_file(target,target_hash,max_bytes)
    manifest=private_file(manifest,manifest_hash,min(max_bytes,1024**2))
    if source.samefile(target) or source.samefile(manifest) or target.samefile(manifest):
        raise ValueError("Distinct source, target and manifest required")
    out=private_output(output)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        copy_source,copy_target,copy_manifest=[pathlib.Path(temp)/n for n in ("source.sqlite","target.sqlite","manifest.json")]
        copy_pinned(source,copy_source,source_hash,max_bytes)
        copy_pinned(target,copy_target,target_hash,max_bytes)
        copy_pinned(manifest,copy_manifest,manifest_hash,min(max_bytes,1024**2))
        allocated=row_manifest(json.loads(copy_manifest.read_text()),role,selected)
        sql,result=rehearse(copy_source,copy_target,allocated,role,selected,max_rows)
        if sha(copy_source)!=source_hash or sha(copy_target)!=target_hash:
            raise ValueError("Read-only rehearsal copies changed")
    private_file(source,source_hash,max_bytes);private_file(target,target_hash,max_bytes)
    private_file(manifest,manifest_hash,min(max_bytes,1024**2));private_output(out)
    out.mkdir(mode=0o700,exist_ok=False)
    result.update(source_sha256=source_hash,target_sha256=target_hash,manifest_sha256=manifest_hash,
                  sql_sha256=hashlib.sha256(sql.encode("utf-8")).hexdigest(),
                  same_installation=True,input_files_unchanged=True,private_sql_emitted=bool(emit_private_sql))
    if emit_private_sql: write_private(out/"insert-only.sql",sql)
    write_private(out/"receipt.json",json.dumps(result,indent=2)+"\n")
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("source","target","manifest","output"):p.add_argument(name,type=pathlib.Path)
    p.add_argument("role")
    for name in ("source","target","manifest"):p.add_argument("--"+name+"-sha256",required=True)
    p.add_argument("--max-rows",type=int,default=100000)
    p.add_argument("--max-bytes",type=int,default=1024**3)
    p.add_argument("--new-table",action="append",required=True,help="Repeat for the explicitly assigned, self-contained absent tables.")
    p.add_argument("--emit-private-sql",action="store_true",help="Optional data-bearing local SQL; never upload or apply it to D1 automatically.")
    a=p.parse_args()
    result=generate_new_tables(a.source,a.target,a.manifest,a.role,a.output,a.new_table,a.source_sha256,a.target_sha256,a.manifest_sha256,a.max_rows,a.max_bytes,a.emit_private_sql)
    print(json.dumps(result,indent=2))


if __name__=="__main__":main()
