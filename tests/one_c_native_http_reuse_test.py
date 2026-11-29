"""Execute the narrow BSL retry branch with deterministic platform doubles.

The fail-closed translator below supports only the syntax used by PerformRequest;
it executes the checked-in branch rather than a second handwritten retry policy.
This is not a 1C compiler, TCP test or native acceptance claim.
"""
import importlib.util
from pathlib import Path
import re
import sys
import tempfile
from types import SimpleNamespace
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "integrations/one-c/src"


def function(name, source):
    return re.search(r"Function " + name + r"\([^\n]*\)[^\n]*\n(.*?)\nEndFunction", source, re.S).group(1)


def expression(text):
    text = re.sub(r"\bUndefined\b", "None", text)
    text = re.sub(r"\b(And|Or|Not|True|False)\b", lambda m: {"And": "and", "Or": "or", "Not": "not", "True": "True", "False": "False"}[m[0]], text)
    text = re.sub(r"(?<![<>=!])=(?!=)", "==", text)
    ternary = re.fullmatch(r"\?\((\w+), (\d+), (\d+)\)", text)
    return f"({ternary[2]} if {ternary[1]} else {ternary[3]})" if ternary else text


def compile_retry(source, now):
    raw = function("PerformRequest", source)
    statements = []
    continuation = ""
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("//"):
            continue
        continuation += (" " if continuation else "") + line
        if line.endswith((";", "Do", "Try", "Except")):
            statements.append(continuation)
            continuation = ""
    if continuation:
        raise AssertionError("Unsupported unfinished BSL statement")
    compiled = ["def actual(Connection, HTTPRequest, Data, Suffix, Deadline):"]
    indent = 1
    for statement in statements:
        if statement == "EndTry;" or statement == "EndDo;":
            indent -= 1
            continue
        if statement == "Try":
            translated = "try:"
        elif statement == "Except":
            indent -= 1
            translated = "except Exception:"
        elif re.fullmatch(r"For Attempt = 1 To Attempts Do", statement):
            translated = "for Attempt in range(1, Attempts + 1):"
        elif statement.startswith("If ") and statement.endswith(" EndIf;"):
            condition, branches = statement[3:-7].split(" Then ", 1)
            actions = branches.split(" Else ")
            compiled.append("    " * indent + "if " + expression(condition) + ":")
            for index, action in enumerate(actions):
                if index:
                    compiled.append("    " * indent + "else:")
                action = action.rstrip(";")
                if action.startswith("Return "):
                    action = "return " + expression(action[7:])
                elif re.fullmatch(r'Raise "[A-Z_]+"', action):
                    action = "raise RuntimeError(" + action[6:] + ")"
                else:
                    raise AssertionError("Unsupported inline BSL: " + action)
                compiled.append("    " * (indent + 1) + action)
            continue
        elif re.fullmatch(r"\w+ = .*;", statement):
            name, value = statement[:-1].split(" = ", 1)
            translated = name + " = " + expression(value)
        else:
            raise AssertionError("Unsupported BSL: " + statement)
        compiled.append("    " * indent + translated)
        if translated.endswith(":"):
            indent += 1
    if indent != 1:
        raise AssertionError("Unbalanced BSL branch")
    scope = {"CurrentDate": now, "ErrorInfo": lambda: sys.exc_info()[1], "ErrorCategory": SimpleNamespace(NetworkError="network")}
    exec(compile("\n".join(compiled), "<checked-in PerformRequest BSL>", "exec"), scope)
    return scope["actual"]


class PlatformFailure(Exception):
    def __init__(self, network=True):
        self.network = network
        self.category_checks = []

    def IsErrorOfCategory(self, category, include_causes):
        self.category_checks.append((category, include_causes))
        return self.network


class Connection:
    def __init__(self, outcomes, on_failure=lambda: None):
        self.outcomes = iter(outcomes)
        self.calls = []
        self.on_failure = on_failure

    def invoke(self, method, request):
        self.calls.append((method, request))
        outcome = next(self.outcomes)
        if isinstance(outcome, Exception):
            self.on_failure()
            raise outcome
        return outcome

    def Get(self, request):
        return self.invoke("GET", request)

    def Post(self, request):
        return self.invoke("POST", request)


class NativeHTTPReuseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = (SOURCE / "NativeTransport.bsl").read_text("utf-8-sig")

    def test_capabilities_network_failure_reuses_the_same_object_and_request_once(self):
        failure, response, request = PlatformFailure(), object(), object()
        connection = Connection([failure, response])
        result = compile_retry(self.source, lambda: 0)(connection, request, None, "/capabilities", 60)
        self.assertIs(result, response)
        self.assertEqual(connection.calls, [("GET", request), ("GET", request)])
        self.assertEqual(failure.category_checks, [("network", True)])

    def test_capabilities_second_network_failure_stops_after_two_attempts(self):
        connection = Connection([PlatformFailure(), PlatformFailure(), object()])
        with self.assertRaisesRegex(RuntimeError, "^CRM_UNAVAILABLE$"):
            compile_retry(self.source, lambda: 0)(connection, object(), None, "/capabilities", 60)
        self.assertEqual(len(connection.calls), 2)

    def test_non_network_exception_and_non_capabilities_get_never_retry(self):
        for suffix, failure in [("/capabilities", PlatformFailure(False)), ("/health", PlatformFailure()), ("/messages", PlatformFailure())]:
            with self.subTest(suffix=suffix, network=failure.network):
                connection = Connection([failure, object()])
                with self.assertRaisesRegex(RuntimeError, "^CRM_UNAVAILABLE$"):
                    compile_retry(self.source, lambda: 0)(connection, object(), None, suffix, 60)
                self.assertEqual(len(connection.calls), 1)

    def test_every_post_including_claim_ack_reports_and_capabilities_is_single_attempt(self):
        for suffix in ["/messages", "/outbox/claim", "/outbox/message-id/ack", "/documents", "/reconciliation", "/runs", "/capabilities"]:
            with self.subTest(suffix=suffix):
                request, connection = object(), Connection([PlatformFailure(), object()])
                with self.assertRaisesRegex(RuntimeError, "^CRM_UNAVAILABLE$"):
                    compile_retry(self.source, lambda: 0)(connection, request, {}, suffix, 60)
                self.assertEqual(connection.calls, [("POST", request)])

    def test_http_error_response_is_returned_once_for_existing_response_guards(self):
        for status in [301, 401, 403, 409, 429, 500, 503]:
            with self.subTest(status=status):
                response = SimpleNamespace(StatusCode=status)
                connection = Connection([response, object()])
                self.assertIs(compile_retry(self.source, lambda: 0)(connection, object(), None, "/capabilities", 60), response)
                self.assertEqual(len(connection.calls), 1)
        request = function("Request", self.source)
        self.assertLess(request.index("PerformRequest("), request.index("Response.StatusCode"))
        self.assertLess(request.index("Response.StatusCode"), request.index("JSONDecode(Body)"))
        self.assertNotIn("Verify(", function("PerformRequest", self.source))

    def test_deadline_prevents_first_attempt_and_retry_without_full_timeout_budget(self):
        connection = Connection([object()])
        with self.assertRaisesRegex(RuntimeError, "^EXCHANGE_DEADLINE_REACHED$"):
            compile_retry(self.source, lambda: 60)(connection, object(), None, "/capabilities", 60)
        self.assertEqual(connection.calls, [])
        for after_failure in [45, 46, 59, 60]:
            with self.subTest(after_failure=after_failure):
                clock = [0]
                connection = Connection([PlatformFailure(), object()], lambda: clock.__setitem__(0, after_failure))
                with self.assertRaisesRegex(RuntimeError, "^CRM_UNAVAILABLE$"):
                    compile_retry(self.source, lambda: clock[0])(connection, object(), None, "/capabilities", 60)
                self.assertEqual(len(connection.calls), 1)

    def test_context_is_ephemeral_source_bound_and_every_request_keeps_it(self):
        run, request = function("RunSource", self.source), function("Request", self.source)
        self.assertEqual(run.count("Transport = NewTransportContext("), 2)
        self.assertLess(run.index("Deadline = StartedAt + 60"), run.index("NewTransportContext("))
        self.assertLess(run.index("NewTransportContext("), run.index("Verify("))
        self.assertNotRegex(self.source, r"(?im)^\s*Var ")
        context = function("NewTransportContext", self.source)
        self.assertNotIn("Token", context)
        self.assertIn("Deadline, Undefined)", context)
        for field, expected in [("sourceId", "Config.SourceId"), ("environment", "Config.Environment"), ("host", "Config.Host"), ("port", "Config.Port"), ("secure", "Config.Secure"), ("traceId", "TraceId")]:
            self.assertIn(f"Transport.{field} <> {expected}", request)
        self.assertIn("If Transport.connection = Undefined Then Transport.connection = OpenConnection(Config)", request)
        self.assertEqual(self.source.count("New HTTPConnection("), 1)
        self.assertEqual(self.source.count("OpenConnection(Config)"), 2)  # declaration plus lazy construction
        for line in self.source.splitlines():
            if "Request(Config," in line and not line.startswith("Function Request("):
                self.assertRegex(line, r"TraceId, (?:Report)?Transport\)")
        self.assertLess(request.index("TransactionActive()"), request.index("WH_TransportSecrets.LoadToken"))
        self.assertLess(request.index("INVALID_EXCHANGE_CONTEXT"), request.index("WH_TransportSecrets.LoadToken"))
        self.assertIn('Headers.Insert("X-Trace-ID", TraceId)', request)
        self.assertIn('New OpenSSLSecureConnection(, New OSCertificationAuthorityCertificates)', function("OpenConnection", self.source))
        self.assertIn('Config.Port,,,,15,SecureConnection', function("OpenConnection", self.source))

    def test_reporting_gets_a_separate_budget_but_the_same_connection_after_native_journal(self):
        run = function("RunSource", self.source)
        self.assertLess(run.index("SaveRun(RunId"), run.index("ReportTransport = NewTransportContext("))
        self.assertIn("ReportTransport = NewTransportContext(Config, TraceId, CurrentDate() + 15)", run)
        self.assertIn("ReportTransport.connection = Transport.connection", run)
        self.assertEqual(run.count("ReportTransport); Except EndTry"), 1)
        self.assertNotIn("Transport.deadline =", run)
        self.assertIn("ReleaseLease(RunId)", run)

    def test_cfe_metadata_and_adapter_info_patch_version_agree_without_schema_change(self):
        spec = importlib.util.spec_from_file_location("reuse_builder", ROOT / "scripts/build-one-c.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        self.assertEqual(builder.VERSION, "0.4.1")
        self.assertIn('"0.4.1", 1, True', (SOURCE / "NativeProfiles.bsl").read_text("utf-8-sig"))
        ns = {"m": "http://v8.1c.ru/8.3/MDClasses"}
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            builder.generate(output, native_transport=True)
            config = ET.parse(output / "Configuration.xml")
            self.assertEqual(config.find("m:Configuration/m:Properties/m:Version", ns).text, "0.4.1")
            self.assertEqual(len(list((output / "InformationRegisters").glob("*.xml"))), 19)
            self.assertEqual(config.find("m:Configuration", ns).attrib["uuid"], builder.uid("Configuration"))


if __name__ == "__main__":
    unittest.main()
