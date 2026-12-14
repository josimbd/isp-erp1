#!/usr/bin/env python3
"""Generate/rehearse insert-only SQL from hash-pinned private SQLite snapshots.

Never connects to D1, changes input files, drops schema, or overwrites a row.
The SQL contains private data: retain it locally, never commit/upload it. Output
is a local rehearsal artifact, not an authorized D1 import or cutover manifest.
"""
import argparse
import hashlib
import json
import math
import pathlib
import re
import shutil
import sqlite3
import tempfile
from contextlib import closing

ROLES = {f'{i:02d}' for i in range(1, 11)}


def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def private_file(path, expected):
    p = pathlib.Path(path).resolve(strict=True)
    if not p.is_file() or p.stat().st_mode & 0o077:
        raise ValueError('Private file required')
    if not re.fullmatch('[0-9a-f]{64}', expected) or sha(p) != expected:
        raise ValueError('Pinned file hash mismatch')
    if any(pathlib.Path(str(p)+suffix).exists() for suffix in ('-wal','-shm','-journal')):
        raise ValueError('Quiescent input required')
    return p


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


def open_ro(p):
    db=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True)
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA trusted_schema=OFF')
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


def generate(source,target,manifest,role,output,max_rows=1000000):
    """All inputs are already hash-pinned; output is a new private directory."""
    if not 1<=max_rows<=2000000 or role not in ROLES: raise ValueError('Invalid role/limit')
    if source.samefile(target): raise ValueError('Distinct source and target required')
    roles=manifest['roles']
    if set(roles)!=ROLES: raise ValueError('Ten explicit module roles required')
    allocated=[t for spec in roles.values() for t in spec['tables']]
    if len(allocated)!=len(set(allocated)): raise ValueError('Duplicate allocation')
    selected=sorted(roles[role]['tables'])
    if not selected: raise ValueError('Empty role')
    initial=(sha(source),sha(target))
    if output.exists() or output.is_symlink() or output.parent.stat().st_mode & 0o077:
        raise ValueError('New directory under private parent required')
    with closing(open_ro(source)) as src, closing(open_ro(target)) as dst:
        if tables(src)!=set(allocated): raise ValueError('Source manifest incomplete')
        for db in (src,dst):
            if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]: raise ValueError('Integrity check failed')
        if src.execute('PRAGMA foreign_key_check').fetchone(): raise ValueError('Source FK violation')
        dst_tables=tables(dst); ddl=[]; inserts=[]; desired={}; report={}; indexes=[]
        for t in selected:
            if dst.execute("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?",(t,)).fetchone():
                raise ValueError('Existing target trigger requires independent rehearsal: '+t)
            desc=columns(src,t); source_schema=schema(src,t); target_schema=schema(dst,t) if t in dst_tables else {}
            if t in dst_tables and (desc!=columns(dst,t) or target_schema.get(t)!=source_schema[t]):
                raise ValueError('Target DDL/column mismatch: '+t)
            for name,value in target_schema.items():
                if source_schema.get(name)!=value: raise ValueError('Target index mismatch: '+t)
            for f in src.execute('PRAGMA foreign_key_list('+qi(t)+')'):
                if f[2] not in selected: raise ValueError('Cross-role FK requires approved projection: '+t)
            if t not in dst_tables: ddl.append(create_if_missing(source_schema[t][1],'TABLE'))
            for name,(kind,sql) in sorted(source_schema.items()):
                if kind=='index' and name not in target_schema: indexes.append(create_if_missing(sql,'INDEX'))
            left=read_rows(src,t,desc,max_rows); right=read_rows(dst,t,desc,max_rows) if t in dst_tables else {}
            common=left.keys()&right.keys()
            if right.keys()-left.keys() or any(left[k][0]!=right[k][0] for k in common):
                raise ValueError('Existing target row differs or is target-only: '+t)
            missing=left.keys()-right.keys(); writable=desc[3]
            for identity in sorted(missing,key=repr):
                vals=left[identity][1]
                where=' AND '.join(qi(k)+' IS '+sql_value(v[1]) for k,v in zip(desc[1],identity))
                inserts.append('INSERT INTO '+qi(t)+'('+','.join(map(qi,writable))+') SELECT '+','.join(map(sql_value,vals))+' WHERE NOT EXISTS(SELECT 1 FROM '+qi(t)+' WHERE '+where+')')
            s=seq(src,t); old=seq(dst,t)
            if old is not None and (s is None or old>s): raise ValueError('Target sequence ahead: '+t)
            desired[t]=(desc,left,s)
            report[t]={'source_rows':len(left),'target_before':len(right),'inserts':len(missing),'target_after':len(left)}
        statements=[*ddl,*indexes,*inserts]
        # Never lower sequences; only restore a source high-water mark.
        for t,(_,_,s) in desired.items():
            if s is not None:
                statements.extend([
                  'INSERT INTO sqlite_sequence(name,seq) SELECT '+sql_value(t)+','+str(s)+' WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='+sql_value(t)+')',
                  'UPDATE sqlite_sequence SET seq='+str(s)+' WHERE name='+sql_value(t)+' AND seq<'+str(s),
                ])
        with tempfile.TemporaryDirectory(dir=output.parent) as temp:
            copy=pathlib.Path(temp)/'rehearsal.sqlite';shutil.copyfile(target,copy);copy.chmod(0o600)
            with closing(sqlite3.connect(copy)) as db:
                db.execute('PRAGMA foreign_keys=ON');db.execute('PRAGMA trusted_schema=OFF')
                for _ in range(2):
                    db.execute('BEGIN');db.execute('PRAGMA defer_foreign_keys=ON')
                    for stmt in statements: db.execute(stmt)
                    for t,(desc,expected,s) in desired.items():
                        if schema(db,t)!=schema(src,t) or read_rows(db,t,desc,max_rows)!=expected or seq(db,t)!=s:
                            raise ValueError('Rehearsal parity failed: '+t)
                    if db.execute('PRAGMA foreign_key_check').fetchone(): raise ValueError('Rehearsal FK violation')
                    db.commit()
                    if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]: raise ValueError('Rehearsal integrity failed')
    if initial!=(sha(source),sha(target)): raise ValueError('Input changed during rehearsal')
    output.mkdir(mode=0o700,exist_ok=False)
    sql='-- OFFLINE REHEARSAL ONLY. Contains private values. Reverify exact input hashes.\nPRAGMA foreign_keys=ON;\nBEGIN;\nPRAGMA defer_foreign_keys=ON;\n'+';\n'.join(statements)+';\nCOMMIT;\n'
    (output/'insert-only.sql').write_text(sql,encoding='utf-8');(output/'insert-only.sql').chmod(0o600)
    result={'role':role,'source_sha256':initial[0],'target_sha256':initial[1],'sql_sha256':sha(output/'insert-only.sql'),'tables':report,'offline_typed_parity':True,'replayed_twice':True,'input_files_unchanged':True,'production_ready':False,'remote_apply_authorized':False,'deletion_authorized':False}
    (output/'receipt.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8');(output/'receipt.json').chmod(0o600)
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('source','target','manifest','output'): p.add_argument(name,type=pathlib.Path)
    p.add_argument('role',choices=sorted(ROLES))
    for name in ('source','target','manifest'): p.add_argument('--'+name+'-sha256',required=True)
    p.add_argument('--max-rows',type=int,default=1000000)
    a=p.parse_args()
    source=private_file(a.source,a.source_sha256); target=private_file(a.target,a.target_sha256); manifest=private_file(a.manifest,a.manifest_sha256)
    print(json.dumps(generate(source,target,json.loads(manifest.read_text()),a.role,a.output,a.max_rows),indent=2))

if __name__=='__main__': main()
