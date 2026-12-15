import json
import pathlib
import shutil
import sqlite3
import tempfile
import unittest
from unittest import mock
from module_insert_only import generate, generate_new_tables, ROLES, sha

class InsertOnlyTest(unittest.TestCase):
    def test_typed_idempotent_sql_and_conflict_refusal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp); src=root/'source.sqlite'; dst=root/'target.sqlite'
            ddl='CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT); CREATE TABLE child(k TEXT PRIMARY KEY, parent INTEGER REFERENCES parent(id), payload BLOB) WITHOUT ROWID; CREATE INDEX child_parent ON child(parent);'
            with sqlite3.connect(src) as db:
                db.executescript(ddl)
                db.execute('INSERT INTO parent VALUES(1,?)',('existing',));db.execute('INSERT INTO parent VALUES(7,?)',('nul\0 unicode বাংলা',));db.execute('INSERT INTO child VALUES(?,?,?)',('a',7,b'\x00\xff'));db.execute("UPDATE sqlite_sequence SET seq=99 WHERE name='parent'")
            with sqlite3.connect(dst) as db:
                db.execute('CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT)');db.execute('INSERT INTO parent VALUES(1,?)',('existing',))
            for p in (src,dst): p.chmod(0o600)
            before=(sha(src),sha(dst)); roles={r:{'tables':[]} for r in ROLES};roles['01']['tables']=['parent','child'];manifest={'roles':roles}
            out=root/'out';r=generate(src,dst,manifest,'01',out)
            self.assertTrue(r['offline_typed_parity']);self.assertEqual(r['tables']['parent']['inserts'],1);self.assertEqual(r['tables']['child']['target_after'],1)
            self.assertEqual(before,(sha(src),sha(dst)));self.assertIn('CREATE TABLE IF NOT EXISTS', (out/'insert-only.sql').read_text());self.assertFalse(r['production_ready'])
            with sqlite3.connect(dst) as db: db.execute("UPDATE parent SET value='modified' WHERE id=1")
            with self.assertRaisesRegex(ValueError,'row differs'): generate(src,dst,manifest,'01',root/'blocked')
            self.assertFalse((root/'blocked').exists())
            with sqlite3.connect(dst) as db: db.execute("UPDATE parent SET value='existing' WHERE id=1");db.execute('CREATE TRIGGER unsafe AFTER INSERT ON parent BEGIN SELECT 1; END')
            with self.assertRaisesRegex(ValueError,'trigger'): generate(src,dst,manifest,'01',root/'blocked2')
            self.assertFalse((root/'blocked2').exists())


