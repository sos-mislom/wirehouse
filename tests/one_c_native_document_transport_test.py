"""Version-negotiated native print sender and phase isolation, without HTTP."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "integrations/one-c/src"


class DocumentTransportTests(unittest.TestCase):
    def test_printing_only_exists_with_its_reviewed_native_module(self):
        spec = importlib.util.spec_from_file_location("doc_transport_builder", ROOT / "scripts/build-one-c.py")
        builder = importlib.util.module_from_spec(spec); spec.loader.exec_module(builder)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)
            for enabled in [False, True]:
                output = target / str(enabled); builder.generate(output, native_transport=enabled)
                core = (output / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text("utf-8-sig")
                self.assertEqual("Function QueueNativePrints(" in core, enabled)
                self.assertEqual((output / "CommonModules/WH_Transport/Ext/Module.bsl").exists(), enabled)

    def test_each_document_receipt_is_checked_before_confirming_native_cache(self):
        text = (SRC / "NativeTransport.bsl").read_text("utf-8")
        body = text.split("Function SendNativeDocuments(", 1)[1].split("EndFunction", 1)[0]
        for required in ['Config.Profile <> "rentestate30"', 'Or Not Options.enabled', 'For Index = 1 To 2', 'CurrentDate() >= Deadline', '"/documents", Claimed.body, TraceId', 'Item.source <> "one_c"', 'Item.sourceId <> Config.SourceId', 'Item.sourceExternalId <> Claimed.body.externalId', 'Item.sourceVersion <> Claimed.body.version', 'Item.sha256 <> Claimed.sha256', 'Item.sizeBytes <> Claimed.sizeBytes', 'Item.mimeType <> "application/pdf"', 'TypeOf(Answer.duplicate) <> Type("Boolean")']:
            self.assertIn(required, body)
        self.assertLess(body.index("Item.sha256 <> Claimed.sha256"), body.index("WH_Exchange.ConfirmNativePrint("))
        self.assertLess(body.index("WH_Exchange.ConfirmNativePrint("), body.index("Result.sent = Result.sent + 1"))
        self.assertIn("For Phase = 1 To 2 Do", body)
        self.assertIn("If Phase = 2 Then", body)
        self.assertNotIn("BeginTransaction", body)
        verify = text.split("Function Verify(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('Remote.Property("sourceDocuments")', verify)
        self.assertIn('Config.Profile = "rentestate30"', verify)

    def test_optional_print_failure_is_visible_without_blocking_normal_source_backoff(self):
        text = (SRC / "NativeTransport.bsl").read_text("utf-8")
        run = text.split("Function RunSource(", 1)[1].split("EndFunction", 1)[0]
        self.assertLess(run.index('Request(Config, "/outbox/claim"'), run.index("SendNativeDocuments("))
        self.assertIn('Status = "failed"; Code = SafeCode(ErrorInfo()); DocumentOnlyFailure = True', run)
        save = text.split("Procedure SaveRun(", 1)[1].split("EndProcedure", 1)[0]
        self.assertEqual(save.count('Status = "failed" And Not DocumentOnlyFailure'), 2)
        self.assertIn("Code = SafeCode(ErrorInfo())", run)


if __name__ == "__main__": unittest.main()
