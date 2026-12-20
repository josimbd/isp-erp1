"""Local fixture only, no provider or tunnel connections."""
import importlib.util, pathlib, threading, urllib.request, urllib.error, json, unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("agent", pathlib.Path(__file__).with_name("agent.py"))
agent=importlib.util.module_from_spec(spec);spec.loader.exec_module(agent)
class ProxyTest(unittest.TestCase):
    def test_routes(self):
        c={"node":"00000000-0000-4000-8000-000000000000","token":"a"*64,"origin":"https://backup.invalid","upstream":"https://legacy.invalid","heartbeat":"https://erp.invalid/api/payments-suite/proxy-heartbeat"}
        agent.validate_config(c)
        server=ThreadingHTTPServer(("127.0.0.1",0),agent.make_handler(c))
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        def call(path,auth=True,data=None):
            request=urllib.request.Request("http://127.0.0.1:"+str(server.server_port)+path,data=data,headers={"Authorization":"Bearer "+c["token"]} if auth else {})
            try:
                with urllib.request.urlopen(request,timeout=2) as r:return r.status
            except urllib.error.HTTPError as e:return e.code
        try:
            with patch.object(agent,"read_https",return_value=(200,b'{}')) as forward:
                self.assertEqual(call("/health",False),401)
                self.assertEqual(call("/health"),200)
                self.assertEqual(call("/unapproved",data=b"{}"),404)
                self.assertEqual(call("/api/queryBill",data=b"{}"),200)
                self.assertEqual(forward.call_count,1)
                self.assertEqual(forward.call_args.args[0],"https://legacy.invalid/api/queryBill")
        finally:
            server.shutdown();server.server_close();thread.join(2)
if __name__=="__main__":unittest.main()
