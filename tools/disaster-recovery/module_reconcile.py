#!/usr/bin/env python3
"""Compare an isolated source table to its staged module copy, without modifying either.
No database connection other than owner-supplied local SQLite files is supported.
Report only table names, row counts and equality, never values or row digests.
"""
import argparse
import hashlib
import json
import pathlib
import sqlite3
import struct
from contextlib import closing


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def open_snapshot(path):
    path = pathlib.Path(path).resolve(strict=True)
    if not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError('Expected a private local SQLite snapshot')
    if any(pathlib.Path(str(path) + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
        raise ValueError('Expected a quiescent offline copy without sidecars')
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('BEGIN')
        return db
    except BaseException:
        db.close()
        raise


def table_names(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")
            if not row[0].startswith(('sqlite_', '_cf_'))}


def signature(db, table):
    # Include generated values as well as stored columns. Refuse virtual tables.
    kind = db.execute('SELECT type FROM pragma_table_list WHERE schema=\'main\' AND name=?', (table,)).fetchone()
    if kind != ('table',):
        raise ValueError('Unsupported table kind')
    columns = list(db.execute('PRAGMA table_xinfo(' + quote(table) + ')'))
    if not columns or any(c[6] == 1 for c in columns):
        raise ValueError('Unsupported table columns')
    return [(c[1], c[2], c[3], c[5], c[6]) for c in columns]


def digest(db, table, columns, *, through_id=None):
    # Type + byte length + exact value avoids text/blob, numeric and delimiter ambiguity.
    names = [quote(c[0]) for c in columns]
    ordering = ','.join('typeof(' + n + '),' + n + ' COLLATE BINARY' for n in names)
    where, params = '', ()
    if through_id is not None:
        if type(through_id) is not int or through_id < 1 or '"id"' not in names:
            raise ValueError('Invalid bounded digest')
        where, params = ' WHERE "id"<=?', (through_id,)
        ordering = '"id"'
    h = hashlib.sha256(b'jupiter-module-rows-v1\x00')
    count = 0
    for row in db.execute('SELECT ' + ','.join(names) + ' FROM ' + quote(table) + where + ' ORDER BY ' + ordering, params):
        count += 1
        for value in row:
            if value is None:
                tag, data = b'n', b''
            elif isinstance(value, int):
                tag, data = b'i', str(value).encode('ascii')
            elif isinstance(value, float):
                tag, data = b'r', struct.pack('>d', value if value != 0 else 0.0)
            elif isinstance(value, str):
                tag, data = b't', value.encode('utf-8')
            elif isinstance(value, bytes):
                tag, data = b'b', value
            else:
                raise ValueError('Unsupported SQLite value')
            h.update(tag + struct.pack('>Q', len(data)) + data)
    return count, h.digest()


def reconcile(source, staged, manifest, role):
    roles = manifest['roles']
    if role not in roles or set(roles) != {f'{i:02}' for i in range(1, 11)}:
        raise ValueError('Invalid module role')
    assigned = [t for spec in roles.values() for t in spec['tables']]
    if len(assigned) != len(set(assigned)):
        raise ValueError('Duplicate assignment')
    expected = set(roles[role]['tables'])
    if pathlib.Path(source).samefile(staged):
        raise ValueError('Source and staged must be distinct files')
    with closing(open_snapshot(source)) as a, closing(open_snapshot(staged)) as b:
        source_tables, staged_tables = table_names(a), table_names(b)
        if source_tables != set(assigned):
            raise ValueError('Source manifest mismatch')
        missing, unexpected = sorted(expected-staged_tables), sorted(staged_tables-expected)
        results = []
        for table in sorted(expected & staged_tables):
            ac, bc = signature(a, table), signature(b, table)
            if ac != bc:
                results.append({'table':table,'equal':False,'reason':'column signature mismatch'})
                continue
            ar, ah = digest(a, table, ac)
            br, bh = digest(b, table, bc)
            results.append({'table':table,'source_rows':ar,'staged_rows':br,'equal':ar == br and ah == bh})
        integrity = all(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)] for db in (a,b))
        return {'role':role,'missing':missing,'unexpected':unexpected,'tables':results,
                'integrity_ok':integrity,'row_parity':integrity and not missing and not unexpected and all(r['equal'] for r in results),
                'production_ready':False}


