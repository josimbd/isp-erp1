"""Pure and temporary-directory tests: no real Nginx, networks or systemd."""
from contextlib import contextmanager
from importlib.util import module_from_spec, spec_from_file_location
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch


src = Path(__file__).resolve().parent / "mikrotik" / "collector-node.py"
spec = spec_from_file_location("node", src)
node = module_from_spec(spec)
spec.loader.exec_module(node)


def fixture():
    return {
        "listen_ip": "192.0.2.10", "port": 18443, "server_name": "proxy-fixture.example.com",
        "certificate": "/etc/proxy-fixture/cert.pem", "certificate_key": "/etc/proxy-fixture/key.pem",
        "ca_bundle": "/etc/ssl/certs/ca-certificates.crt", "token": "3" * 64,
        "gateways": {
            "bkash": {"upstream_host": "bkash-fixture.example.com",
                      "routes": [{"path": "/checkout/create", "method": "POST"}],
                      "headers": ["Authorization", "X-App-Key", "Content-Type"]},
            "nagad": {"upstream_host": "nagad-fixture.example.com",
                      "routes": [{"path": "/payment/status/:id", "method": "GET"}],
                      "headers": ["X-KM-API-Version"]},
        },
    }


@contextmanager
def nginx_fixture():
    with TemporaryDirectory() as d:
        root = Path(d)
        available, enabled = root / "sites-available", root / "sites-enabled"
        available.mkdir()
        enabled.mkdir()
        (available / "existing").write_text("unrelated site")
        (enabled / "existing").symlink_to(available / "existing")
        st = Path.lstat

        def temporary_root_ownership(p):
            source = st(p)
            if p == root or root in p.parents:
                return SimpleNamespace(st_uid=0, st_mode=source.st_mode, st_size=source.st_size)
            return source

        with patch.object(Path, "lstat", temporary_root_ownership):
            yield root, available / node.PROXY_FILE, enabled / node.PROXY_FILE
        if not (enabled / "existing").is_symlink() or (available / "existing").read_text() != "unrelated site":
            raise AssertionError("Unrelated vhost changed")


def mock_nginx(link, *, include=True, warn=False, reload_failure=False):
    calls = []
    def run(argv, *, timeout):
        calls.append(argv)
        if argv == [node.NGINX, "-T"]:
            return SimpleNamespace(returncode=0, stdout=f"# configuration file {link}:\n" if include else "",
                                   stderr="[warn] conflicting server name" if warn else "")
        if argv != [node.SYSTEMCTL, "reload", "nginx.service"]:
            raise AssertionError("Unexpected command")
        return SimpleNamespace(returncode=1 if reload_failure and len(calls) == 2 else 0)
    return run,calls


