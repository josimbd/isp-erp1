"""Offline proxy guard tests. No actual provider or network calls."""
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("nagad_egress",Path(__file__).resolve().parents[1]/"containers/payment-backup/nagad_egress.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Egress(unittest.TestCase):
    pool=["103.137.40.18","103.137.40.16","103.137.40.17","103.137.40.19","130.210.35.101"]
    def call(self,path,data):
        return m.handle(path,json.dumps(data).encode())
    def request(self,**kwargs):
        return dict(mode="sandbox",path="/check-out/initialize/683002007104225/ORDER123?locale=EN",method="POST",body='{"sensitiveData":"encrypted"}',ip="8.8.8.8",egress=self.pool[0],bind="bound") | kwargs
    def test_ordered_bound_verified(self):
        with patch.object(m,"curl_bound",side_effect=[OSError(),(200,b"103.137.40.16")]) as c:
            status,body=self.call("/api/nagad/egress",{"ips":self.pool})
            self.assertEqual((status,json.loads(body)),(200,{"ip":self.pool[1],"bind":"bound"}))
            self.assertEqual([x.args[0] for x in c.call_args_list],self.pool[:2])
    def test_nat_only_if_observed(self):
        with patch.object(m,"curl_bound",side_effect=[OSError()]*5+[(200,self.pool[4].encode())]):
            status,body=self.call("/api/nagad/egress",{"ips":self.pool})
            self.assertEqual((status,json.loads(body)),(200,{"ip":self.pool[4],"bind":"default"}))
        with patch.object(m,"curl_bound",return_value=(200,b"8.8.8.8")):
            self.assertEqual(self.call("/api/nagad/egress",{"ips":self.pool})[0],503)
    def test_route_method_and_redirect(self):
        with patch.object(m,"curl_bound",return_value=(200,b'{}')) as c:
            self.assertEqual(self.call("/api/nagad/request",self.request())[0],200)
            self.assertEqual(c.call_args.args,(self.pool[0],m.BASES["sandbox"]+"/check-out/initialize/683002007104225/ORDER123?locale=EN"))
            self.assertEqual(c.call_args.kwargs["client_ip"],"8.8.8.8")
            for invalid in [self.request(path="https://evil.example"),self.request(mode="evil"),self.request(path="/verify/payment/..",method="GET",body=None),self.request(method="PUT")]:
                self.assertEqual(self.call("/api/nagad/request",invalid)[0],400)
            self.assertEqual(c.call_count,1)
        with patch.object(m,"curl_bound",side_effect=OSError("uncertain")) as c:
            self.assertEqual(self.call("/api/nagad/request",self.request())[0],502)
            self.assertEqual(c.call_count,1)
    def test_provider_reachability_before_order(self):
        def probe(ip,url,**kw):
            if "ipify" in url: return 200,(ip or self.pool[-1]).encode()
            if "sandbox" in url: raise m.TransportError("DNS")
            if kw.get("bind",True): raise m.TransportError("TIMEOUT")
            return 200,b"{}"
        with patch.object(m,"curl_bound",side_effect=probe):
            status,body=self.call("/api/nagad/egress",{"ips":self.pool,"mode":"live"})
            self.assertEqual((status,json.loads(body)),(200,{"ip":self.pool[-1],"bind":"default"}))
            status,body=self.call("/api/nagad/egress",{"ips":self.pool,"mode":"sandbox"})
            self.assertEqual(status,503)
            self.assertEqual({x["reason"] for x in json.loads(body)["checks"]},{"DNS"})
    def test_default_fail_closed(self):
        with patch.object(m,"curl_bound",return_value=(200,b"8.8.8.8")) as c:
            self.assertEqual(self.call("/api/nagad/request",self.request(bind="default"))[0],502)
            self.assertEqual(c.call_count,1)
    def test_curl_no_redirect_no_credentials_in_arguments(self):
        payload=b'{"sensitiveData":"encrypted"}'
        with patch.object(m.subprocess,"run",return_value=subprocess.CompletedProcess([],0,b'{}\n200',b"")) as c:
            m.curl_bound(self.pool[0],m.BASES["live"]+"/check-out/complete/ABC",method="POST",body=payload,client_ip="8.8.8.8")
            args=c.call_args.args[0]
            self.assertIn("--interface",args)
            self.assertIn("X-KM-IP-V4: 8.8.8.8",args)
            self.assertNotIn("--location",args)
            self.assertNotIn("-k",args)
            self.assertNotIn(payload.decode(),args)
            self.assertEqual(c.call_args.kwargs["input"],payload)
        with patch.object(m.subprocess,"run",return_value=subprocess.CompletedProcess([],0,b'{}\n302',b"")):
            with self.assertRaises(OSError):
                m.curl_bound(self.pool[0],m.BASES["live"]+"/verify/payment/ABC")
if __name__=="__main__": unittest.main()
