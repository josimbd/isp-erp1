"""Synthetic release secret metadata checks; never contacts Cloudflare."""
import importlib.util,json,os,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
path=Path(__file__).parent/"oracle-deploy/bkash-v2-release-secrets.py"
spec=importlib.util.spec_from_file_location("v2_secrets",path)
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
class TestV2Secrets(unittest.TestCase):
    def test_two_distinct_keys_and_no_duplicates(self):
        a,b=v.KEYS
        keys={a:"a"*64,b:"b"*64}
        self.assertEqual(v.decode(json.dumps(keys),v.KEYS),keys)
        for bad in ({a:"a"*64},{a:"a"*64,b:"a"*64},{**keys,"extra":"c"*64}):
            with self.assertRaises(ValueError): v.decode(json.dumps(bad),v.KEYS)
        with self.assertRaises(ValueError): v.decode('{"'+a+'":"'+'a'*64+'","'+a+'":"'+'b'*64+'","'+b+'":"'+'c'*64+'"}',v.KEYS)
    def test_remote_state_partial_and_plain_fail(self):
        a,b=v.KEYS
        self.assertFalse(v.present({"bindings":[]}))
        self.assertTrue(v.present({"bindings":[{"name":k,"type":"secret_text"} for k in v.KEYS]}))
        for bindings in ([{"name":a,"type":"secret_text"}],[{"name":a,"type":"plain_text"},{"name":b,"type":"secret_text"}]):
            with self.assertRaises(ValueError): v.present({"bindings":bindings})
    def test_shadowed_config_rejected(self):
        self.assertTrue(v.shadow({"vars":{v.KEYS[0]:"fixture"}}))
        self.assertTrue(v.shadow({"bindings":[{"name":v.KEYS[1]}]}))
        self.assertFalse(v.shadow({"vars":{"BKASH_V2_ENABLED":"true"}}))
    def test_never_overwrites_secret_file(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"keys"
            keys={v.KEYS[0]:"a"*64,v.KEYS[1]:"b"*64}
            v.write_exclusive(p,keys)
            self.assertEqual(v.read_private(p,v.KEYS),keys)
            with self.assertRaises(FileExistsError): v.write_exclusive(p,keys)
            self.assertEqual(v.read_private(p,v.KEYS),keys)
            p.chmod(0o644)
            with self.assertRaises(ValueError): v.read_private(p,v.KEYS)
    def test_existing_encrypted_rows_prevent_new_keys(self):
        s={"bindings":[{"name":"DB","type":"d1","id":"a"*36}]}
        with patch.object(v,"request",side_effect=[[{"success":True,"results":[{"name":"bkash_v2_token"}]}],[{"success":True,"results":[{"present":1}]}]]):
            with self.assertRaises(ValueError): v.fresh(s)
        with patch.object(v,"request",return_value=[{"success":True,"results":[]}]):
            v.fresh(s)
if __name__=="__main__": unittest.main()