def strict_reconcile(source, staged, manifest, role):
    """Verify a quiescent module copy; auxiliary keys never grant authorization."""
    import re
    roles = manifest['roles']
    if set(roles) != {f'{i:02}' for i in range(1, 11)} or role not in roles:
        raise ValueError('Invalid module roles')
    pairs = [(t, r) for r, spec in roles.items() for t in spec['tables']]
    owner = dict(pairs)
    if len(owner) != len(pairs) or pathlib.Path(source).samefile(staged):
        raise ValueError('Duplicate table or snapshot')
    expected = {t for t, r in pairs if r == role}
    def sha(p):
        with pathlib.Path(p).open('rb') as f:
            return hashlib.file_digest(f, 'sha256').hexdigest()
    def schema(db, t):
        return list(db.execute("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('table','index') AND sql IS NOT NULL ORDER BY type,name", (t,)))
    def rowid(db, t, cols):
        info = db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?", (t,)).fetchone()
        if not info or info[1] != 'table':
            raise ValueError('Unsupported table kind')
        if info[0]:
            return None
        rid = next((c for c in ('_rowid_', 'rowid', 'oid') if c.casefold() not in {x[0].casefold() for x in cols}), None)
        if rid is None:
            raise ValueError('Rowid aliases shadowed')
        return rid
    def seq(db, t):
        if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
            return []
        return list(db.execute('SELECT seq,typeof(seq) FROM sqlite_sequence WHERE name=? ORDER BY seq', (t,)))
    def fks(db, t):
        return list(db.execute('PRAGMA foreign_key_list('+quote(t)+')'))
    before = [sha(p) for p in (source, staged)]
    with closing(open_snapshot(source)) as a, closing(open_snapshot(staged)) as b:
        if table_names(a) != set(owner):
            raise ValueError('Source manifest mismatch')
        missing = sorted(expected-table_names(b))
        refs = {}
        results = []
        for t in sorted(expected):
            issues = []
            source_schema = schema(a,t)
            original_fk = fks(a,t)
            mapped = {}
            for fk in original_fk:
                parent, key = fk[2], fk[4]
                if parent not in owner:
                    raise ValueError('Unassigned FK parent')
                if owner[parent] == role:
                    continue
                if key not in ('id','tenant_id') or fk[1] != 0 or sum(x[0]==fk[0] for x in original_fk)!=1:
                    raise ValueError('Unsupported cross-role FK')
                ref = 'module_ref_'+owner[parent]+'_'+parent
                if ref in refs and refs[ref] != (parent,key):
                    raise ValueError('Conflicting reference key')
                refs[ref] = (parent,key)
                mapped[parent] = (ref,key)
            if t in missing:
                results.append({'table':t,'equal':False,'issues':['missing']})
                continue
            wanted = []
            for kind,name,sql in source_schema:
                if kind == 'table':
                    for parent,(ref,key) in mapped.items():
                        pat = r'\bREFERENCES\s+(?:"'+re.escape(parent)+r'"|'+re.escape(parent)+r')\s*\(\s*(?:"'+key+r'"|'+key+r')\s*\)'
                        sql,n = re.subn(pat,'REFERENCES '+ref+'('+key+')',sql,flags=re.I)
                        if n != sum(x[2]==parent for x in original_fk):
                            raise ValueError('Unrecognized FK rewrite')
                wanted.append((kind,name,sql))
            if wanted != schema(b,t): issues.append('table_index_ddl')
            if [tuple([x[0],x[1],mapped.get(x[2],(x[2],None))[0],*x[3:]]) for x in original_fk] != fks(b,t):
                issues.append('foreign_key_actions')
            ac,bc = signature(a,t),signature(b,t)
            if ac != bc or rowid(a,t,ac) != rowid(b,t,bc):
                issues.append('column_rowid_shape')
                ar=br=None
            else:
                rid = rowid(a,t,ac)
                fields = ([(rid,'',0,0,0)] if rid else [])+ac
                ar,ah = digest(a,t,fields)
                br,bh = digest(b,t,fields)
                if ar != br or ah != bh: issues.append('typed_rowid_parity')
            sa,sb = seq(a,t),seq(b,t)
            if sa != sb or len(sa)>1 or any(x[1]!='integer' or x[0]<0 for x in sa):
                issues.append('sequence')
            results.append({'table':t,'source_rows':ar,'staged_rows':br,'equal':not issues,'issues':issues})
        allowed = expected | set(refs)
        archive = 'retired_d1_archive_chunks_v1'
        archive_present = archive in table_names(b) and role in ('06','08','10')
        if archive_present: allowed.add(archive)
        unexpected = sorted(table_names(b)-allowed)
        projections=[]
        for ref,(parent,key) in sorted(refs.items()):
            equal=False
            if ref in table_names(b):
                ddl='CREATE TABLE '+ref+(' (id INTEGER PRIMARY KEY)' if key=='id' else ' (tenant_id TEXT NOT NULL PRIMARY KEY)')
                objects=schema(b,ref)
                if objects == [('table',ref,ddl)] and not fks(b,ref) and not b.execute("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name=?",(ref,)).fetchone():
                    query=lambda table: 'SELECT '+quote(key)+' FROM '+quote(table)+' ORDER BY '+quote(key)+' COLLATE BINARY'
                    left,right=a.execute(query(parent)),b.execute(query(ref))
                    from itertools import zip_longest
                    absent=object()
                    equal=all(x==y and x is not absent and x[0] is not None and type(x[0]) is (int if key=='id' else str) for x,y in zip_longest(left,right,fillvalue=absent))
            projections.append({'table':ref,'equal':equal})
        integrity=all(db.execute('PRAGMA integrity_check').fetchall()==[('ok',)] for db in (a,b))
        fk_ok=all(db.execute('PRAGMA foreign_key_check').fetchone() is None for db in (a,b))
    unchanged=before == [sha(p) for p in (source,staged)]
    ok=unchanged and integrity and fk_ok and not missing and not unexpected and all(x['equal'] for x in results+projections)
    return {'role':role,'tables':results,'projections':projections,'missing':missing,'unexpected':unexpected,'integrity_ok':integrity,'foreign_keys_ok':fk_ok,'snapshots_unchanged':unchanged,'archive_present_not_verified':archive_present,'row_parity':ok,'production_ready':False}


