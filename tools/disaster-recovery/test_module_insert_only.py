import json
import pathlib
import sqlite3
import tempfile
import unittest
from module_insert_only import generate, ROLES, sha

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

if __name__=='__main__': unittest.main()