class ProxyInstallerTests(unittest.TestCase):
    def test_strict_render_and_temporary_only(self):
        text=node.payment_proxy_config(fixture())
        self.assertIn('ssl_verify on;',text)
        self.assertIn('location ~ "^/nagad/payment/status/[A-Za-z0-9_-]{1,128}$" {',text)
        self.assertIn('if ($request_uri !~ "^/bkash/checkout/create$")',text)
        self.assertIn('proxy_pass https://bkash-fixture.example.com;',text)
        self.assertIn('proxy_pass_request_headers off;',text)
        self.assertNotIn('proxy_set_header X-Proxy-Secret',text)
        self.assertIn('proxy_next_upstream off;',text)
        self.assertIn("""return 200 '{"ready":true}';""",text)
        self.assertNotIn("outboundIp",text)
        self.assertIn('access_log off;',text)
        self.assertIn('location / { return 404; }',text)

    def test_canary_is_external_authenticated_and_source_bound(self):
        cfg=fixture()
        cfg["egress"]={"host":"probe-fixture.example.com","path":"/observed", "source_ip":"192.0.2.10"}
        text=node.payment_proxy_config(cfg)
        self.assertIn("location = /_jupiter/payment-proxy/egress", text)
        self.assertIn("proxy_pass https://probe-fixture.example.com/observed;", text)
        self.assertEqual(text.count("proxy_bind 192.0.2.10;"),3,"canary and routes share local source")
        self.assertNotIn("outboundIp",text)
        for k,v in [("path","/a?url=x"),("host",cfg["server_name"]),("source_ip","0.0.0.0")]:
            with self.subTest(k=k), self.assertRaises(ValueError):
                node.payment_proxy_config({**cfg,"egress":{**cfg["egress"],k:v}})

    def test_reject_unsafe_configuration(self):
        for key,value in [("certificate","/etc/nginx/x;"),("certificate","/etc/../tmp/key"),
                          ("listen_ip","0.0.0.0"), ("port","443"), ("server_name","proxy localhost"),
                          ("token","plaintext")]:
            with self.subTest(key=key,value=value), self.assertRaises(ValueError):
                node.payment_proxy_config({**fixture(),key:value})
        for route in ["/a/../b","//x","/a/%2f","/a/:id/b","/a/evil;","/a/.","/"]:
            bad=fixture()
            bad["gateways"]["nagad"]["routes"][0]["path"]=route
            with self.subTest(path=route), self.assertRaises(ValueError):
                node.payment_proxy_config(bad)
        bad=fixture()
        bad["gateways"]["bkash"]["upstream_host"]="169.254.169.254"
        with self.assertRaises(ValueError):
            node.payment_proxy_config(bad)
        bad=fixture()
        bad["gateways"]["bkash"]["headers"].append("X-Proxy-Secret")
        with self.assertRaises(ValueError):
            node.payment_proxy_config(bad)
        bad=fixture()
        bad["gateways"]["nagad"]["routes"].append({"method":"POST","path":"/payment/status/alias"})
        with self.assertRaises(ValueError):
            node.payment_proxy_config(bad)

    def test_install_check_reload_and_restore(self):
        cfg=fixture()
        with nginx_fixture() as (root,site,link):
            calls_free=[]
            run,calls=mock_nginx(link)
            node.apply_payment_proxy(cfg,root,run,require_free=lambda c:calls_free.append(c["port"]),verify_listener=lambda c:calls_free.append(node.payment_proxy_revision(c)))
            self.assertEqual(calls_free,[cfg["port"],node.payment_proxy_revision(cfg)])
            self.assertEqual(os.readlink(link),str(site))
            self.assertEqual(site.stat().st_mode&0o777,0o600)
            self.assertEqual(calls,[[node.NGINX,"-T"],[node.SYSTEMCTL,"reload","nginx.service"]])
            old=site.read_bytes()
            run,calls=mock_nginx(link,reload_failure=True)
            with self.assertRaises(ValueError):
                node.apply_payment_proxy({**cfg,"token":"4"*64},root,run,require_free=lambda _:None)
            self.assertEqual(site.read_bytes(),old)
            self.assertEqual(len(calls),3)
            self.assertEqual(os.readlink(link),str(site))
            run,calls=mock_nginx(link)
            def stale_listener(_):
                raise ValueError("old vhost still served")
            with self.assertRaisesRegex(ValueError,"old vhost"):
                node.apply_payment_proxy({**cfg,"token":"5"*64},root,run,require_free=lambda _:None,verify_listener=stale_listener)
            self.assertEqual(site.read_bytes(),old)
            self.assertEqual(len(calls),3)

    def test_reject_unmanaged_collision_or_bad_nginx_before_reload(self):
        cfg=fixture()
        with nginx_fixture() as (root,site,link):
            site.write_text("external")
            with self.assertRaises(ValueError):
                node.apply_payment_proxy(cfg,root,require_free=lambda _:None)
            self.assertEqual(site.read_text(),"external")
            site.unlink()
            link.symlink_to(root/"other")
            with self.assertRaises(ValueError):
                node.apply_payment_proxy(cfg,root,require_free=lambda _:None)
            self.assertTrue(link.is_symlink())
            link.unlink()
            run,calls=mock_nginx(link)
            with self.assertRaises(OSError):
                node.apply_payment_proxy(cfg,root,run,require_free=lambda _:(_ for _ in ()).throw(OSError("busy")))
            self.assertEqual(calls,[])
            for include,warn in [(False,False),(True,True)]:
                run,calls=mock_nginx(link,include=include,warn=warn)
                with self.assertRaises(ValueError):
                    node.apply_payment_proxy(cfg,root,run,require_free=lambda _:None)
                self.assertFalse(site.exists())
                self.assertFalse(os.path.lexists(link))
                self.assertEqual(calls,[[node.NGINX,"-T"]])

    def test_typed_job_only_reaches_single_systemd_unit(self):
        cfg={}
        answer=SimpleNamespace(returncode=0)
        with patch.object(node,"available",return_value=[node.PAYMENT_PROXY_OP]), patch.object(node,"command",return_value=answer) as run:
            result = node.execute({"operation":node.PAYMENT_PROXY_OP,"target":"payment-proxy","argv":["not-executed"]},cfg,None)
            self.assertTrue(result[0])
            run.assert_called_once_with([node.SYSTEMCTL,"--no-ask-password","start",node.PAYMENT_PROXY_UNIT],timeout=55)
            with self.assertRaises(ValueError):
                node.execute({"operation":node.PAYMENT_PROXY_OP,"target":"another.service"},cfg,None)
        self.assertIn(node.PAYMENT_PROXY_UNIT+'": ["start"]',node.rules())


if __name__=="__main__":
    unittest.main()