def delta_identity_review(a, b, table, max_rows=1000000):
    """Review offline identity/typed-value differences without exposing keys or rows.

    Rowid tables use the retained physical rowid. WITHOUT ROWID tables use
    ordered primary-key columns. No returned evidence authorizes a write.
    """
    import re
    if not isinstance(table, str) or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', table):
        raise ValueError('Invalid table name')
    if type(max_rows) is not int or not 1 <= max_rows <= 2000000:
        raise ValueError('Invalid delta row limit')
    if table not in table_names(a):
        return {'table':table,'status':'source_missing','equal':False}
    if table not in table_names(b):
        return {'table':table,'status':'target_missing','equal':False}
    ac, bc = signature(a,table), signature(b,table)
    if ac != bc:
        return {'table':table,'status':'column_mismatch','equal':False}
    def identity(db):
        kind=db.execute("SELECT wr,type FROM pragma_table_list WHERE schema='main' AND name=?", (table,)).fetchone()
        if not kind or kind[1]!='table':
            raise ValueError('Unsupported delta table')
        if kind[0]:
            keys=[name for name,_,_,pk,_ in sorted(ac,key=lambda c:c[3]) if pk]
            if not keys:
                raise ValueError('Missing WITHOUT ROWID identity')
            return keys
        aliases={c[0].casefold() for c in ac}
        key=next((name for name in ('_rowid_','rowid','oid') if name not in aliases),None)
        if key is None:
            raise ValueError('Rowid aliases shadowed')
        return [key]
    keys=identity(a)
    if keys!=identity(b):
        return {'table':table,'status':'identity_mismatch','equal':False}
    def row_hash(values,domain):
        h=hashlib.sha256(domain)
        for v in values:
            if v is None: tag,data=b'n',b''
            elif isinstance(v,int): tag,data=b'i',str(v).encode('ascii')
            elif isinstance(v,float): tag,data=b'r',struct.pack('>d',v if v!=0 else 0.0)
            elif isinstance(v,str): tag,data=b't',v.encode('utf-8')
            elif isinstance(v,bytes): tag,data=b'b',v
            else: raise ValueError('Unsupported SQLite value')
            h.update(tag+struct.pack('>Q',len(data))+data)
        return h.digest()
    def rows(db):
        result={}
        fields=keys+[c[0] for c in ac]
        for n,row in enumerate(db.execute('SELECT '+','.join(map(quote,fields))+' FROM '+quote(table)),1):
            if n>max_rows:
                raise ValueError('Delta row limit exceeded')
            key_values=row[:len(keys)]
            if any(v is None for v in key_values):
                raise ValueError('NULL delta identity')
            key=row_hash(key_values,b'jupiter-delta-key-v1')
            if key in result:
                raise ValueError('Duplicate delta identity')
            result[key]=row_hash(row[len(keys):],b'jupiter-delta-row-v1')
        return result
    left,right=rows(a),rows(b)
    same=left.keys()&right.keys()
    equal=sum(left[k]==right[k] for k in same)
    changed=len(same)-equal
    def sequence(db):
        if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='sqlite_sequence'").fetchone():
            return []
        result=db.execute('SELECT seq,typeof(seq) FROM sqlite_sequence WHERE name=?',(table,)).fetchall()
        if len(result)>1 or any(t!='integer' or n<0 for n,t in result):
            raise ValueError('Invalid sequence')
        return result
    sequence_equal=sequence(a)==sequence(b)
    return {'table':table,'status':'compared','source_rows':len(left),'staged_rows':len(right),
            'source_only':len(left)-len(same),'staged_only':len(right)-len(same),
            'changed_same_identity':changed,'identical':equal,'sequence_equal':sequence_equal,
            'identity':'rowid' if keys[0] in ('_rowid_','rowid','oid') and len(keys)==1 and keys[0] not in {c[0] for c in ac} else 'primary_key',
            'equal':len(left)==len(right)==equal and sequence_equal}


