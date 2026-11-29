"""Safe additive HTTP correlation; no network, COM or payload schema changes."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
import wirehouse_bridge as bridge


class Response:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def read(self, limit): return b'{"status":"applied"}'


class Opener:
    def __init__(self): self.requests = []
    def open(self, request, timeout):
        self.requests.append(request)
        return Response()


class TraceTests(unittest.TestCase):
    def transport(self):
        value = bridge.Transport(SimpleNamespace(base_url="https://example.invalid", source_id="source-1", token="private-key"))
        value.opener = Opener()
        return value

    def test_one_pass_has_same_trace_on_all_http_requests_and_matches_durable_run_id(self):
        transport = self.transport()
        class Worker(bridge.Worker):
            def _run_once(self):
                self.transport.call("/capabilities")
                self.transport.call("/messages", {"unchanged": "business payload"})
                self.transport.call("/outbox/claim", {"limit": 1})
                return {"sent": 1, "received": 0, "duplicates": 0, "rejected": 0}
        worker = Worker(SimpleNamespace(validate=lambda: None), native=object(), transport=transport)
        worker.reporting = True
        worker.run_once()
        requests = transport.opener.requests
        self.assertEqual(len(requests), 4)
        traces = {r.get_header("X-trace-id") for r in requests}
        self.assertEqual(traces, {worker.trace_id})
        self.assertEqual(uuid.UUID(json.loads(requests[-1].data)["runId"]).hex, worker.trace_id)
        self.assertEqual(json.loads(requests[1].data), {"unchanged": "business payload"})
        old = worker.trace_id
        worker.run_once()
        self.assertNotEqual(worker.trace_id, old)

    def test_untrusted_or_header_injecting_trace_values_are_rejected_before_http(self):
        transport = self.transport()
        for invalid in ["", "f" * 31, "f" * 33, "F" * 32, "x" * 32, "f" * 32 + "\r\nAuthorization: bad"]:
            with self.assertRaisesRegex(bridge.BridgeError, "INVALID_EXCHANGE_TRACE_ID"):
                transport.set_trace(invalid)
        self.assertEqual(transport.opener.requests, [])

    def test_native_header_uses_same_generated_run_and_fixed_safe_journal_metadata(self):
        text = (ROOT / "integrations/one-c/src/NativeTransport.bsl").read_text("utf8")
        self.assertIn('TraceId = TraceIdForRun(RunId)', text)
        self.assertIn('Headers.Insert("X-Trace-ID", TraceId)', text)
        run = text.split("Function RunSource(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn("Verify(Config, TraceId, DocumentOptions, Transport)", run)
        for line in run.splitlines():
            if "Request(Config," in line:
                self.assertRegex(line, r"TraceId, (?:Report)?Transport\)")
        save = text.split("Procedure SaveRun(", 1)[1].split("EndProcedure", 1)[0]
        log = next(line for line in save.splitlines() if "WriteLogEvent" in line)
        self.assertIn('"trace_id=" + TraceIdForRun(RunId)', log)
        for forbidden in ["Config", "Token", "Payload", "Error.Description", "HTTPRequest"]:
            self.assertNotIn(forbidden, log)


if __name__ == "__main__": unittest.main()
