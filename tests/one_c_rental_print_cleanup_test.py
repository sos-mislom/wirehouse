"""Portable generator/ABI tests. No 1C process, database or network is used."""
import ast
from contextlib import ExitStack
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
import rental_boundary_patch as boundary
import rental_print_cleanup as cleanup


def builder():
    spec = importlib.util.spec_from_file_location("print_cleanup_builder", ROOT / "scripts/build-one-c.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def tree(root):
    return {p.relative_to(root).as_posix(): {
        "sha256Normalized": hashlib.sha256(p.read_text(encoding="utf-8-sig").replace("\r\n", "\n").encode()).hexdigest(),
        "utf8Bom": p.read_bytes().startswith(b"\xef\xbb\xbf")}
        for p in root.rglob("*") if p.is_file()}


def portable_boundary():
    # This tiny invented body is solely a portable generator contract. The
    # actual vendor method is accepted only by its reviewed hash in prepare().
    method = "Функция " + boundary.FUNCTION + "()\n" + boundary.OLD_LINE + "\nКонецФункции"
    delta = (ROOT / "integrations/one-c/src/RentalReadingBoundary.patch.bsl").read_text(encoding="utf-8-sig")
    return boundary.BoundaryPatch(method, delta, "portable-test-fixture-not-native-evidence")


def fixture_metadata(root, *, server=True, external=True, name=cleanup.MODULE):
    module = (cleanup.SIGNATURE + "\n    // Pure ABI double; never a vendor-runtime proof.\nКонецПроцедуры").encode()
    xml = ('<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"><CommonModule uuid="' + cleanup.MODULE_UUID + '"><Properties>'
           '<Name>' + name + '</Name><Server>' + str(server).lower() + '</Server>'
           '<ExternalConnection>' + str(external).lower() + '</ExternalConnection>'
           '</Properties></CommonModule></MetaDataObject>').encode()
    base = root / "CommonModules"
    (base / cleanup.MODULE / "Ext").mkdir(parents=True)
    (base / (cleanup.MODULE + ".xml")).write_bytes(xml)
    (base / cleanup.MODULE / "Ext/Module.bsl").write_bytes(module)
    return {"XML_SHA256": hashlib.sha256(xml).hexdigest(), "MODULE_SHA256": hashlib.sha256(module).hexdigest(),
            "PROCEDURE_SHA256": hashlib.sha256(module).hexdigest()}


class PrintCleanupTests(unittest.TestCase):
    def test_opt_in_requires_both_existing_rental_boundary_and_native_transport_before_output(self):
        for native, rental in [(False, None), (True, None), (False, Path("not-read"))]:
            with tempfile.TemporaryDirectory() as temporary:
                output = Path(temporary) / "extension"
                with self.assertRaisesRegex(ValueError, "requires native transport and rental period boundary"):
                    builder().generate(output, native_transport=native, rental_period_boundary_metadata=rental,
                                       rental_print_cleanup_metadata=Path("must-not-read"))
                self.assertFalse(output.exists())

    def test_041_both_modes_remain_reviewed_byte_content_and_bom(self):
        expected = json.loads((ROOT / "tests/fixtures/one-c-default-041-output.json").read_text())
        with tempfile.TemporaryDirectory() as temporary:
            for native in [False, True]:
                output = Path(temporary) / str(native)
                builder().generate(output, native_transport=native)
                self.assertEqual(tree(output), expected["modes"][str(native).lower()])

    def test_042_output_without_new_flag_matches_frozen4000_portable_contract(self):
        expected = json.loads((ROOT / "tests/fixtures/one-c-rental-042-output.json").read_text())
        self.assertEqual(expected["baseCommit"], "4000d6d279f886cdc728007bb5750f54d2ee0f4f")
        self.assertEqual(expected["fixtureKind"], "portable-synthetic-vendor-boundary-not-native-proof")
        with tempfile.TemporaryDirectory() as temporary, patch.object(boundary, "prepare", return_value=portable_boundary()):
            output = Path(temporary)
            builder().generate(output, native_transport=True, rental_period_boundary_metadata=Path("not-read"))
            self.assertEqual(tree(output), expected["files"])

    def generated_pair(self, root):
        result = cleanup.PrintCleanup(cleanup.MODULE_SHA256, cleanup.XML_SHA256, cleanup.PROCEDURE_SHA256)
        with patch.object(boundary, "prepare", return_value=portable_boundary()), patch.object(cleanup, "prepare", return_value=result):
            builder().generate(root / "042", native_transport=True, rental_period_boundary_metadata=Path("boundary"))
            builder().generate(root / "043", native_transport=True, rental_period_boundary_metadata=Path("boundary"), rental_print_cleanup_metadata=Path("print"))
        return root / "042", root / "043"

    def test_043_changes_only_configuration_version_and_reviewed_common_module(self):
        with tempfile.TemporaryDirectory() as temporary:
            old, new = self.generated_pair(Path(temporary))
            before, after = tree(old), tree(new)
            self.assertEqual(set(before), set(after))
            self.assertEqual([p for p in before if before[p] != after[p]], ["Configuration.xml", "CommonModules/WH_Exchange/Ext/Module.bsl"])
            self.assertIn("<Version>0.4.3</Version>", (new / "Configuration.xml").read_text(encoding="utf-8-sig"))
            self.assertIn('"0.4.3", 1, True)', (new / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig"))

    def test_generated_cleanup_has_exact_vendor_call_order_and_all_other_source_is_unchanged(self):
        with tempfile.TemporaryDirectory() as temporary:
            old, new = self.generated_pair(Path(temporary))
            before = (old / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig")
            after = (new / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig")
            binary = re.search(r"(?ms)^Function NativePrintBinary\(.*?^EndFunction", after).group()
            self.assertEqual(after.count(cleanup.CONTRACT[:-3] + "2);"), 1)
            self.assertNotIn(cleanup.CONTRACT, after)
            self.assertEqual(after.count(cleanup.CLEANUP), 1)
            self.assertLess(binary.index(".Печать("), binary.index(cleanup.TYPECHECK))
            self.assertLess(binary.index(cleanup.TYPECHECK), binary.index(cleanup.CLEANUP))
            self.assertLess(binary.index(cleanup.CLEANUP), binary.index("Spreadsheet.Write("))
            self.assertNotIn("Spreadsheet, True", binary)
            restored = after.replace("\n" + cleanup.CLEANUP, "", 1)
            restored = restored.replace(cleanup.CONTRACT[:-3] + "2);", cleanup.CONTRACT, 1)
            restored = restored.replace('"0.4.3", 1, True)', '"0.4.2", 1, True)', 1)
            self.assertEqual(restored, before)
            # Same pending/ACK/source/history/privacy/size/hash controls, not
            # just matching a handful of representative error strings.
            for name in ["PrepareNativePrint", "ClaimNativePrint", "ConfirmNativePrint", "NativePrintScope", "QueueNativePrints"]:
                pattern = r"(?ms)^(?:Function|Procedure) " + name + r"\(.*?^End(?:Function|Procedure)"
                self.assertEqual(re.search(pattern, before).group(), re.search(pattern, after).group())

    def test_whole_xml_source_hash_export_abi_and_both_execution_contexts_are_required(self):
        for server, external, name, error in [(True, True, cleanup.MODULE, None), (False, True, cleanup.MODULE, "BSP_PRINT_CLEANUP_CONTEXT_REQUIRED"), (True, False, cleanup.MODULE, "BSP_PRINT_CLEANUP_CONTEXT_REQUIRED"), (True, True, "Foreign", "EXACT_BSP_PRINT_MODULE_REQUIRED")]:
            with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
                root = Path(temporary)
                for key, value in fixture_metadata(root, server=server, external=external, name=name).items():
                    stack.enter_context(patch.object(cleanup, key, value))
                if error:
                    with self.assertRaisesRegex(ValueError, error): cleanup.prepare(root)
                else:
                    proof = cleanup.prepare(root).proof()
                    self.assertFalse(proof["hideDrawings"])
                    self.assertEqual(proof["printContract"], 2)

    def test_changed_vendor_bytes_or_procedure_fail_closed(self):
        with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
            root = Path(temporary)
            for key, value in fixture_metadata(root).items(): stack.enter_context(patch.object(cleanup, key, value))
            module = root / "CommonModules" / cleanup.MODULE / "Ext/Module.bsl"
            module.write_bytes(module.read_bytes() + b"\n// drift")
            with self.assertRaisesRegex(ValueError, "EXACT_BSP_PRINT_MODULE_SOURCE_REQUIRED"): cleanup.prepare(root)
            with patch.object(cleanup, "MODULE_SHA256", hashlib.sha256(module.read_bytes()).hexdigest()):
                module.write_text(module.read_text().replace("Экспорт", ""), encoding="utf-8")
                with patch.object(cleanup, "MODULE_SHA256", hashlib.sha256(module.read_bytes()).hexdigest()):
                    with self.assertRaisesRegex(ValueError, "EXACT_BSP_PRINT_CLEANUP_ABI_REQUIRED"): cleanup.prepare(root)
            with self.assertRaisesRegex(ValueError, "BSP_PRINT_CLEANUP_PROCEDURE_CHANGED"):
                cleanup.vendor_procedure(cleanup.SIGNATURE + "\nChanged;\nКонецПроцедуры")

    def test_already_patched_or_changed_local_native_functions_fail_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            old, new = self.generated_pair(Path(temporary))
            c = cleanup.PrintCleanup("", "", "")
            before = (old / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig")
            after = (new / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig")
            for text in [after, before.replace("Spreadsheet.Write(", "Spreadsheet.ForeignWrite("), before.replace(cleanup.CONTRACT, cleanup.CONTRACT[:-3] + "7);")]:
                with self.assertRaisesRegex(ValueError, "EXACT_REVIEWED_NATIVE_PRINT_FUNCTION_REQUIRED"): c.common_module(text)

    def test_cli_opt_in_is_additive_and_default_version_unchanged(self):
        module = builder()
        self.assertEqual(module.VERSION, "0.4.1")
        parsed = ast.parse((ROOT / "scripts/build-one-c.py").read_text())
        calls = [node for node in ast.walk(parsed) if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "generate"]
        self.assertEqual(len(calls), 1)
        self.assertIn("rental_print_cleanup_metadata", {k.arg for k in calls[0].keywords})


if __name__ == "__main__":
    unittest.main()