def delta_review(source, staged, manifest, role, selected=(), max_rows=1000000):
    """Private, quiescent offline snapshots only. Review the current physical role."""
    if pathlib.Path(source).samefile(staged):
        raise ValueError('Source and staged must be distinct files')
    roles=manifest['roles']
    if set(roles)!={f'{i:02}' for i in range(1,11)} or role not in roles:
        raise ValueError('Invalid module roles')
    assigned=[t for item in roles.values() for t in item['tables']]
    if len(assigned)!=len(set(assigned)):
        raise ValueError('Duplicate allocation')
    def sha(p):
        with pathlib.Path(p).open('rb') as f:
            return hashlib.file_digest(f,'sha256').hexdigest()
    before=[sha(p) for p in (source,staged)]
    with closing(open_snapshot(source)) as a, closing(open_snapshot(staged)) as b:
        current=table_names(a)
        expected=sorted(set(selected or roles[role]['tables']))
        results=[delta_identity_review(a,b,t,max_rows) for t in expected]
        unassigned=sorted(current-set(assigned))
        integrity=all(db.execute('PRAGMA integrity_check').fetchall()==[('ok',)] for db in (a,b))
    unchanged=before==[sha(p) for p in (source,staged)]
    return {'role':role,'tables':results,'unassigned_source_tables':unassigned,
            'integrity_ok':integrity,'snapshots_unchanged':unchanged,
            'selected_identity_parity':bool(results) and unchanged and integrity and all(r['equal'] for r in results),
            'production_ready':False,'relocation_authorized':False,
            'note':'Aggregate identity delta only; no data writes. Full DDL/FK/trigger, allocation, recovery and runtime review still required.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('staged')
    parser.add_argument('role')
    parser.add_argument('--manifest',type=pathlib.Path,default=pathlib.Path(__file__).with_name('module_roles.json'))
    parser.add_argument('--strict-staged',action='store_true',help='Verify exact canonical table/index, rowid, sequence and key-only projected references')
    parser.add_argument('--delta-review',action='store_true',help='Read-only typed identity delta review; not an apply plan')
    parser.add_argument('--delta-table',action='append',default=[],help='Explicit table to compare in delta review')
    parser.add_argument('--delta-max-rows',type=int,default=1000000)
    args = parser.parse_args()
    if args.delta_review and args.strict_staged or args.delta_table and not args.delta_review:
        parser.error('Choose delta review or strict verification, not both')
    with args.manifest.open(encoding='utf-8') as f:
        check = strict_reconcile if args.strict_staged else reconcile
        manifest=json.load(f)
        report = delta_review(args.source,args.staged,manifest,args.role,args.delta_table,args.delta_max_rows) if args.delta_review else check(args.source,args.staged,manifest,args.role)
    print(json.dumps(report,indent=2))
    if not report.get('row_parity',report.get('selected_identity_parity',False)):
        raise SystemExit(2)


if __name__ == '__main__':
    main()
