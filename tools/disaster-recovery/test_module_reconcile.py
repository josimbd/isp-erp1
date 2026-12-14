import hashlib
import pathlib
import sqlite3
import tempfile
import unittest
from module_reconcile import reconcile, strict_reconcile, delta_review


class ReconciliationTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.a, self.b = [pathlib.Path(self.root.name)/p for p in ('source.db','staged.db')]
        self.roles = {'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        self.roles['roles']['05']['tables'] = ['samples']
        self.roles['roles']['01']['tables'] = ['customers']
        for p in (self.a,self.b):
            db = sqlite3.connect(p)
            db.execute('CREATE TABLE samples(value, payload BLOB)')
            rows = [(1,b'a'),('1',b'a'),(None,b''),(1.0,b'a'),(1,b'a'),('a\x00b',b'\x00')]
            db.executemany('INSERT INTO samples VALUES(?,?)', rows if p==self.a else reversed(rows))
            if p==self.a:
                db.execute('CREATE TABLE customers(id INTEGER PRIMARY KEY)')
            db.commit(); db.close(); p.chmod(0o600)

    def report(self):
        return reconcile(self.a,self.b,self.roles,'05')

    def change(self,sql):
        db=sqlite3.connect(self.b); db.execute(sql); db.commit(); db.close()

    def test_equal_and_read_only(self):
        before=[hashlib.sha256(p.read_bytes()).digest() for p in (self.a,self.b)]
        self.assertTrue(self.report()['row_parity'])
        self.assertFalse(self.report()['production_ready'])
        self.assertEqual(before,[hashlib.sha256(p.read_bytes()).digest() for p in (self.a,self.b)])

    def test_same_count_changed_value(self):
        self.change("UPDATE samples SET payload=X'62' WHERE rowid=1")
        self.assertFalse(self.report()['row_parity'])

    def test_duplicate_missing(self):
        self.change('DELETE FROM samples WHERE rowid=1')
        self.assertFalse(self.report()['row_parity'])

    def test_extra_table(self):
        self.change('CREATE TABLE extra(id)')
        self.assertEqual(self.report()['unexpected'],['extra'])
        self.assertFalse(self.report()['row_parity'])

    def test_missing_table(self):
        self.change('DROP TABLE samples')
        self.assertEqual(self.report()['missing'],['samples'])
        self.assertFalse(self.report()['row_parity'])

    def test_public_copy_rejected(self):
        self.b.chmod(0o644)
        with self.assertRaises(ValueError): self.report()

    def test_same_file_rejected(self):
        with self.assertRaises(ValueError): reconcile(self.a,self.a,self.roles,'05')


class StrictStagedReconciliationTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.a=pathlib.Path(self.tmp.name)/'a'
        self.b=pathlib.Path(self.tmp.name)/'b'
        self.m={'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
        self.m['roles']['01']['tables']=['customers','tenant']
        self.m['roles']['05']['tables']=['samples','audit']
        with sqlite3.connect(self.a) as db:
            db.executescript("CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(7),(8); CREATE TABLE tenant(tenant_id TEXT PRIMARY KEY); INSERT INTO tenant VALUES('t'); CREATE TABLE samples(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id REFERENCES customers(id), tenant_id REFERENCES tenant(tenant_id), value BLOB); CREATE INDEX samples_ix ON samples(customer_id); INSERT INTO samples VALUES(5,7,'t',X'FF'); UPDATE sqlite_sequence SET seq=9 WHERE name='samples'; CREATE TABLE audit(value); INSERT INTO audit(rowid,value) VALUES(9,'x'),(17,'x');")
        with sqlite3.connect(self.b) as db:
            db.executescript("CREATE TABLE module_ref_01_customers (id INTEGER PRIMARY KEY); INSERT INTO module_ref_01_customers VALUES(7),(8); CREATE TABLE module_ref_01_tenant (tenant_id TEXT NOT NULL PRIMARY KEY); INSERT INTO module_ref_01_tenant VALUES('t'); CREATE TABLE samples(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id REFERENCES module_ref_01_customers(id), tenant_id REFERENCES module_ref_01_tenant(tenant_id), value BLOB); CREATE INDEX samples_ix ON samples(customer_id); INSERT INTO samples VALUES(5,7,'t',X'FF'); UPDATE sqlite_sequence SET seq=9 WHERE name='samples'; CREATE TABLE audit(value); INSERT INTO audit(rowid,value) VALUES(9,'x'),(17,'x');")
        self.a.chmod(0o600)
        self.b.chmod(0o600)

    def verify(self):
        return strict_reconcile(self.a,self.b,self.m,'05')

    def change(self,sql):
        with sqlite3.connect(self.b) as db:
            db.executescript(sql)

    def test_good(self):
        self.assertTrue(self.verify()['row_parity'])
        self.assertFalse(self.verify()['production_ready'])

    def test_rowid(self):
        self.change('UPDATE audit SET rowid=19 WHERE rowid=17')
        self.assertFalse(self.verify()['row_parity'])

    def test_seq(self):
        self.change("UPDATE sqlite_sequence SET seq=10 WHERE name='samples'")
        self.assertFalse(self.verify()['row_parity'])

    def test_value(self):
        self.change("UPDATE samples SET value=X'AA'")
        self.assertFalse(self.verify()['row_parity'])

    def test_ref(self):
        self.change('DELETE FROM module_ref_01_customers WHERE id=8')
        self.assertFalse(self.verify()['row_parity'])

    def test_text_ref(self):
        self.change("INSERT INTO module_ref_01_tenant VALUES('u')")
        self.assertFalse(self.verify()['row_parity'])

    def test_index(self):
        self.change('DROP INDEX samples_ix')
        self.assertFalse(self.verify()['row_parity'])

    def test_extra(self):
        self.change('CREATE TABLE extra(id)')
        self.assertFalse(self.verify()['row_parity'])

    def test_private(self):
        self.b.chmod(0o644)
        with self.assertRaises(ValueError):
            self.verify()

    def test_unchanged(self):
        before=[p.read_bytes() for p in (self.a,self.b)]
        self.verify()
        self.assertEqual(before,[p.read_bytes() for p in (self.a,self.b)])


class DeltaReviewTest(unittest.TestCase):
    def test_typed_identity_and_unassigned_inventory(self):
        with tempfile.TemporaryDirectory() as tmp:
            a,b=[pathlib.Path(tmp)/name for name in ('source.db','target.db')]
            for p in (a,b):
                with sqlite3.connect(p) as db:
                    db.execute('CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT,value)')
                    db.execute('CREATE TABLE keyed(t TEXT,k INTEGER,value BLOB,PRIMARY KEY(t,k)) WITHOUT ROWID')
                    db.executemany('INSERT INTO items VALUES(?,?)',[(1,'same'),(2,1),(3,b'a')] if p==a else [(1,'same'),(2,'1'),(4,b'a')])
                    db.execute('INSERT INTO keyed VALUES(?,?,?)',('x',1,b'source' if p==a else b'target'))
                    if p==a: db.execute('CREATE TABLE studio_item(id INTEGER PRIMARY KEY)')
                p.chmod(0o600)
            roles={'roles':{f'{i:02}':{'tables':[]} for i in range(1,11)}}
            roles['roles']['01']['tables']=['items','keyed']
            before=[p.read_bytes() for p in (a,b)]
            report=delta_review(a,b,roles,'01')
            by={x['table']:x for x in report['tables']}
            self.assertEqual((by['items']['identical'],by['items']['changed_same_identity'],by['items']['source_only'],by['items']['staged_only']),(1,1,1,1))
            self.assertFalse(by['items']['sequence_equal'])
            self.assertEqual(by['keyed']['changed_same_identity'],1)
            self.assertEqual(report['unassigned_source_tables'],['studio_item'])
            self.assertFalse(report['production_ready'])
            self.assertTrue(report['snapshots_unchanged'])
            self.assertEqual(before,[p.read_bytes() for p in (a,b)])
            self.assertEqual(delta_review(a,b,roles,'01',['studio_item'])['tables'][0]['status'],'target_missing')
            with self.assertRaises(ValueError): delta_review(a,b,roles,'01',['items'],1)


if __name__ == '__main__':
    unittest.main()
