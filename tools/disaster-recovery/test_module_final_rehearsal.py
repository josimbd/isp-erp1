import pathlib
import sqlite3
import tempfile
import unittest
from module_final_rehearsal import inspect, EXTRA_ROLES
from module_stage import file_hash, ROLES

class FinalRehearsalTest(unittest.TestCase):
    def test_exact_inventory_and_typed_deltas(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            def db(name,sql):
                p=root/name
                with sqlite3.connect(p) as c:
                    c.executescript(sql)
                p.chmod(0o600)
                return {"path":str(p),"sha256":file_hash(p)}
            source=db("source","CREATE TABLE customers(id INTEGER PRIMARY KEY,value); INSERT INTO customers VALUES(1,'current'),(2,'new');")
            manifest={"roles":{role:{"tables":[]} for role in ROLES}}
            manifest["roles"]["01"]["tables"]=["customers"]
            targets={r:db("target-"+r,"CREATE TABLE customers(id INTEGER PRIMARY KEY,value); INSERT INTO customers VALUES(1,'old'),(3,'target-only');" if r=="01" else "") for r in ROLES}
            extras={r:db("extra-"+r,"CREATE TABLE control_plane(id INTEGER PRIMARY KEY); INSERT INTO control_plane VALUES(1);" if r=="master_control" else "") for r in EXTRA_ROLES}
            config={"source":source,"targets":targets,"extras":extras,"manifest_sha256":"0"*64}
            result=inspect(config,manifest)
            delta=result["targets"]["01"]["tables"][0]
            self.assertEqual((delta["changed_same_identity"],delta["source_only"],delta["staged_only"]),(1,1,1))
            self.assertTrue(result["snapshots_unchanged"])
            self.assertFalse(result["production_ready"])
            self.assertFalse(result["deletion_authorized"])
            self.assertEqual(result["extras"]["master_control"]["separate_schema"],[{"table":"control_plane","rows":1}])
            self.assertFalse(result["canonical_identity_parity"])
            bad={**config,"extras":{**extras,"preview":source}}
            with self.assertRaises(ValueError): inspect(bad,manifest)
            bad={**config,"source":{**source,"sha256":"0"*64}}
            with self.assertRaises(ValueError): inspect(bad,manifest)

if __name__=="__main__":
    unittest.main()
