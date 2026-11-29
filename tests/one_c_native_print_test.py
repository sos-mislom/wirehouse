import copy
import datetime
import importlib.util
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("native_print_probe_test", ROOT / "scripts/rental-demo/probe-native-print.py")
MODULE = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)
DOC = "dc6c140c-9604-4336-b6ea-fc302e43475b"
ORG = "7ab33d38-05f5-4b2b-ad5b-032af2e5e40d"


class Collection(list):
    def Add(self, value): self.append(value)
    def Get(self, index): return self[index]
    def Count(self): return len(self)


def fake_app():
    # The PDF bytes and manager are synthetic unit-test doubles, never native
    # runtime evidence. The test ensures the published API is actually called.
    calls = []
    organization = SimpleNamespace(UUID=lambda: ORG)
    document = SimpleNamespace(Posted=True, DeletionMark=False, Организация=organization, Date=datetime.datetime(2026, 11, 1))
    reference = SimpleNamespace(UUID=lambda: DOC, GetObject=lambda: document)
    def collection(layout):
        def write(filename, kind):
            calls.append(("Spreadsheet.Write", kind))
            Path(filename).write_bytes(b"%PDF-1.4\n% UNIT-TEST DOUBLE\n" + b"x" * 256 + b"\n%%EOF\n")
        return Collection([SimpleNamespace(ИмяМакета=layout, ТабличныйДокумент=SimpleNamespace(Write=write))])
    def print_manager(*args): calls.append(("PublishedManager.Print", len(args)))
    manager = SimpleNamespace(GetRef=lambda _: reference, Печать=print_manager)
    app = SimpleNamespace(Metadata=SimpleNamespace(Name="АрендаИУправлениеНедвижимостью", Vendor='Фирма "ЭЛИАС"', Version="3.0.211.21/3.3.3.354"), Documents=SimpleNamespace(АР_НачислениеАренднойПлаты=manager, АР_АктСнятияПоказанийСчетчика=manager, АР_ЗаключениеДоговораАренды=manager), УправлениеПечатью=SimpleNamespace(ПодготовитьКоллекциюПечатныхФорм=collection, ПодготовитьСтруктуруПараметровВывода=lambda: SimpleNamespace()), SpreadsheetDocumentFileType=SimpleNamespace(PDF="PDF"), String=str, NewObject=lambda kind, *args: args[0] if kind == "UUID" else Collection() if kind in {"Array", "ValueList"} else SimpleNamespace())
    return app, calls, document


class NativePrintProbeTests(unittest.TestCase):
    def test_uses_exact_published_manager_api_for_both_native_act_kinds(self):
        app, calls, _ = fake_app()
        with tempfile.TemporaryDirectory() as output:
            results = MODULE.isolatedNativePrintProbe(app, [{"kind": kind, "documentId": DOC, "organizationId": ORG} for kind in ["rental_accrual_act", "meter_reading_act"]], output)
            self.assertEqual(len(results), 2)
            self.assertTrue(all(item["layout"] == "Акт" and item["mimeType"] == "application/pdf" for item in results))
            self.assertTrue(all(item["documentWrites"] == 0 and item["httpCalls"] == 0 for item in results))
            self.assertEqual(calls, [("PublishedManager.Print", 5), ("Spreadsheet.Write", "PDF")] * 2)
            with self.assertRaisesRegex(MODULE.PrintProbeError, "OUTPUT_ALREADY_EXISTS"):
                MODULE.isolatedNativePrintProbe(app, [{"kind": "rental_accrual_act", "documentId": DOC, "organizationId": ORG}], output)

    def test_foreign_organization_unposted_or_wrong_config_fails_before_print(self):
        for mutate, code in [(lambda app, doc: setattr(doc, "Posted", False), "POSTED_NATIVE"), (lambda app, doc: setattr(app.Metadata, "Version", "other"), "EXACT_RENTAL"), (lambda app, doc: setattr(doc, "Организация", SimpleNamespace(UUID=lambda: DOC)), "ORGANIZATION_MISMATCH")]:
            app, calls, document = fake_app(); mutate(app, document)
            with tempfile.TemporaryDirectory() as output, self.assertRaisesRegex(MODULE.PrintProbeError, code):
                MODULE.isolatedNativePrintProbe(app, [{"kind": "rental_accrual_act", "documentId": DOC, "organizationId": ORG}], output)
            self.assertFalse(calls)

    def test_print_error_is_not_replaced_with_placeholder(self):
        app, _, _ = fake_app()
        def fail(*_): raise RuntimeError("native print failure")
        app.Documents.АР_АктСнятияПоказанийСчетчика.Печать = fail
        with tempfile.TemporaryDirectory() as output:
            with self.assertRaisesRegex(RuntimeError, "native print failure"):
                MODULE.isolatedNativePrintProbe(app, [{"kind": "meter_reading_act", "documentId": DOC, "organizationId": ORG}], output)
            self.assertFalse(list(Path(output).glob("*.pdf")))
        for value in [b"", b"not pdf" * 100, b"%PDF-1.4\n" + b"x" * 256]:
            with self.assertRaisesRegex(MODULE.PrintProbeError, "NATIVE_VENDOR_PDF_REQUIRED"): MODULE.inspect_pdf(value)


if __name__ == "__main__": unittest.main()
