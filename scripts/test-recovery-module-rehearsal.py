#!/usr/bin/env python3
"""Only synthetic SQLite snapshots on a temporary private directory."""
import importlib.util
import json
import pathlib
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing

ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("rehearsal",ROOT/"tools/disaster-recovery/module_insert_only.py")
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RecoveryRehearsal(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=pathlib.Path(self.temp.name)
        self.source=self.root/"source.sqlite"
        self.target=self.root/"target.sqlite"
        self.manifest=self.root/"manifest.json"
        self.schema_identity="CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'fixture-installation');"
        with closing(sqlite3.connect(self.source)) as db:
            db.executescript(self.schema_identity+"""
              PRAGMA foreign_keys=ON;
              CREATE TABLE keep(id INTEGER PRIMARY KEY, note TEXT);
              INSERT INTO keep VALUES(1,'source legacy value (must not overwrite target)');
              CREATE TABLE module_item(id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, bits BLOB, amount REAL,
                calculated INTEGER GENERATED ALWAYS AS (length(label)) STORED);
              CREATE INDEX module_item_label ON module_item(label);
              INSERT INTO module_item(id,label,bits,amount) VALUES(3,'fixture',X'0001FF',123.25);
              DELETE FROM sqlite_sequence WHERE name='module_item';
              INSERT INTO sqlite_sequence VALUES('module_item',50);
              CREATE TABLE module_link(item_id INTEGER, unit TEXT, PRIMARY KEY(item_id,unit),
                FOREIGN KEY(item_id) REFERENCES module_item(id)) WITHOUT ROWID;
              INSERT INTO module_link VALUES(3,'fixture-u');
              CREATE TRIGGER module_side_effect AFTER INSERT ON module_item BEGIN UPDATE keep SET note='not permitted'; END;
              CREATE VIEW module_summary AS SELECT id,label FROM module_item;
            """)
            # NUL and typed bytes must remain exact, not SQL-string interpolation.
            db.execute("INSERT INTO module_item(id,label,bits,amount) VALUES(?,?,?,?)",(4,"fixture\x00value",b"\x00\xff",0.125))
            db.commit()
        with closing(sqlite3.connect(self.target)) as db:
            db.executescript(self.schema_identity+"""
              CREATE TABLE keep(id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT);
              CREATE TABLE audit_row(id INTEGER PRIMARY KEY, message TEXT);
              INSERT INTO keep(id,note) VALUES(2,'target fixture remains immutable');
              UPDATE sqlite_sequence SET seq=90 WHERE name='keep';
              CREATE TRIGGER keep_guard AFTER UPDATE ON keep BEGIN INSERT INTO audit_row(message) VALUES('unexpected'); END;
            """)
        self.mapping={"roles":{"authority":{"tables":["reseller_wallet_installation","keep"]},"inventory":{"tables":["module_item","module_link"]}}}
        self.manifest.write_text(json.dumps(self.mapping))
        for p in (self.source,self.target,self.manifest):p.chmod(0o600)
        self.hashes=tuple(module.sha(p) for p in (self.source,self.target,self.manifest))

    def tearDown(self):
        self.temp.cleanup()

    def run_rehearsal(self,name="receipt",selected=("module_item","module_link"),**kw):
        hashes=tuple(module.sha(p) for p in (self.source,self.target,self.manifest))
        return module.generate_new_tables(self.source,self.target,self.manifest,"inventory",self.root/name,selected,*hashes,**kw)

    def test_rehearsal_is_receipt_only_and_retains_original_data(self):
        receipt=self.run_rehearsal()
        self.assertTrue(receipt["same_installation"] and receipt["existing_target_schema_preserved"] and receipt["replayed_twice"])
        self.assertFalse(receipt["production_ready"] or receipt["remote_apply_authorized"] or receipt["private_sql_emitted"])
        self.assertEqual(set(receipt["tables"]),{"module_item","module_link"})
        self.assertEqual(receipt["existing_target_triggers_preserved"],1)
        self.assertEqual(receipt["deferred_source_triggers"][0]["name"],"module_side_effect")
        self.assertEqual(receipt["source_views_not_rehearsed"],["module_summary"])
        self.assertFalse((self.root/"receipt"/"insert-only.sql").exists())
        self.assertEqual(self.hashes,tuple(module.sha(p) for p in (self.source,self.target,self.manifest)))

    def test_explicit_private_plan_replays_on_copy_only(self):
        receipt=self.run_rehearsal("private",emit_private_sql=True)
        sql_file=self.root/"private"/"insert-only.sql"
        self.assertEqual(sql_file.stat().st_mode&0o777,0o600)
        self.assertEqual((self.root/"private").stat().st_mode&0o777,0o700)
        script=sql_file.read_text()
        self.assertEqual(module.sha(sql_file),receipt["sql_sha256"])
        self.assertNotIn("CREATE TRIGGER",script)
        self.assertNotIn("DROP TABLE",script)
        copy=self.root/"copy.sqlite";shutil.copyfile(self.target,copy)
        with closing(sqlite3.connect(copy)) as db:
            db.executescript(script);db.executescript(script)
            self.assertEqual(db.execute("SELECT id,label,bits,amount FROM module_item ORDER BY id").fetchall(),
                             [(3,"fixture",b"\x00\x01\xff",123.25),(4,"fixture\x00value",b"\x00\xff",0.125)])
            self.assertEqual(db.execute("SELECT id,note FROM keep").fetchall(),[(2,"target fixture remains immutable")])
            self.assertEqual(db.execute("SELECT seq FROM sqlite_sequence WHERE name='keep'").fetchone()[0],90)
            self.assertEqual(db.execute("SELECT seq FROM sqlite_sequence WHERE name='module_item'").fetchone()[0],50)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM audit_row").fetchone()[0],0)
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(),[])
        self.assertEqual(self.hashes,tuple(module.sha(p) for p in (self.source,self.target,self.manifest)))

    def test_unknown_installation_and_existing_target_and_cross_module_fk_hold(self):
        with self.assertRaisesRegex(ValueError,"self-contained foreign keys"):
            self.run_rehearsal("fk",selected=("module_link",))
        with self.assertRaisesRegex(ValueError,"distinct"):
            self.run_rehearsal("duplicate",selected=("module_item","MODULE_ITEM"))
        with closing(sqlite3.connect(self.target)) as db:
            db.execute("UPDATE reseller_wallet_installation SET tenant_id='another-fixture'");db.commit()
        with self.assertRaisesRegex(ValueError,"identity mismatch"):
            self.run_rehearsal("wrong")
        with closing(sqlite3.connect(self.target)) as db:
            db.execute("UPDATE reseller_wallet_installation SET tenant_id='fixture-installation'")
            db.execute("CREATE TABLE module_item(id INTEGER PRIMARY KEY)");db.commit()
        with self.assertRaisesRegex(ValueError,"already exists"):
            self.run_rehearsal("occupied")
        self.assertFalse((self.root/"occupied").exists())

    def test_private_snapshot_paths_hashes_roles_and_bounds(self):
        with self.assertRaisesRegex(ValueError,"hash mismatch"):
            module.generate_new_tables(self.source,self.target,self.manifest,"inventory",self.root/"wrong",["module_item"],"0"*64,*self.hashes[1:])
        self.target.chmod(0o644)
        with self.assertRaisesRegex(ValueError,"Private owned"):
            self.run_rehearsal("public")
        self.target.chmod(0o600)
        link=self.root/"link.sqlite";link.symlink_to(self.source)
        with self.assertRaisesRegex(ValueError,"Exact private"):
            module.generate_new_tables(link,self.target,self.manifest,"inventory",self.root/"linked",["module_item"],*self.hashes)
        journal=pathlib.Path(str(self.target)+"-wal");journal.touch()
        with self.assertRaisesRegex(ValueError,"Quiescent"):
            self.run_rehearsal("wal")
        journal.unlink()
        with self.assertRaisesRegex(ValueError,"Row review limit"):
            self.run_rehearsal("limit",max_rows=1)
        with self.assertRaisesRegex(ValueError,"not assigned"):
            self.run_rehearsal("role",selected=("keep",))
        self.mapping["roles"]["other"]={"tables":["MODULE_ITEM"]};self.manifest.write_text(json.dumps(self.mapping))
        with self.assertRaisesRegex(ValueError,"duplicate table allocation"):
            self.run_rehearsal("badmanifest")
        self.assertFalse((self.root/"badmanifest").exists())


if __name__=="__main__":unittest.main()
