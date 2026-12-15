"""R5 console framing regressions using local PTYs; no QEMU or router starts."""
import ast
import contextlib
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest

import pexpect


SOURCE = Path(__file__).with_name("test-r5-monitor-import.py")


def load_transport(source_text=None):
    """Load the actual helpers, excluding guest/server/generator startup."""
    tree = ast.parse(SOURCE.read_text() if source_text is None else source_text,
                     filename=str(SOURCE))
    start = next(index for index, node in enumerate(tree.body)
                 if isinstance(node, ast.Assign)
                 and any(isinstance(target, ast.Name) and target.id == "prompt"
                         for target in node.targets))
    stop = next(index for index in range(start + 1, len(tree.body))
                if isinstance(tree.body[index], ast.Try))
    selected = tree.body[start:stop]
    assert all(isinstance(node, (ast.Assign, ast.FunctionDef)) for node in selected)
    imports = [node for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom))]
    namespace = {"__name__": "r5_transport_under_test", "__file__": str(SOURCE)}
    exec(compile(ast.Module(body=imports + selected, type_ignores=[]), str(SOURCE), "exec"),
         namespace)
    assert "guest" not in namespace and "workspace" not in namespace and "server" not in namespace
    return namespace


# This child only simulates serial bytes. It never evaluates RouterOS programs,
# starts a network server, invokes QEMU, or contacts a device. Its journal stores
# event types, nonce/length metadata and fixture-file digests, never program text.
SERIAL_PEER = r'''
import hashlib
import json
from pathlib import Path
import re
import sys
import time

scenario, event_path, served_path = sys.argv[1:]
prompt = "[admin@Fixture] > "

def emit(value):
    sys.stdout.write(value)
    sys.stdout.flush()

def record(event, **fields):
    with open(event_path, "a", encoding="utf-8") as output:
        output.write(json.dumps({"event": event, **fields}) + "\n")

def pause():
    while sys.stdin.readline():
        record("unexpected-followup")
    raise SystemExit(0)

def complete(marker, result="", after=""):
    record("evaluated-receipt")
    emit(result + "\r\n" + marker + "\r\n" + after + prompt)

emit("PEER-READY\n")
if scenario == "stale-prompt":
    emit("stale startup text\r\n" + prompt)

while True:
    raw = sys.stdin.readline()
    if not raw:
        raise SystemExit(0)
    wire = raw.rstrip("\r\n")
    framing = re.search(r'; :put \("R5-DONE-" \. "([0-9a-f]{24})"\)$', wire)
    nonce = framing.group(1) if framing else None
    marker = "R5-DONE-" + nonce if nonce else "LEGACY-NO-RECEIPT"
    program = wire[:framing.start()] if framing else wire
    kind = "fetch" if "/tool fetch " in program else "import" if program.startswith("/import ") else "remove" if program.startswith("/file remove ") else "command"
    record("received", kind=kind, bytes=len(wire.encode("utf-8")) + 1, nonce=nonce,
           complete_marker_in_input=bool(nonce and marker in wire))

    if scenario.startswith("cr-boundary-"):
        # Replay the observed serial bytes without the local PTY adding CRs.
        # Existing scenarios retain their original terminal behavior.
        import termios
        terminal = termios.tcgetattr(sys.stdout.fileno())
        terminal[1] &= ~termios.OPOST
        termios.tcsetattr(sys.stdout.fileno(), termios.TCSANOW, terminal)
        wrapped = wire.replace(nonce, nonce[:12] + "\r\r\n" + nonce[12:], 1)
        emit(prompt + wrapped + "\r\r\n")
        if scenario == "cr-boundary-echo-only":
            emit("\r" + prompt)
            pause()
        if scenario == "cr-boundary-fragmented":
            emit("ACTUAL-RESULT\r\r\n")
            record("evaluated-receipt")
            for part in ["\r", "\r", marker[:4], marker[4:13], marker[13:], "\r", "\r", "\n", "\r\r\r\x1b[9999B", prompt[:8], prompt[8:]]:
                emit(part)
                time.sleep(0.01)
            continue
        if scenario in {"cr-boundary-oracle", "cr-boundary-one", "cr-boundary-many"}:
            record("evaluated-receipt")
            padding = "\r" * (3 if scenario == "cr-boundary-many" else 1)
            ending = "\n" if scenario == "cr-boundary-one" else "\r\r\n"
            trailing_prompt = prompt if scenario == "cr-boundary-one" else "\r\r\r\x1b[9999B[admin@JOS-R5] > "
            emit("ACTUAL-RESULT" + ending + padding + marker + ending + trailing_prompt)
            continue
        if scenario == "cr-boundary-no-prompt":
            record("evaluated-receipt")
            emit("ACTUAL-RESULT\r\r\n\r" + marker + "\r\r\n")
            pause()
        invalid = {
            "cr-boundary-wrong": "\r" + "R5-DONE-" + ("0" * 24 if nonce != "0" * 24 else "1" * 24),
            "cr-boundary-suffix": "\r" + marker + "-not-the-receipt",
            "cr-boundary-inline": "echo text\r" + marker,
            "cr-boundary-space": "\r " + marker,
            "cr-boundary-tab": "\r\t" + marker,
        }[scenario]
        emit("\r\n" + invalid + "\r\r\n" + prompt)
        pause()

    if scenario.startswith("file-"):
        # RouterOS echoes the entered line before emitting command output. A
        # redraw is not completion, and errors begin on their own output line.
        emit(prompt + wire + "\r\n")
        filename_match = re.search(r"fixture-console-\d{5}\.rsc", program)
        if not filename_match:
            record("unexpected-file-command")
            raise SystemExit(2)
        filename = filename_match.group(0)
        record("file-command", kind=kind, filename=filename)
        if kind == "fetch":
            data = (Path(served_path) / filename).read_bytes()
            record("source-observed", sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
        if scenario == "file-fetch-lost" and kind == "fetch" or scenario == "file-import-lost" and kind == "import":
            emit("\r\nConsole responded, action cancelled\r\nJOS-R5 Login: ")
            pause()
        if scenario == "file-import-timeout" and kind == "import" or scenario == "file-cleanup-timeout" and kind == "remove":
            emit(prompt + wire + "\r\n" + prompt)
            pause()
        if scenario == "file-fetch-error" and kind == "fetch":
            complete(marker, "failure: synthetic-fetch-rejected")
        elif scenario == "file-fetch-unfinished" and kind == "fetch":
            complete(marker, "incomplete")
        elif scenario == "file-import-error" and kind == "import":
            complete(marker, "script error: synthetic-import-rejected")
        elif kind == "fetch":
            complete(marker, "finished")
        elif kind == "import":
            complete(marker, "FILE-RESULT")
        else:
            complete(marker)
        continue

    if scenario in {"stale-prompt", "redraw-prompt", "prompt-in-echo"}:
        emit(prompt + wire + "\r\n" + prompt)
        time.sleep(0.08)
        complete(marker, "ACTUAL-RESULT")
    elif scenario == "fragmented-receipt":
        emit("\x1b[2K" + prompt + wire + "\r\nACTUAL-RESULT\r\n")
        record("evaluated-receipt")
        for part in [marker[:4], marker[4:13], marker[13:], "\r", "\n", prompt[:8], prompt[8:]]:
            emit(part)
            time.sleep(0.01)
    elif scenario == "echo-only":
        emit(prompt + wire + "\r\n" + prompt)
        pause()
    elif scenario == "stale-receipt":
        previous = "0" * 24 if nonce != "0" * 24 else "1" * 24
        emit("R5-DONE-" + previous + "\r\n" + prompt)
        pause()
    elif scenario == "inline-receipt":
        emit("echo text " + marker + "\r\n" + prompt)
        pause()
    elif scenario == "receipt-suffix":
        emit(marker + "-not-the-receipt\r\n" + prompt)
        pause()
    elif scenario == "receipt-no-prompt":
        emit("ACTUAL-RESULT\r\n" + marker + "\r\n")
        pause()
    elif scenario.startswith("lost-"):
        _, position, reason = scenario.split("-", 2)
        if position == "after":
            emit("ACTUAL-RESULT\r\n" + marker + "\r\n")
        lost = {
            "login": "JOS-R5 Login: ",
            "password": "Password: ",
            "crash": "Console has crashed",
            "unresponsive": "Console does not respond",
            "restart": "Restart console (y/n)",
            "cancelled": "Console responded, action cancelled",
        }[reason]
        emit("\r\n" + lost)
        pause()
    elif scenario in {"eof-before", "eof-after"}:
        if scenario == "eof-after":
            emit("ACTUAL-RESULT\r\n" + marker + "\r\n")
        raise SystemExit(0)
    elif scenario == "error-before":
        complete(marker, "failure: synthetic-command-rejected")
    elif scenario == "error-after":
        complete(marker, after="syntax error: synthetic-command-rejected\r\n")
    else:
        complete(marker, "ACTUAL-RESULT")
'''


