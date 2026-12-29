"""Disposable CHR receipt/overlap diagnostic; never imported by release QA."""
import ast
import http.server
from pathlib import Path
import re
import secrets
import sys
import threading
import time

import pexpect

root = Path.cwd()
source = root / "scripts/test-r5-monitor-import.py"
frozen = source.read_text()
names = {"serial_frame", "serial_fits", "serial_roundtrip"}
syntax = ast.parse(frozen)
helper_nodes = [node for node in syntax.body if isinstance(node, ast.FunctionDef) and node.name in names]
assert len(helper_nodes) == len(names)
exec(compile(ast.Module(body=helper_nodes, type_ignores=[]), str(source), "exec"))
maximum_serial_bytes = 240
observed_serial_bytes = 0
prompt = r"\[admin@[^\]\r\n]+\]\s*>"
console_lost = re.compile(r"(?i)(?:\bLogin:|\bPassword:|Console has crashed|Console does not respond|Restart console\s*\(|Console responded, action cancelled)")
ansi = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
held = threading.Event()
release = threading.Event()
lock = threading.Lock()
polls = 0
fixture_program = b""

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global polls
        if self.path == "/fixture.rsc":
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(fixture_program)))
            self.end_headers()
            self.wfile.write(fixture_program)
            return
        if self.path != "/fixture-poll":
            self.send_error(404)
            return
        with lock:
            polls += 1
            first = polls == 1
        if first:
            held.set()
            if not release.wait(20):
                self.send_error(500)
                return
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"ok")

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()

def command(line, timeout=90):
    assert serial_fits(line), line
    return serial_roundtrip(line, time.monotonic()+timeout)

def probe(line):
    start = time.monotonic()
    try:
        output = command(line, 10)
        print("RECEIPT present", round(time.monotonic()-start, 3), repr(output[-300:]), flush=True)
        return True
    except pexpect.TIMEOUT:
        before = guest.before or ""
        print("RECEIPT absent", round(time.monotonic()-start, 3), repr(before[-300:]), flush=True)
        # A generic prompt is diagnostic evidence only, not a pass. This is a
        # disposable probe, not release QA; establish a fresh nonce receipt
        # before issuing more commands, never replay the timed-out invocation.
        if not re.search(prompt, before):
            raise
        return False

guest = pexpect.spawn("qemu-system-x86_64", [
    "-accel", "tcg", "-m", "512", "-cpu", "max",
    "-drive", f"file={sys.argv[1]},format=raw,if=ide,snapshot=on",
    "-netdev", f"user,id=fixture,restrict=on,guestfwd=tcp:10.0.2.100:80-cmd:/usr/bin/nc 127.0.0.1 {server.server_port}",
    "-device", "e1000,netdev=fixture", "-display", "none", "-monitor", "none",
    "-serial", "stdio", "-no-reboot"
], echo=False, encoding="utf-8", codec_errors="replace", timeout=90)
try:
    guest.expect(r"(?i)login:", timeout=240)
    guest.send("admin+ct\r")
    guest.expect(r"(?i)password:")
    guest.send("\r")
    password = secrets.token_urlsafe(16)
    for _ in range(10):
        step = guest.expect([prompt, r"(?i)\[y/n\]", r"(?i)(?:new|repeat)[^\r\n]*password\s*[:>]", r"(?i)press enter"])
        if step == 0:
            break
        guest.send(("n" if step == 1 else password if step == 2 else "")+"\r")
    else:
        raise RuntimeError("initial setup incomplete")
    guest.send(':put ("R5-LAB-" . "READY")\r')
    guest.expect_exact("R5-LAB-READY")
    guest.expect(prompt)
    assert "7.24.5" in command(":put [/system resource get version]")
    command("/system identity set name=R5-DIAG")
    command("/ip address add address=10.0.2.19/24 interface=ether1")
    command('/system script add name=fixture-normal policy=ftp,read,test source={:put "NORMAL-BODY"}')
    command('/system script add name=fixture-early policy=ftp,read,test source={:return ""}')
    assert probe("/system script run fixture-normal")
    early = probe("/system script run fixture-early")
    assert "FRESH-CONSOLE" in command(':put ("FRESH-" . "CONSOLE")')
    print("EARLY_RETURN_RECEIPT", early, flush=True)
    guard = ':if ([:len [/system script job find where script="jos-erp-router-agent"]] > 1) do={ :return "" }'
    product = (root/"app/lib/mikrotik-router-agent-installer.ts").read_text()
    assert guard in product
    # Exact production guard and fixture-only counters, not full product source.
    fixture_program = ('/system script add name=jos-erp-router-agent policy=ftp,read,test source={'+guard+'; /tool fetch url=http://10.0.2.100/fixture-poll output=none}\n').encode()
    assert "finished" in command(':put ([/tool fetch url=http://10.0.2.100/fixture.rsc dst-path=fixture.rsc as-value]->"status")')
    command("/import file-name=fixture.rsc")
    command(':execute { /system script run jos-erp-router-agent }')
    assert held.wait(360)
    try:
        overlap = probe("/system script run jos-erp-router-agent")
        with lock:
            count = polls
        print("OVERLAP_RECEIPT", overlap, "HTTP_COUNT", count, flush=True)
        assert count == 1, "competing invocation sent extra fixture HTTP request"
        # Exact count remains one while first request is held; independently
        # verify only the held script job remains, with an evaluated fresh nonce.
        result = command(':put ("fixture-jobs=" . [:len [/system script job find where script="jos-erp-router-agent"]])', 5)
        assert "fixture-jobs=1" in result, repr(result)
    finally:
        release.set()
    for i in range(40):
        result = command(':put ("fixture-jobs=" . [:len [/system script job find where script="jos-erp-router-agent"]])')
        if "fixture-jobs=0" in result:
            break
        time.sleep(.25)
    else:
        raise AssertionError("fixture job did not finish")
    with lock:
        assert polls == 1, "unexpected second HTTP request"
    print("DIAGNOSTIC COMPLETE: overlap HTTP and cleanup assertions pass; not full frozen QA", flush=True)
finally:
    release.set()
    guest.close(force=True)
    server.shutdown()