class NewTablesTest(unittest.TestCase):
    def fixture(self,root):
        src=root/'source.sqlite';dst=root/'target.sqlite'
        with sqlite3.connect(src) as db:
            db.executescript('''
                CREATE TABLE outside(id INTEGER PRIMARY KEY, value TEXT);
                CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
                CREATE TABLE child(k TEXT PRIMARY KEY, parent INTEGER REFERENCES parent(id), payload BLOB, amount REAL, optional TEXT) WITHOUT ROWID;
                CREATE INDEX child_parent ON child(parent);
                CREATE TRIGGER source_effect AFTER INSERT ON child BEGIN
                    UPDATE parent SET value=value||'!' WHERE id=NEW.parent;
                END;
                CREATE VIEW source_view AS SELECT id,value FROM parent;
            ''')
            db.execute('INSERT INTO parent VALUES(7,?)',('nul\0 unicode বাংলা',))
            db.execute('INSERT INTO child VALUES(?,?,?,?,?)',('a',7,b'\x00\xff',1.25,None))
            db.execute("UPDATE sqlite_sequence SET seq=99 WHERE name='parent'")
        with sqlite3.connect(dst) as db:
            db.executescript('''
                CREATE TABLE existing(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
                CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT);
                CREATE TABLE _cf_KV(k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID;
                CREATE TRIGGER existing_effect AFTER INSERT ON existing BEGIN
                    INSERT INTO audit(event) VALUES('original trigger ran');
                END;
                INSERT INTO existing VALUES(5,'preserve me');
                INSERT INTO _cf_KV VALUES('private',X'00FF');
            ''')
        for path in (src,dst): path.chmod(0o600)
        roles={r:{'tables':[]} for r in ROLES}
        roles['01']['tables']=['parent','child'];roles['10']['tables']=['outside']
        return src,dst,{'roles':roles}

    def test_new_rows_preserve_existing_data_and_defer_source_triggers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);src,dst,manifest=self.fixture(root)
            before=(sha(src),sha(dst));out=root/'out'
            result=generate_new_tables(src,dst,manifest,'01',out,['parent','child'])
            self.assertEqual(before,(sha(src),sha(dst)))
            self.assertEqual(result['existing_target_tables_preserved'],3)
            self.assertEqual(result['existing_target_triggers_preserved'],1)
            self.assertEqual([t['name'] for t in result['deferred_source_triggers']],['source_effect'])
            self.assertEqual(result['source_views_not_rehearsed'],['source_view'])
            self.assertEqual(result['parity_scope'],'selected_new_tables_only')
            self.assertTrue(result['offline_typed_parity']);self.assertTrue(result['replayed_twice'])
            for key in ('production_ready','remote_apply_authorized','deletion_authorized'):
                self.assertFalse(result[key])
            sql=(out/'insert-only.sql').read_text()
            self.assertNotIn('CREATE TRIGGER',sql);self.assertNotIn('CREATE VIEW',sql)
            applied=root/'applied.sqlite';shutil.copyfile(dst,applied)
            with sqlite3.connect(applied) as db:
                db.executescript(sql);db.executescript(sql)
                self.assertEqual(db.execute('SELECT * FROM parent').fetchall(),[(7,'nul\0 unicode বাংলা!')])
                self.assertEqual(db.execute('SELECT * FROM child').fetchall(),[('a',7,b'\x00\xff',1.25,None)])
                self.assertEqual(db.execute("SELECT seq FROM sqlite_sequence WHERE name='parent'").fetchall(),[(99,)])
                self.assertEqual(db.execute('SELECT * FROM existing').fetchall(),[(5,'preserve me')])
                self.assertEqual(db.execute('SELECT * FROM audit').fetchall(),[(1,'original trigger ran')])
                self.assertEqual(db.execute('SELECT * FROM _cf_KV').fetchall(),[('private',b'\x00\xff')])
                self.assertEqual(db.execute("SELECT name FROM sqlite_schema WHERE type='trigger'").fetchall(),[('existing_effect',)])
            self.assertEqual((out/'insert-only.sql').stat().st_mode&0o077,0)
            self.assertEqual((out/'receipt.json').stat().st_mode&0o077,0)

    def test_existing_table_trigger_and_index_collisions_refuse_output(self):
        cases=[
            ('CREATE TABLE parent(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT)','already exists'),
            ('CREATE TABLE PARENT(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO PARENT VALUES(7,\'different\')','already exists'),
            ('CREATE INDEX child_parent ON existing(value)','name collision'),
            ('CREATE TABLE parent(id INTEGER PRIMARY KEY, value TEXT); CREATE TRIGGER unsafe AFTER INSERT ON parent BEGIN INSERT INTO audit(event) VALUES(\'unsafe\'); END','trigger'),
        ]
        for ddl,message in cases:
            with self.subTest(ddl=ddl), tempfile.TemporaryDirectory() as tmp:
                root=pathlib.Path(tmp);src,dst,manifest=self.fixture(root)
                with sqlite3.connect(dst) as db: db.executescript(ddl)
                before=(sha(src),sha(dst));out=root/'refused'
                with self.assertRaisesRegex(ValueError,message):
                    generate_new_tables(src,dst,manifest,'01',out,['parent','child'])
                self.assertEqual(before,(sha(src),sha(dst)));self.assertFalse(out.exists())

    def test_outside_fk_unassigned_table_and_incomplete_manifest_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);src,dst,manifest=self.fixture(root)
            with self.assertRaisesRegex(ValueError,'self-contained'):
                generate_new_tables(src,dst,manifest,'01',root/'fk',['child'])
            with self.assertRaisesRegex(ValueError,'not assigned'):
                generate_new_tables(src,dst,manifest,'02',root/'role',['parent'])
            manifest['roles']['10']['tables']=[]
            with self.assertRaisesRegex(ValueError,'manifest incomplete'):
                generate_new_tables(src,dst,manifest,'01',root/'mapping',['parent','child'])
            self.assertFalse(any((root/name).exists() for name in ('fk','role','mapping')))

    def test_input_sidecar_and_replacement_during_rehearsal_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);src,dst,manifest=self.fixture(root)
            sidecar=pathlib.Path(str(src)+'-wal');sidecar.write_bytes(b'')
            with self.assertRaisesRegex(ValueError,'Quiescent'):
                generate_new_tables(src,dst,manifest,'01',root/'sidecar',['parent','child'])
            sidecar.unlink()
            replacement=root/'replacement.sqlite';shutil.copyfile(dst,replacement);replacement.chmod(0o600)
            with sqlite3.connect(replacement) as db:
                db.execute("UPDATE existing SET value='concurrent replacement' WHERE id=5")
            original_copy=shutil.copyfile
            def replace_after_copy(source,destination):
                result=original_copy(source,destination)
                replacement.replace(dst)
                return result
            with mock.patch('module_insert_only.shutil.copyfile',side_effect=replace_after_copy):
                with self.assertRaisesRegex(ValueError,'hash mismatch'):
                    generate_new_tables(src,dst,manifest,'01',root/'changed',['parent','child'])
            self.assertFalse((root/'sidecar').exists());self.assertFalse((root/'changed').exists())

if __name__=='__main__': unittest.main()
