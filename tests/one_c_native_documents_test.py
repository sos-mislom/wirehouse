import base64
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("native_docs_acceptance_test", ROOT / "scripts/rental-demo/accept-native-documents.py")
MODULE = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)
SOURCE = "5cb7800b-f1d3-412d-9adc-94a064339730"
DOC = "ad4dbf65-6c3b-4a79-9eee-b1cedba8b790"
FILE = "bfb0000e-1d33-4e10-aa30-ef185b4694d7"


class FakeNative:
    def __init__(self):
        self.pending = True; self.confirms = []
        self.content = b"%PDF-1.4\n% unit-test transport double\n" + b"x" * 256 + b"\n%%EOF\n"
        self.body = {"externalId": "meter_reading_act:" + DOC, "version": 1, "mimeType": "application/pdf", "contentBase64": base64.b64encode(self.content).decode()}
        self.sha = hashlib.sha256(self.content).hexdigest()
    def PrepareNativePrint(self, *_): return json.dumps(self.body)
    def ClaimNativePrint(self, *_): return json.dumps({"body": self.body, "sha256": self.sha, "sizeBytes": len(self.content)} if self.pending else None)
    def ConfirmNativePrint(self, _source, _environment, receipt): self.confirms.append(json.loads(receipt)); self.pending = False


class FakeTransport:
    def __init__(self, module, fail=None):
        self.config = SimpleNamespace(environment="test", source_id=SOURCE)
        self.module, self.fail, self.calls = module, fail, []
    def call(self, suffix, body):
        self.calls.append((suffix, copy.deepcopy(body)))
        if self.fail == "timeout": raise TimeoutError("unknown transport outcome")
        return {"duplicate": len(self.calls) > 1, "item": {"id": FILE, "source": "one_c", "sourceId": SOURCE, "sourceExternalId": body["externalId"], "sourceVersion": body["version"], "sha256": "f" * 64 if self.fail == "sha" else self.module.sha, "sizeBytes": len(self.module.content), "mimeType": "application/pdf"}}


def app(module):
    return SimpleNamespace(Metadata=SimpleNamespace(Name="АрендаИУправлениеНедвижимостью", Vendor='Фирма "ЭЛИАС"', Version="3.0.211.21/3.3.3.354"), WH_Exchange=module)


class NativeDocumentBoundaryTests(unittest.TestCase):
    def test_explicit_lost_ack_replays_exact_body_then_confirms_only_verified_receipt(self):
        module = FakeNative(); transport = FakeTransport(module)
        with tempfile.TemporaryDirectory() as output:
            result = MODULE.isolatedNativeDocumentAcceptance(app(module), SOURCE, "test", [{"kind": "meter_reading_act", "documentId": DOC}], output, transport)
            self.assertTrue(result["passed"]); self.assertEqual(result["httpAttempts"], 2)
            self.assertEqual(transport.calls[0], transport.calls[1]); self.assertEqual(transport.calls[0][0], "/documents")
            self.assertEqual(len(module.confirms), 1)
            journal = (Path(output) / "source-print-acceptance.private.json").read_text("utf8")
            self.assertNotIn("contentBase64", journal)
            self.assertFalse(result["aclRoleUiPassed"])
            self.assertEqual(result["nativeBusinessWrites"], 0)

    def test_ambiguous_or_wrong_hash_receipt_never_retries_or_clears_pending_native_pdf(self):
        for failure in ["timeout", "sha"]:
            module = FakeNative(); transport = FakeTransport(module, failure)
            with tempfile.TemporaryDirectory() as output, self.assertRaises((TimeoutError, MODULE.NativeDocumentError)):
                MODULE.isolatedNativeDocumentAcceptance(app(module), SOURCE, "test", [{"kind": "meter_reading_act", "documentId": DOC}], output, transport)
            self.assertEqual(len(transport.calls), 1)
            self.assertFalse(module.confirms); self.assertTrue(module.pending)

    def test_native_module_guards_scope_print_context_pending_versions_and_ack(self):
        source = (ROOT / "integrations/one-c/src/NativeDocuments.bsl").read_text("utf8")
        self.assertNotRegex(source, r"(?i)(COMConnector|COMObject|SetPrivilegedMode|DataExchange\.Load|HTTPConnection|HTTPRequest)")
        self.assertNotIn('WH_TransportSecrets', source)
        self.assertIn('IsInRole("WH_ExchangeOperator")', source)
        self.assertIn('RentalSettings(SourceId, Environment)', source)
        self.assertIn('NativeId(Document["Организация"]) <> Settings.organizationId', source)
        self.assertIn('RentalLeaseDocument(Lease, Settings, True)', source)
        self.assertIn('ServiceField = ?(Kind = "rental_accrual_act", "Номенклатура", "Услуга")', source)
        self.assertIn('NativePrintVersionOf(Line[ServiceField])', source)
        self.assertIn('NATIVE_PRINT_COMMON_ANCHOR_FORBIDDEN', source)
        self.assertIn('Lease.unitExternalId <> Unit.externalId Or Line["Контрагент"] <> Contract.Owner', source)
        self.assertIn('NativeId(Line["Услуга"]) <> Meter.serviceId', source)
        self.assertIn('AccessLevel = "staff"', source)
        self.assertIn('Data.Insert("accessLevel", Scope.accessLevel)', source)
        self.assertIn('CurrentLocaleCode() <> "ru_RU"', source)
        self.assertIn('Data.Insert("locale", "ru_RU")', source)
        self.assertIn('OutputParameters.Insert("КодЯзыка", "ru")', source)
        self.assertNotIn('SetInfoBaseRegionalSettings(', source)
        self.assertIn('УправлениеПечатью.ПодготовитьКоллекциюПечатныхФорм', source)
        self.assertIn('Documents[Scope.spec.documentName].Печать(', source)
        self.assertIn('Spreadsheet.Write(TemporaryFile, SpreadsheetDocumentFileType.PDF)', source)
        self.assertIn('Binary.Size() > 12000000', source)
        self.assertIn('TransactionActive()', source)
        self.assertIn('NATIVE_PRINT_CHANGED_DURING_RENDER', source)
        self.assertEqual(source.count('NATIVE_PRINT_PENDING_VERSION'), 2)
        self.assertIn('If Not Decode(Row.Payload).acknowledged Then Pending = Pending + 1; Continue;', source)
        self.assertIn('Function QueueNativePrints(SourceId, Environment, Limit = 2, Deadline = Undefined)', source)
        self.assertIn('If Prepared >= Limit Or CurrentDate() >= Deadline Then Break;', source)
        self.assertIn('Unchanged = Unchanged + 1; Continue;', source)
        self.assertIn('Cache.body.version <> Receipt.version Or Cache.sha256 <> Receipt.sha256', source)
        self.assertIn('ValueToStringInternal(Document.DataVersion)', source)
        self.assertNotIn('МакетыИДанныеОбъектовДляПечати', source)
        self.assertEqual(source.count('Procedure ConfirmNativePrint'), 1)


if __name__ == "__main__": unittest.main()
