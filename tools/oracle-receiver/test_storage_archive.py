import base64
import hashlib
import http.client
import json
import pathlib
import sqlite3
import tempfile
import threading
import unittest
from urllib.parse import urlencode
from storage_archive import StorageArchive, ArchiveServer, ArchiveError, DAY, expiry, now_ms

class ArchiveTest(unittest.TestCase):
    def record(self,family,event,created,payload=None):
        r={'tenant':'fixture','family':family,'id':event,'createdAt':created,'expiresAt':expiry(family,created)}
        wire={'version':1,**r}
        if family in ('ping','graph'): wire['payload']=json.dumps(payload or {'metric':'ping_latency_ms','series':'router-1','value':12})
        else: wire.update(algorithm='A256GCM',iv=base64.b64encode(b'a'*12).decode(),ciphertext=base64.b64encode(b'synthetic sealed ciphertext').decode())
        r['wire']=json.dumps(wire);r['digest']=hashlib.sha256(r['wire'].encode()).hexdigest()
        return 'erp-v1/fixture/'+family+'/'+event+'/'+r['digest']+'.json',r
    def test_real_http_and_retention(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp);cfg={'tenant':'fixture','archive':'archive-one','database':str(root/'archive.sqlite'),'families':['ping','monitoring','btrc','graph','media','backup'],'readToken':'r'*40,'writeToken':'w'*40,'maxBytes':8*1024*1024,'metricsEnabled':False}
            archive=StorageArchive(cfg);server=ArchiveServer(('127.0.0.1',0),archive,60);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def req(method,path,token,body=None):
                conn=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                try:
                    conn.request(method,path,body=body,headers={'Authorization':'Bearer '+token});r=conn.getresponse();return r.status,r.read()
                finally:conn.close()
            try:
                self.assertEqual(req('GET','/storage-archive/v1/health','w'*40)[0],401)
                self.assertEqual(json.loads(req('GET','/storage-archive/v1/health','r'*40)[1])['tenant'],'fixture')
                now=now_ms();k,r=self.record('ping','sample-1',now);path='/storage-archive/v1/record?'+urlencode({'key':k})
                self.assertEqual(req('PUT',path,'r'*40,json.dumps(r))[0],401)
                self.assertFalse(json.loads(req('PUT',path,'w'*40,json.dumps(r))[1])['duplicate'])
                self.assertTrue(json.loads(req('PUT',path,'w'*40,json.dumps(r))[1])['duplicate'])
                self.assertEqual(req('GET',path,'r'*40)[1].decode(),r['wire'])
                k2,r2=self.record('ping','sample-1',now,{'metric':'ping_latency_ms','series':'router-1','value':13})
                self.assertEqual(req('PUT','/storage-archive/v1/record?'+urlencode({'key':k2}),'w'*40,json.dumps(r2))[0],409)
                keep={}
                for f in ('monitoring','btrc','graph','media','backup'):
                    key,row=self.record(f,'event-'+f,now);archive.put(key,row,now);keep[f]=key
                self.assertEqual(archive.cleanup(now+DAY+1),1)
                self.assertEqual(archive.cleanup(now+90*DAY+1),1)
                for f in ('btrc','graph','media','backup'):self.assertTrue(archive.get(keep[f],now+100*DAY))
                self.assertEqual(StorageArchive(cfg).health(),archive.health())
            finally:server.shutdown();server.server_close();thread.join()
            other=root/'collector.sqlite'
            with sqlite3.connect(other) as db:db.execute('CREATE TABLE important(id)');db.execute('INSERT INTO important VALUES(1)')
            other.chmod(0o600);before=other.read_bytes()
            with self.assertRaises(ValueError):StorageArchive({**cfg,'database':str(other)})
            self.assertEqual(before,other.read_bytes())
            metrics=StorageArchive({**cfg,'database':str(root/'metrics.sqlite'),'families':['ping','graph'],'metricsEnabled':True})
            mk,mr=self.record('ping','metric-1',now);metrics.put(mk,mr,now)
            self.assertIn('erp_ping_latency_ms{tenant="fixture",series="router-1"} 12.0',metrics.prometheus(now))
            self.assertEqual(metrics.prometheus(now+DAY+1),'')

if __name__=='__main__':unittest.main()
