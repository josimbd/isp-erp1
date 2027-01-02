"""Offline signed relay guards, legacy paths remain independently tested."""
import hashlib,hmac,importlib.util,json, tempfile,time,unittest,uuid
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("nagad_egress",Path(__file__).resolve().parents[1]/"containers/payment-backup/nagad_egress.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Relay(unittest.TestCase):
    def setUp(self):
        self.dir=tempfile.TemporaryDirectory();self.addCleanup(self.dir.cleanup)
        self.key="ab"*32;self.node=str(uuid.uuid4())
        self.config=Path(self.dir.name)/"config.json";self.config.write_text(json.dumps(dict(node=self.node,token=self.key)))
        p=patch.object(m,"RELAY_CONFIG",self.config);p.start();self.addCleanup(p.stop)
    def request(self,**kw):
        data=dict(v=1,node=self.node,issued=int(time.time()*1000),nonce=str(uuid.uuid4()),origin="https://gateway.example.com",prefix="/api",path="/api/health",ips=["8.8.8.8"],action="probe")|kw
        message=json.dumps(data,separators=(",",":"))
        return dict(mode="relay",message=message,signature=hmac.new(bytes.fromhex(self.key),message.encode(),hashlib.sha256).hexdigest())
    def call(self,env):
        return m.handle("/api/nagad/request",json.dumps(env).encode())
    def test_signed_probe_and_replay(self):
        env=self.request()
        with patch.object(m,"relay_resolve",return_value=["1.1.1.1"]),patch.object(m,"relay_verified_egress",return_value=True),patch.object(m,"relay_curl",return_value=(401,b"secret")):
            status,raw=self.call(env);self.assertEqual(status,200)
            result=json.loads(raw);self.assertEqual(result["http"],401);self.assertNotIn("secret",raw.decode());self.assertEqual(result["ip"],"8.8.8.8")
            self.assertEqual(self.call(env)[0],409)
    def test_tamper_and_scope(self):
        bad=self.request();bad["signature"]="00"*32
        with patch.object(m,"relay_resolve") as dns:
            self.assertEqual(self.call(bad)[0],401)
            for kw in [dict(origin="http://gateway.example.com"),dict(origin="https://127.0.0.1"),dict(origin="https://gateway.example.com:444"),dict(path="/api/../secret"),dict(path="/other"),dict(path="/api/%2e%2e"),dict(ips=["169.254.169.254"]),dict(issued=1),dict(node=str(uuid.uuid4()))]:
                self.assertEqual(self.call(self.request(**kw))[0],400)
            self.assertEqual(dns.call_count,0)
    def test_dns_private_and_mixed_answers(self):
        for ip in ["127.0.0.1","10.0.0.1","169.254.169.254","100.64.0.1","224.0.0.1","192.0.2.1"]:
            with patch.object(m.subprocess,"run",return_value=type("P",(),dict(returncode=0,stdout=("1.1.1.1 STREAM x\n"+ip+" STREAM x\n").encode()))()):
                with self.assertRaises(ValueError):m.relay_resolve("gateway.example.com")
    def test_payment_once_and_fail_closed(self):
        kw=dict(action="request",path="/api/payment",method="POST",ip="8.8.8.8",bind="bound",headers={"authorization":"test-token"},body='{"amount":10}')
        with patch.object(m,"relay_resolve",return_value=["1.1.1.1"]),patch.object(m,"relay_verified_egress",return_value=True),patch.object(m,"relay_curl",side_effect=m.TransportError("TIMEOUT")) as upstream:
            status,raw=self.call(self.request(**kw))
            self.assertEqual((status,json.loads(raw)),(200,{"relay":0,"error":"RELAY_TIMEOUT"}))
            self.assertEqual(upstream.call_count,1)
            self.assertEqual(self.call(self.request(**(kw|dict(headers={"host":"bad"}))))[0],400)
            self.assertEqual(upstream.call_count,1)
        with patch.object(m,"relay_resolve",return_value=["1.1.1.1"]),patch.object(m,"relay_verified_egress",return_value=False),patch.object(m,"relay_curl") as upstream:
            status,raw=self.call(self.request(**kw))
            self.assertEqual((status,json.loads(raw)),(200,{"relay":0,"error":"RELAY_EGRESS_MISMATCH"}));upstream.assert_not_called()
    def test_request_falls_back_to_next_verified_route_once(self):
        pool=["8.8.8.8","9.9.9.9"]
        kw=dict(action="request",path="/api/payment",method="POST",ip="8.8.8.8",bind="bound",ips=pool,headers={"authorization":"test-token"},body='{"amount":10}',verifySeconds=9)
        seen=[]
        def verify(ip,bind,timeout=8,cache=True):
            seen.append((ip,bind,timeout));return (ip,bind)==("9.9.9.9","bound")
        with patch.object(m,"relay_resolve",return_value=["1.1.1.1"]),patch.object(m,"relay_verified_egress",side_effect=verify),patch.object(m,"relay_curl",return_value=(200,b"{}")) as upstream:
            status,raw=self.call(self.request(**kw));result=json.loads(raw)
            self.assertEqual((status,result["relay"],result["ip"],result["bind"]),(200,1,"9.9.9.9","bound"))
            self.assertEqual([x[:2] for x in seen],[("8.8.8.8","bound"),("8.8.8.8","default"),("9.9.9.9","bound")])
            self.assertEqual(seen[0][2],9,"timeout comes from the saved profile")
            self.assertEqual(upstream.call_count,1);self.assertEqual(upstream.call_args.args[2],"9.9.9.9")
        for bad in [1,16,"8",8.5,True]:
            self.assertEqual(self.call(self.request(**(kw|dict(verifySeconds=bad))))[0],400)
    def test_verified_route_is_cached_briefly(self):
        m._egress_ok.clear()
        with patch.object(m,"curl_bound",return_value=(200,b"8.8.8.8")) as curl:
            self.assertTrue(m.relay_verified_egress("8.8.8.8","bound",5))
            self.assertTrue(m.relay_verified_egress("8.8.8.8","bound",5))
            self.assertEqual(curl.call_count,1)
            self.assertEqual(curl.call_args.kwargs["timeout"],5)
            self.assertTrue(m.relay_verified_egress("8.8.8.8","bound",5,cache=False))
            self.assertEqual(curl.call_count,2,"a probe always checks afresh")
        with patch.object(m,"curl_bound",return_value=(200,b"9.9.9.9")):
            self.assertFalse(m.relay_verified_egress("8.8.8.8","bound",5,cache=False))
        with patch.object(m,"curl_bound",return_value=(200,b"8.8.8.8")) as curl:
            self.assertTrue(m.relay_verified_egress("8.8.8.8","bound",5))
            self.assertEqual(curl.call_count,1,"a failed check removes the cached route")
        m._egress_ok.clear()
    def test_probe_without_route_is_clean_json(self):
        with patch.object(m,"relay_resolve",return_value=["1.1.1.1"]),patch.object(m,"relay_verified_egress",return_value=False):
            status,raw=self.call(self.request())
            self.assertEqual((status,json.loads(raw)),(200,{"relay":0,"error":"RELAY_NO_REACHABLE_APPROVED_EGRESS"}))
    def test_pinned_tls_and_no_redirect(self):
        with patch.object(m.subprocess,"run",return_value=type("P",(),dict(returncode=0,stdout=b"{}\n302"))()) as curl:
            with self.assertRaises(m.TransportError):m.relay_curl("https://gateway.example.com","/api/health","8.8.8.8","1.1.1.1","bound",headers={"authorization":"test-token"})
            args=curl.call_args.args[0]
            self.assertIn("gateway.example.com:443:1.1.1.1",args);self.assertNotIn("test-token"," ".join(args));self.assertNotIn("-k",args);self.assertNotIn("--location",args)
if __name__=="__main__":unittest.main()