class TrackedGuest:
    def __init__(self, process):
        self.process = process
        self.sent = []

    @property
    def before(self):
        return self.process.before

    def send(self, value):
        self.sent.append(value)
        return self.process.send(value)

    def expect(self, *args, **kwargs):
        return self.process.expect(*args, **kwargs)


class ConsoleTransportTests(unittest.TestCase):
    # A read-only diagnostic may substitute git-show source to demonstrate that
    # these same assertions reject the old helper. Normal discovery always uses
    # the current neighboring source file.
    source_text = None

    def setUp(self):
        self.api = load_transport(self.source_text)
        temporary = tempfile.TemporaryDirectory(prefix="r5-console-transport-")
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.served = self.directory / "downloads"
        self.served.mkdir()
        self.api["served"] = self.served
        self.events_path = self.directory / "events.jsonl"

    def peer(self, scenario):
        process = pexpect.spawn(sys.executable, [
            "-I", "-u", "-c", SERIAL_PEER, scenario, str(self.events_path), str(self.served)
        ], echo=False, encoding="utf-8", codec_errors="strict", timeout=3)
        process.delaybeforesend = 0
        self.addCleanup(lambda: process.close(force=True))
        process.expect_exact("PEER-READY")
        self.guest = TrackedGuest(process)
        self.api["guest"] = self.guest
        return self.guest

    def events(self):
        return [json.loads(line) for line in self.events_path.read_text().splitlines()]

    def assert_wire(self):
        for wire in self.guest.sent:
            self.assertTrue(wire.endswith("\r"))
            self.assertNotIn("\n", wire)
            self.assertLessEqual(len(wire.encode("utf-8")), 240, "Marker and trailing CR count toward the UART bound")
        received = [event for event in self.events() if event["event"] == "received"]
        self.assertTrue(received)
        self.assertTrue(all(not event["complete_marker_in_input"] for event in received))
        nonces = [event["nonce"] for event in received]
        self.assertEqual(len(nonces), len(set(nonces)), "Every submitted command has a fresh receipt")

    def test_stale_prompt_does_not_complete_current_command(self):
        self.peer("stale-prompt")
        result = self.api["serial_roundtrip"](':put ("fixture-" . "value")', time.monotonic() + 3)
        self.assertIn("ACTUAL-RESULT", result, "A buffered prompt cannot stand in for this command's evaluated response")
        self.assertEqual(len(self.guest.sent), 1)
        self.assert_wire()

    def test_redraw_and_prompt_in_echo_wait_for_evaluated_receipt(self):
        for scenario, line in [("redraw-prompt", ':put ("fixture-" . "value")'),
                               ("prompt-in-echo", ':put "[admin@Echo] >"')]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                result = self.api["serial_roundtrip"](line, time.monotonic() + 3)
                self.assertIn("ACTUAL-RESULT", result)
                self.assertEqual(len(self.guest.sent), 1)
                self.assert_wire()

    def test_receipt_and_prompt_can_arrive_in_fragmented_pty_reads(self):
        self.peer("fragmented-receipt")
        result = self.api["serial_roundtrip"](":put 1", time.monotonic() + 3)
        self.assertIn("ACTUAL-RESULT", result)
        self.assertNotIn("\x1b[", result)
        self.assert_wire()

    def test_routeros_carriage_return_prefixed_receipts_complete(self):
        for scenario in ["cr-boundary-oracle", "cr-boundary-one", "cr-boundary-many"]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                result = self.api["serial_roundtrip"]('/system identity set name=JOS-R5', time.monotonic() + 3)
                self.assertIn("ACTUAL-RESULT", result)
                self.assertNotIn("\x1b[", result)
                self.assertEqual(len(self.guest.sent), 1)
                self.assert_wire()

    def test_carriage_return_prefixed_receipt_can_be_fragmented(self):
        self.peer("cr-boundary-fragmented")
        result = self.api["serial_roundtrip"](":put 1", time.monotonic() + 3)
        self.assertIn("ACTUAL-RESULT", result)
        self.assertNotIn("\x1b[", result)
        self.assertEqual(len(self.guest.sent), 1)
        self.assert_wire()

    def test_carriage_return_padding_does_not_admit_unrelated_or_inline_receipts(self):
        for scenario in ["cr-boundary-wrong", "cr-boundary-suffix", "cr-boundary-inline",
                         "cr-boundary-space", "cr-boundary-tab", "cr-boundary-echo-only"]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaises(pexpect.TIMEOUT):
                    self.api["serial_roundtrip"](":put 1", time.monotonic() + 0.3)
                self.assertEqual(len(self.guest.sent), 1, "Padding cannot authorize replay or recovery")
                self.assert_wire()

    def test_carriage_return_prefixed_receipt_requires_later_prompt(self):
        self.peer("cr-boundary-no-prompt")
        with self.assertRaises(pexpect.TIMEOUT):
            self.api["serial_roundtrip"](":put 1", time.monotonic() + 0.3)
        self.assertEqual(len(self.guest.sent), 1)
        self.assert_wire()

    def test_echo_stale_partial_and_inline_receipts_never_complete(self):
        for scenario in ["echo-only", "stale-receipt", "inline-receipt", "receipt-suffix", "receipt-no-prompt"]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaises(pexpect.TIMEOUT):
                    self.api["serial_roundtrip"](":put 1", time.monotonic() + 0.3)
                self.assertEqual(len(self.guest.sent), 1, "No replay, login or recovery command follows uncertainty")

    def test_console_loss_before_or_after_receipt_fails_without_recovery(self):
        for position in ["before", "after"]:
            for reason in ["login", "password", "crash", "unresponsive", "restart", "cancelled"]:
                with self.subTest(position=position, reason=reason):
                    self.peer("lost-" + position + "-" + reason)
                    with self.assertRaisesRegex(AssertionError, "console session lost"):
                        self.api["serial_roundtrip"](":put 1", time.monotonic() + 3)
                    self.assertEqual(len(self.guest.sent), 1)

    def test_eof_before_or_after_receipt_fails_without_recovery(self):
        for scenario in ["eof-before", "eof-after"]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaisesRegex(AssertionError, "console session lost"):
                    self.api["serial_roundtrip"](":put 1", time.monotonic() + 3)
                self.assertEqual(len(self.guest.sent), 1)

    def test_correlated_receipt_does_not_hide_command_errors(self):
        for scenario in ["error-before", "error-after"]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaisesRegex(AssertionError, "synthetic-command-rejected"):
                    self.api["command"](":put 1", timeout=3)
                self.assertEqual(len(self.guest.sent), 1)

    def test_wire_budget_includes_nonce_terminator_and_utf8(self):
        frame = self.api["serial_frame"]
        fits = self.api["serial_fits"]
        overhead = len(frame("", "0" * 24)[0].encode("utf-8")) + 1
        budget = 240 - overhead
        self.assertGreater(budget, 0)
        self.assertTrue(fits("x" * budget))
        self.assertFalse(fits("x" * (budget + 1)))
        self.assertTrue(fits("é" * (budget // 2)))
        self.assertFalse(fits("é" * (budget // 2 + 1)))
        self.assertFalse(fits(":put 1\n:put 2"))
        self.assertFalse(fits(":put 1\r:put 2"))
        self.peer("normal")
        self.api["serial_roundtrip"]("x" * budget, time.monotonic() + 3)
        self.assertEqual(len(self.guest.sent[0].encode("utf-8")), 240)
        for invalid in ["x" * (budget + 1), "é" * (budget // 2 + 1), ":put 1\n:put 2"]:
            with self.subTest(invalid_bytes=len(invalid.encode())):
                with self.assertRaises(AssertionError):
                    self.api["serial_roundtrip"](invalid, time.monotonic() + 3)
                self.assertEqual(len(self.guest.sent), 1)
        self.assert_wire()

    def test_file_transport_preserves_source_and_never_pastes_it(self):
        self.peer("file-normal")
        program = ':global fixtureValue "' + ("éবাংলা" * 80) + '";\n:put $fixtureValue'
        result = self.api["command"](program, timeout=3)
        self.assertIn("FILE-RESULT", result)
        received = [event for event in self.events() if event["event"] == "received"]
        self.assertEqual([event["kind"] for event in received], ["fetch", "import", "remove"])
        source = next(event for event in self.events() if event["event"] == "source-observed")
        self.assertEqual(source["sha256"], hashlib.sha256((program + "\n").encode("utf-8")).hexdigest())
        self.assertEqual(source["bytes"], len((program + "\n").encode("utf-8")))
        self.assertTrue(all("fixtureValue" not in wire and "éবাংলা" not in wire for wire in self.guest.sent))
        self.assertEqual(list(self.served.iterdir()), [])
        self.assertEqual(self.api["serial_file_count"], 1)
        self.assert_wire()

    def test_marker_overhead_routes_previously_short_program_to_file(self):
        self.peer("file-normal")
        program = ':put "' + "x" * 210 + '"'
        self.assertLessEqual(len(program.encode()), 240)
        self.assertFalse(self.api["serial_fits"](program))
        self.assertIn("FILE-RESULT", self.api["command"](program, timeout=3))
        self.assertEqual(self.api["serial_file_count"], 1)
        self.assertEqual(list(self.served.iterdir()), [])
        self.assert_wire()

    def test_lost_or_incomplete_fetch_import_never_sends_followup(self):
        program = ':put "' + "x" * 300 + '"'
        for scenario, expected in [("file-fetch-lost", ["fetch"]), ("file-import-lost", ["fetch", "import"]),
                                   ("file-import-timeout", ["fetch", "import"])]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaises((AssertionError, pexpect.TIMEOUT)):
                    self.api["command"](program, timeout=0.4 if scenario.endswith("timeout") else 3)
                received = [event for event in self.events() if event["event"] == "received"]
                self.assertEqual([event["kind"] for event in received][-len(expected):], expected)
                self.assertEqual(len(self.guest.sent), len(expected), "Unknown console state cannot authorize cleanup")
                self.assertEqual(list(self.served.iterdir()), [])

    def test_known_command_failure_keeps_errors_and_safe_cleanup(self):
        program = ':put "' + "x" * 300 + '"'
        for scenario, expected in [("file-fetch-error", ["fetch", "remove"]),
                                   ("file-fetch-unfinished", ["fetch", "remove"]),
                                   ("file-import-error", ["fetch", "import", "remove"])]:
            with self.subTest(scenario=scenario):
                self.peer(scenario)
                with self.assertRaises(AssertionError):
                    self.api["command"](program, timeout=3)
                received = [event for event in self.events() if event["event"] == "received"]
                self.assertEqual([event["kind"] for event in received][-len(expected):], expected)
                self.assertEqual(len(self.guest.sent), len(expected))
                self.assertEqual(list(self.served.iterdir()), [])

    def test_cleanup_timeout_fails_completed_import_and_unlinks_local_source(self):
        self.peer("file-cleanup-timeout")
        with self.assertRaises(pexpect.TIMEOUT):
            self.api["command"](':put "' + "x" * 300 + '"', timeout=0.4)
        self.assertEqual(len(self.guest.sent), 3)
        self.assertEqual(list(self.served.iterdir()), [])

    def test_deadline_is_recomputed_after_send_and_shared_between_waits(self):
        clock = SimpleNamespace(now=100.0)

        class ClockGuest:
            before = ""

            def __init__(self, send_cost):
                self.send_cost = send_cost
                self.sent = []
                self.timeouts = []

            def send(self, wire):
                self.sent.append(wire)
                clock.now += self.send_cost

            def expect(self, _patterns, timeout):
                self.timeouts.append(timeout)
                clock.now += 2
                return 0

        self.api["time"] = SimpleNamespace(monotonic=lambda: clock.now)
        guest = ClockGuest(3)
        self.api["guest"] = guest
        self.api["serial_roundtrip"](":put 1", 110)
        self.assertEqual(guest.timeouts, [7, 5])
        clock.now = 100
        expired = ClockGuest(11)
        self.api["guest"] = expired
        with self.assertRaises(pexpect.TIMEOUT):
            self.api["serial_roundtrip"](":put 1", 110)
        self.assertEqual(len(expired.sent), 1)
        self.assertEqual(expired.timeouts, [], "Sending cannot start a fresh timeout budget")
        expired.sent.clear()
        with self.assertRaises(pexpect.TIMEOUT):
            self.api["serial_roundtrip"](":put 1", clock.now)
        self.assertEqual(expired.sent, [])

    def test_file_fetch_import_and_cleanup_share_original_deadline(self):
        clock = SimpleNamespace(now=100.0)
        calls = []
        self.api["time"] = SimpleNamespace(monotonic=lambda: clock.now)

        def roundtrip(line, deadline):
            calls.append((line, deadline))
            clock.now += 2
            if "/tool fetch" in line:
                return "finished"
            return "FILE-RESULT"

        self.api["serial_roundtrip"] = roundtrip
        self.assertIn("FILE-RESULT", self.api["execute_console"]("x" * 300, timeout=9))
        self.assertEqual([deadline for _, deadline in calls], [109, 109, 109])
        self.assertEqual(list(self.served.iterdir()), [])

    def test_cleanup_failure_does_not_replace_an_earlier_fetch_failure(self):
        calls = []

        def roundtrip(line, _deadline):
            calls.append(line)
            if "/tool fetch" in line:
                return "failure: original-fetch-error"
            raise pexpect.TIMEOUT("synthetic cleanup timeout")

        self.api["serial_roundtrip"] = roundtrip
        with contextlib.redirect_stderr(io.StringIO()) as warning:
            with self.assertRaisesRegex(AssertionError, "original-fetch-error"):
                self.api["command"]("x" * 300, timeout=9)
        self.assertIn("Fixture-only file cleanup unavailable", warning.getvalue())
        self.assertEqual(len(calls), 2)
        self.assertNotIn("/import", calls[1])
        self.assertEqual(list(self.served.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
