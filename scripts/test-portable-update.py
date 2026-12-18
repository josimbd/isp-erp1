#!/usr/bin/env python3
import copy
import hashlib
import io
import json
import platform
import runpy
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path

ENTRY = Path(__file__).resolve().parents[1] / "tools" / "portable-installer" / "check-update.py"
ARCH = {"x86_64":"amd64","aarch64":"arm64"}[platform.machine()]


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.key, self.pub = (self.dir/p for p in ("synthetic-key.pem","pub.pem"))
        subprocess.run(["openssl","genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:2048","-out",str(self.key)],
                       check=True,capture_output=True)
        subprocess.run(["openssl","pkey","-in",str(self.key),"-pubout","-out",str(self.pub)],check=True,capture_output=True)
        self.backup = self.dir/"backup.enc"
        self.backup.write_bytes(b"synthetic encrypted backup receipt byte verifier, not restoration")
        self.manifest = self.dir/"update.json"
        self.policy_file = self.dir/"policy.json"
        self.now = int(time.time())
        self.image = self.dir/"image.tar"
        config = json.dumps({"os":"linux","architecture":ARCH}).encode()
        config_sha = hashlib.sha256(config).hexdigest()
        with tarfile.open(self.image,"w") as tar:
            for name,raw in [(config_sha+".json",config),("manifest.json",json.dumps([{
                         "Config":config_sha+".json","RepoTags":None,"Layers":[]}]).encode())]:
                obj=tarfile.TarInfo(name); obj.size=len(raw); tar.addfile(obj,io.BytesIO(raw))
        base = dict(schema=1,tenant="synthetic-tenant",node="1"*32,channel="canary",dataContract="fixture-v1")
        self.release = dict(base,kind="portable-erp-update",architecture=ARCH,version="1.1.0",fromVersion="1.0.0",
                            notBefore=self.now-10,notAfter=self.now+600,canaryBasisPoints=10000,
                            runtime=dict(schema=1,artifact="portable-erp-runtime",archiveSha256=self.hash(self.image),
                            imageId="sha256:"+config_sha,uid=1000,gid=1000))
        self.policy = dict(base,installedVersion="1.0.0",paused=False,productionManaged=False,
                           backupReceipt=dict(tenant=base["tenant"],node=base["node"],version="1.0.0",
                           verifiedAt=self.now,ciphertextSha256=self.hash(self.backup),encrypted=True,restoreQualified=True))

    def hash(self,path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def sign(self, release):
        self.manifest.write_text(json.dumps(release))
        subprocess.run(["openssl","dgst","-sha256","-sign",str(self.key),"-out",
                        str(self.dir/"update.sig"),str(self.manifest)],check=True,capture_output=True)

    def invoke(self, policy, *flags):
        self.policy_file.write_text(json.dumps(policy))
        return subprocess.run([sys.executable,str(ENTRY),"--bundle",str(self.dir),"--trusted-key",str(self.pub),
                               "--local-policy",str(self.policy_file),"--encrypted-backup",str(self.backup),*flags],capture_output=True)

    def test_signed_preflight_reads_without_activation(self):
        self.sign(self.release)
        r=self.invoke(self.policy)
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(json.loads(r.stdout), {"status":"staged-verification-only","version":"1.1.0",
                                              "activationAuthorized":False,"automaticRollbackVerified":False})

    def test_bounded_scope_schedule_compatibility_and_downgrade(self):
        for k,v in {"tenant":"another-tenant","node":"2"*32,"channel":"other","version":"0.9.9",
                    "fromVersion":"0.0.1","notBefore":self.now+300,"notAfter":self.now-1,
                    "architecture":"other","canaryBasisPoints":0,"dataContract":"fixture-v2"}.items():
            with self.subTest(k=k):
                self.sign(dict(self.release,**{k:v}))
                self.assertNotEqual(self.invoke(self.policy).returncode,0)

    def test_production_approval_pause_and_receipt_fail_closed(self):
        self.sign(self.release)
        for k,v in {"paused":True,"productionManaged":True}.items():
            with self.subTest(k=k):
                self.assertNotEqual(self.invoke(dict(self.policy,**{k:v})).returncode,0)
        for k,v in {"verifiedAt":self.now-3601,"restoreQualified":False,"tenant":"different","encrypted":False}.items():
            with self.subTest(k=k):
                p=copy.deepcopy(self.policy); p["backupReceipt"][k]=v
                self.assertNotEqual(self.invoke(p).returncode,0)

    def test_bundle_and_backup_tampering_refused(self):
        self.sign(self.release)
        self.manifest.write_bytes(self.manifest.read_bytes()+b" ")
        self.assertNotEqual(self.invoke(self.policy).returncode,0)
        self.sign(self.release)
        old=self.backup.read_bytes()
        self.backup.write_bytes(b"altered")
        self.assertNotEqual(self.invoke(self.policy).returncode,0)
        self.backup.write_bytes(old)
        with self.image.open("ab") as f: f.write(b"altered")
        self.assertNotEqual(self.invoke(self.policy).returncode,0)

    def test_exact_signed_old_image_is_required_by_rollback_gate(self):
        self.sign(self.release)
        self.assertNotEqual(self.invoke(self.policy,"--require-rollback").returncode,0)
        prior=self.dir/"rollback-image.tar"
        raw=json.dumps({"os":"linux","architecture":ARCH,"comment":"distinct prior fixture"}).encode()
        name=hashlib.sha256(raw).hexdigest()+".json"
        with tarfile.open(prior,"w") as tar:
            for path,data in [(name,raw),("manifest.json",json.dumps([{"Config":name,"RepoTags":None,"Layers":[]}]).encode())]:
                obj=tarfile.TarInfo(path);obj.size=len(data);tar.addfile(obj,io.BytesIO(data))
        priorManifest=dict(self.release["runtime"],archiveSha256=self.hash(prior),imageId="sha256:"+name[:-5])
        release=dict(self.release,rollbackRuntime=priorManifest)
        policy=dict(self.policy,installedImageId=priorManifest["imageId"])
        self.sign(release)
        result=self.invoke(policy,"--require-rollback")
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIs(json.loads(result.stdout)["rollbackArtifactVerified"],True)
        self.assertIs(json.loads(result.stdout)["automaticRollbackVerified"],False)
        self.assertNotEqual(self.invoke(dict(policy,installedImageId=self.release["runtime"]["imageId"]),"--require-rollback").returncode,0)
        self.sign(dict(release,rollbackRuntime=dict(priorManifest,uid=999)))
        self.assertNotEqual(self.invoke(policy,"--require-rollback").returncode,0)
        self.sign(release)
        with prior.open("ab") as stream: stream.write(b"tampered")
        self.assertNotEqual(self.invoke(policy,"--require-rollback").returncode,0)

    def test_cli_reports_read_only_pending_or_exact_rejected_digest(self):
        self.sign(self.release)
        tx=runpy.run_path(str(ENTRY.with_name("update-transaction.py")))
        state=self.dir/"state"
        state.mkdir(mode=0o700)
        old="sha256:"+"f"*64
        new=self.release["runtime"]["imageId"]
        with tx["locked"](state) as journal:
            journal.write(tx["ACTIVE"],{"image":old})
        flags=["--local-update-state",str(state)]
        initial=self.invoke(self.policy,*flags)
        self.assertEqual(initial.returncode,0,initial.stderr)
        self.assertEqual(json.loads(initial.stdout)["retryDisposition"],"no-retry-hold")
        with tx["locked"](state) as journal:
            journal.write(tx["PENDING"],{"from":old,"to":new})
        pending=self.invoke(self.policy,*flags)
        self.assertEqual(pending.returncode,2)
        self.assertEqual(json.loads(pending.stdout)["retryDisposition"],"pending-recovery")
        class Runtime:
            def reconcile_and_check(self,digest,_deadline): return digest == old
        self.assertEqual(tx["recover"](state,Runtime()),"rolled-back")
        contents=lambda: {p.name:p.read_bytes() for p in state.iterdir()}
        before=contents()
        result=self.invoke(self.policy,*flags)
        self.assertEqual(result.returncode,2)
        self.assertEqual(json.loads(result.stdout)["retryDisposition"],"rejected-image")
        self.assertIs(json.loads(result.stdout)["activationAuthorized"],False)
        self.assertEqual(contents(),before)
        # Untrusted/malformed local evidence must not silently clear a hold.
        (state/("rejected-"+new[7:]+".json")).write_text("null")
        self.assertEqual(self.invoke(self.policy,*flags).returncode,1)


if __name__ == "__main__":
    unittest.main()
