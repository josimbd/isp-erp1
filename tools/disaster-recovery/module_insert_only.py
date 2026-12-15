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


def generate_new_tables(source,target,manifest,role,output,selected,max_rows=1000000):
    """Rehearse only wholly absent tables; existing target content is immutable.

    Source triggers/views are deliberately deferred, never copied or executed.
    This bounded addition does not qualify the remaining role, its runtime
    routing, or a remote import. The ordinary full-role generator is unchanged.
    """
    if type(max_rows) is not int or not 1<=max_rows<=2000000 or role not in ROLES:
        raise ValueError('Invalid role/limit')
    if (not isinstance(selected,(list,tuple)) or not selected
            or any(not isinstance(t,str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}',t) for t in selected)
            or len({t.casefold() for t in selected})!=len(selected)):
        raise ValueError('Explicit distinct new tables required')
    selected=sorted(selected)
    roles=manifest['roles']
    if set(roles)!=ROLES: raise ValueError('Ten explicit module roles required')
    allocated=[t for spec in roles.values() for t in spec['tables']]
    if len(allocated)!=len(set(allocated)): raise ValueError('Duplicate allocation')
    if not set(selected)<=set(roles[role]['tables']):
        raise ValueError('Selected table is not assigned to the requested role')
    initial=(sha(source),sha(target))
    source=private_file(source,initial[0]);target=private_file(target,initial[1])
    if source.samefile(target): raise ValueError('Distinct source and target required')
    if output.exists() or output.is_symlink() or output.parent.stat().st_mode & 0o077:
        raise ValueError('New directory under private parent required')

    def objects(db):
        return list(db.execute('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name'))

    def sequence_rows(db):
        if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
            return []
        return list(db.execute('SELECT rowid,name,seq FROM sqlite_sequence ORDER BY rowid'))

    with closing(open_ro(source)) as src, closing(open_ro(target)) as dst:
        if tables(src)!=set(allocated): raise ValueError('Source manifest incomplete')
        for db in (src,dst):
            if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:
                raise ValueError('Integrity check failed')
            if db.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Snapshot FK violation')
        original_objects=objects(dst)
        occupied={row[1].casefold() for row in original_objects}
        original_sequences=sequence_rows(dst)
        existing={}
        for kind,name,_,_ in original_objects:
            if kind=='table' and name!='sqlite_sequence':
                desc=columns(dst,name)
                existing[name]=(desc,read_rows(dst,name,desc,max_rows))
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
            left=read_rows(src,t,desc,max_rows)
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
        with tempfile.TemporaryDirectory(dir=output.parent) as temp:
            copy=pathlib.Path(temp)/'rehearsal.sqlite';shutil.copyfile(target,copy);copy.chmod(0o600)
            with closing(sqlite3.connect(copy)) as db:
                db.execute('PRAGMA foreign_keys=ON');db.execute('PRAGMA trusted_schema=OFF')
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
    private_file(source,initial[0]);private_file(target,initial[1])
    output.mkdir(mode=0o700,exist_ok=False)
    sql='-- NEW TABLES ONLY: OFFLINE REHEARSAL. Source triggers/views deferred. Contains private values.\nPRAGMA foreign_keys=ON;\nBEGIN;\nPRAGMA defer_foreign_keys=ON;\n'+';\n'.join(statements)+';\nCOMMIT;\n'
    (output/'insert-only.sql').write_text(sql,encoding='utf-8');(output/'insert-only.sql').chmod(0o600)
    result={'mode':'new_tables_only_offline_rehearsal','role':role,'source_sha256':initial[0],
            'target_sha256':initial[1],'sql_sha256':sha(output/'insert-only.sql'),'tables':report,
            'existing_target_tables_preserved':len(existing),'existing_target_schema_preserved':True,
            'existing_target_triggers_preserved':sum(r[0]=='trigger' for r in original_objects),
            'deferred_source_triggers':deferred,'source_views_not_rehearsed':source_views,
            'offline_typed_parity':True,'parity_scope':'selected_new_tables_only',
            'replayed_twice':True,'input_files_unchanged':True,'production_ready':False,
            'remote_apply_authorized':False,'deletion_authorized':False}
    (output/'receipt.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8');(output/'receipt.json').chmod(0o600)
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('source','target','manifest','output'): p.add_argument(name,type=pathlib.Path)
    p.add_argument('role',choices=sorted(ROLES))
    for name in ('source','target','manifest'): p.add_argument('--'+name+'-sha256',required=True)
    p.add_argument('--max-rows',type=int,default=1000000)
    p.add_argument('--new-table',action='append',help='Rehearse an explicitly assigned wholly absent table only; repeat for a self-contained set. Source triggers/views remain deferred.')
    a=p.parse_args()
    source=private_file(a.source,a.source_sha256); target=private_file(a.target,a.target_sha256); manifest=private_file(a.manifest,a.manifest_sha256)
    mapping=json.loads(manifest.read_text())
    result=generate_new_tables(source,target,mapping,a.role,a.output,a.new_table,a.max_rows) if a.new_table else generate(source,target,mapping,a.role,a.output,a.max_rows)
    print(json.dumps(result,indent=2))

if __name__=='__main__': main()
