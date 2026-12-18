"""No Docker engine, network, root install, real disk, or real data required."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

BASE=Path(__file__).resolve().parents[1]/"tools"/"portable-installer"
spec=importlib.util.spec_from_file_location("portable",BASE/"launcher.py")
p=importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)

def spec_for(digest):
    return {"schema":1,"artifact":"portable-erp-runtime","archiveSha256":"a"*64,
            "imageId":"sha256:"+digest,"uid":101,"gid":101}

class InstallerTests(unittest.TestCase):
    def test_actual_scan_entry_and_no_implicit_setup(self):
        with tempfile.TemporaryDirectory() as x:
            f=Path(x)/"lsblk"
            f.write_text('#!/bin/sh\nprintf \'%s\\n\' \'{"blockdevices":[{"name":"synthetic"}]}\'\n')
            f.chmod(0o700)
            env={**os.environ,"PATH":x+":"+os.environ["PATH"]}
            scan=subprocess.check_output([str(BASE/"install-ubuntu.sh"),"scan"],env=env,text=True)
            self.assertEqual(json.loads(scan)["blockdevices"][0]["name"],"synthetic")
            denied=subprocess.run([str(BASE/"install-ubuntu.sh")],env=env,stdin=subprocess.DEVNULL,capture_output=True,text=True)
            self.assertNotEqual(denied.returncode,0)

    def test_btrc_wrapper_only_delegates_to_read_only_preflight(self):
        with tempfile.TemporaryDirectory() as x:
            d=Path(x)
            for cmd in ("systemctl","apt-get","rsyslogd","ip","timedatectl","sudo"):
                f=d/cmd
                f.write_text('#!/bin/sh\nprintf "%s\\n" "$0 $*" >> "$CALLS"\nexit 1\n')
                f.chmod(0o700)
            calls=d/"calls.log"
            env={**os.environ,"PATH":x+":"+os.environ["PATH"],"CALLS":str(calls),"BTRC_WG_BIND_IP":""}
            cli=str(BASE/"install-ubuntu.sh")
            refused=subprocess.run([cli,"--check-btrc","--apply"],env=env,capture_output=True,text=True)
            self.assertEqual(refused.returncode,2)
            self.assertFalse(calls.exists())
            check=subprocess.run([cli,"--check-btrc"],env=env,capture_output=True,text=True)
            self.assertEqual(check.returncode,2)
            self.assertIn("zero configuration changes",check.stdout)
            self.assertIn("independent receiver verification",check.stdout)
            observation=calls.read_text().splitlines()
            self.assertEqual(observation,[str(d/"timedatectl")+" show -p Timezone --value"])

    def test_signed_spec_and_tagged_archive_rejection(self):
        cfg=b'{"architecture":"amd64","os":"linux"}\n'
        digest=hashlib.sha256(cfg).hexdigest()
        cfgname=digest+".json"
        self.assertEqual(p.validate_manifest(spec_for(digest))["uid"],101)
        for value in ({"uid":0},{"artifact":"qualification"},{"imageId":"latest"},{"gid":True}):
            with self.assertRaises(ValueError):
                p.validate_manifest({**spec_for(digest),**value})
        with tempfile.TemporaryDirectory() as x:
            root=Path(x)
            name=root/"image.tar"
            def make(tags):
                with tarfile.open(name,"w") as archive:
                    for path,contents in ((cfgname,cfg),("manifest.json",json.dumps([{"Config":cfgname,"RepoTags":tags}]).encode())):
                        m=tarfile.TarInfo(path)
                        m.size=len(contents)
                        archive.addfile(m,io.BytesIO(contents))
            make([])
            p.assert_untagged_archive(name,"sha256:"+digest)
            make(["do-not-overwrite:latest"])
            with self.assertRaises(ValueError):
                p.assert_untagged_archive(name,"sha256:"+digest)

    def test_signature_required_for_exact_bytes(self):
        with tempfile.TemporaryDirectory() as x:
            root=Path(x)
            key=root/"key.pem"; pub=root/"public.pem"; manifest=root/"manifest.json"; sig=root/"manifest.sig"
            manifest.write_bytes(json.dumps(spec_for("b"*64)).encode())
            def run(*args): subprocess.run(args,check=True,stderr=subprocess.DEVNULL,stdout=subprocess.DEVNULL)
            run("openssl","genpkey","-algorithm","RSA","-pkeyopt","rsa_keygen_bits:2048","-out",str(key))
            run("openssl","pkey","-in",str(key),"-pubout","-out",str(pub))
            run("openssl","dgst","-sha256","-sign",str(key),"-out",str(sig),str(manifest))
            self.assertEqual(p.load_artifact(root,pub)["artifact"],"portable-erp-runtime")
            manifest.write_bytes(manifest.read_bytes()+b" ")
            with self.assertRaises(subprocess.CalledProcessError):
                p.load_artifact(root,pub)

    def test_real_fifo_on_only_fixture_data(self):
        ident="a"*32
        with tempfile.TemporaryDirectory() as x:
            base=Path(x)
            logs=base/"spool"; logs.mkdir(mode=0o700)
            protected=base/"data.sqlite"; protected.write_text("preserve")
            (logs/"legacy.log").write_text("unmanaged")
            for index,status in ((1,"runtime-start"),(2,"runtime-exit"),(3,"cleanup")):
                p.write_new(logs/f"{index:020d}-{'b'*32}.launch.log",f"{ident}\n{status}\n".encode())
            hard=logs/f"{0:020d}-{'c'*32}.launch.log"
            os.link(protected,hard)
            symlink=logs/f"{0:020d}-{'d'*32}.launch.log"
            symlink.symlink_to(protected)
            foreign=logs/f"{0:020d}-{'e'*32}.launch.log"
            p.write_new(foreign,b"foreign\nruntime-start\n")
            self.assertEqual(p.sweep(logs,ident,lambda _:89),0)
            usages=iter([90,90,89])
            self.assertEqual(p.sweep(logs,ident,lambda _:next(usages,89)),1)
            self.assertFalse((logs/f"{1:020d}-{'b'*32}.launch.log").exists())
            self.assertTrue((logs/f"{2:020d}-{'b'*32}.launch.log").exists())
            self.assertEqual(p.sweep(logs,ident,lambda _:89,backing_full=True),2)
            self.assertEqual(protected.read_text(),"preserve")
            self.assertTrue(hard.is_file())
            self.assertTrue(symlink.is_symlink())
            self.assertTrue(foreign.is_file())
            self.assertTrue((logs/"legacy.log").is_file())

    def test_atomic_cleanup_receipt_only_after_work(self):
        ident="a"*32
        with tempfile.TemporaryDirectory() as x:
            root=Path(x); logs=root/"spool"; logs.mkdir(mode=0o700)
            c={"id":ident,"mount":{"uuid":"synthetic-volume"}}
            with patch.object(p,"usage",return_value=90):
                self.assertEqual(p.cleanup(c,root,logs,root/"state.json"),0)
                self.assertFalse((root/"last-cleanup.json").exists())
                p.add_event(logs,ident,"runtime-start")
                self.assertEqual(p.cleanup(c,root,logs,root/"state.json"),1)
            file=root/"last-cleanup.json"
            raw=file.read_bytes()
            d=json.loads(raw)
            self.assertEqual(raw,(json.dumps(d,sort_keys=True,separators=(",",":"))+"\n").encode())
            self.assertEqual(d["removedCount"],1)
            self.assertEqual(d["volumeUuid"],"synthetic-volume")
            self.assertEqual(file.stat().st_mode&0o777,0o600)
            self.assertTrue(re.fullmatch(r"\d{4}-\d\d-\d\dT.*Z",d["observedAt"]))

    def test_backing_guard_blocks_missing_stale_and_pressured_host(self):
        with tempfile.TemporaryDirectory() as path:
            state=Path(path)/"state.json"
            c={"requiresBackingGuard":True}
            with patch.object(p,"boot_id",return_value="fixture-boot"),patch.object(p.time,"monotonic",return_value=500):
                with self.assertRaises(FileNotFoundError): p.backing_authorized(c,state)
                for value in ({"boot":"old-boot","seen":499,"percent":85},
                              {"boot":"fixture-boot","seen":374,"percent":85},
                              {"boot":"fixture-boot","seen":499,"percent":90}):
                    p.store_atomic(state.parent/"backing-guard.json",value)
                    with self.assertRaises(ValueError):p.backing_authorized(c,state)
                p.store_atomic(state.parent/"backing-guard.json",{"boot":"fixture-boot","seen":499,"percent":89})
                p.backing_authorized(c,state)

    def test_health_projection_excludes_storage_paths_and_checks_receipt(self):
        ident="a"*32
        with tempfile.TemporaryDirectory() as path:
            root=Path(path); logs=root/"spool"; logs.mkdir(mode=0o700)
            state=root/"state.json"
            m={"uuid":"fixture-private-disk","target":str(root),"fstype":"ext4"}
            c={"id":ident,"mount":m,"collectorHealth":True}
            with patch.object(p,"usage",return_value=90),patch.object(p,"mount_identity",return_value=m), \
                 patch.object(p,"REPORTS",root/"published"),patch.object(p,"controlled_dir",side_effect=lambda path,mode=0o700:path):
                p.add_event(logs,ident,"runtime-start")
                self.assertEqual(p.cleanup(c,root,logs,state),1)
                p.publish_health(c,root,state,backing=(1000,910))
                dest=p.REPORTS/ident/"collector-health.json"
                view=json.loads(dest.read_bytes())
                self.assertEqual(view["storage"],{"role":"selected","total_bytes":1000,"used_bytes":910})
                self.assertEqual(view["installationRef"],ident)
                self.assertEqual(view["cleanup"],{"receipt":hashlib.sha256((root/"last-cleanup.json").read_bytes()).hexdigest(),
                                                   "removed_files":1})
                self.assertNotIn("fixture-private-disk",dest.read_text())
                self.assertNotIn(str(root),dest.read_text())
                self.assertEqual(dest.stat().st_mode&0o777,0o644)
                p.store_atomic(root/"last-cleanup.json",{"schema":1,"installationId":ident,"volumeUuid":"other-mount",
                   "observedAt":view["observedAt"],"removedCount":1})
                p.publish_health(c,root,state,backing=(1000,910))
                self.assertNotIn("cleanup",json.loads(dest.read_bytes()))

    def test_mount_boot_requires_uuid_and_runtime_locality(self):
        m={"target":"/mnt/fixture","uuid":"fixture-abcd","fstype":"ext4"}
        with patch.object(p,"run",return_value=json.dumps({"filesystems":[{"target":m["target"],"source":"UUID=fixture-abcd","fstype":"ext4","options":"defaults"}]})):
            p.assert_persistent(m)
        with patch.object(p,"run",return_value=json.dumps({"filesystems":[{"target":m["target"],"source":"UUID=wrong","fstype":"ext4","options":"defaults"}]})):
            with self.assertRaises(ValueError):
                p.assert_persistent(m)
        with patch.object(p,"run",return_value=json.dumps([{"flags":["LOOPBACK"],"addr_info":[{"family":"inet","local":"127.0.0.7"}]}])):
            self.assertEqual(p.loopback_publish({"host":33001,"container":8911}),["--publish","127.0.0.7:33001:8911/tcp"])
        with self.assertRaises(ValueError):p.validated_ports(80,99)
        fixture=p.unit_text({"id":"0"*32,"mount":m})
        self.assertIn("RequiresMountsFor=/mnt/fixture",fixture)
        self.assertIn("Restart=always",fixture)
        self.assertIn("WantedBy=multi-user.target",fixture)

    def test_windows_candidate_remains_qualification_only(self):
        script=(BASE/"install-windows.ps1").read_text()
        self.assertIn('"--import"',script)
        self.assertIn("New-ScheduledTaskTrigger -AtStartup",script)
        self.assertIn("-LogonType S4U",script)
        self.assertIn("$v.UniqueId -ne $state.Volume",script)
        self.assertIn('"--backing-pressure"',script)
        self.assertNotRegex(script,r"(?i)\bFormat-Volume\b|\bInitialize-Disk\b|\bClear-Disk\b|\b\s--unregister\b")

if __name__=="__main__":
    unittest.main()
