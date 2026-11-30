"""Combined optional features; inherited defaults remain independent contracts."""
import ast
import importlib.util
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
import rental_vat_patch as vat


def builder():
    spec = importlib.util.spec_from_file_location("combined043builder", ROOT / "scripts/build-one-c.py")
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def sample_boundary():
    method = "Функция " + boundary.FUNCTION + "()\n" + boundary.OLD_LINE + "\nКонецФункции"
    delta = (ROOT / "integrations/one-c/src/RentalReadingBoundary.patch.bsl").read_text(encoding="utf-8-sig")
    return boundary.BoundaryPatch(method, delta, "portable-fixture-not-native-proof")


class Combined043Tests(unittest.TestCase):
    def test_vat_requires_every_prior_profile_before_reading_metadata_or_writing(self):
        for native, rental, printing in [(False, None, None), (True, Path("a"), None), (True, None, Path("b")), (False, Path("a"), Path("b"))]:
            with tempfile.TemporaryDirectory() as temporary:
                target = Path(temporary) / "output"
                with self.assertRaisesRegex(ValueError, "Rental VAT requires"):
                    builder().generate(target, native_transport=native, rental_period_boundary_metadata=rental, rental_print_cleanup_metadata=printing, rental_vat_metadata=Path("never-read"))
                self.assertFalse(target.exists())

    def test_combined_wiring_preserves_every_print_function_and_all_metadata(self):
        printing = cleanup.PrintCleanup(cleanup.MODULE_SHA256, cleanup.XML_SHA256, cleanup.PROCEDURE_SHA256)
        patch_text = (ROOT / "integrations/one-c/src/RentalStatementVAT.patch.bsl").read_text(encoding="utf-8-sig").replace("\r\n", "\n")
        # Actual ABI validation is covered separately; only portable source
        # transformation/wiring is doubled here, never a native VAT claim.
        tax = vat.VatPatch(patch_text, vat.DOCUMENT_SHA256, vat.REGISTER_SHA256)
        with tempfile.TemporaryDirectory() as temporary, patch.object(boundary, "prepare", return_value=sample_boundary()), patch.object(cleanup, "prepare", return_value=printing), patch.object(vat, "prepare", return_value=tax):
            root = Path(temporary)
            common = {"native_transport": True, "rental_period_boundary_metadata": Path("a"), "rental_print_cleanup_metadata": Path("b")}
            builder().generate(root / "print", **common)
            builder().generate(root / "combined", rental_vat_metadata=Path("c"), **common)
            files = lambda folder: {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}
            first, second = files(root / "print"), files(root / "combined")
            self.assertEqual(set(first), set(second))
            self.assertEqual([n for n in first if first[n] != second[n]], ["CommonModules/WH_Exchange/Ext/Module.bsl"])
            old = first["CommonModules/WH_Exchange/Ext/Module.bsl"].decode("utf-8-sig").replace("\r\n", "\n")
            new = second["CommonModules/WH_Exchange/Ext/Module.bsl"].decode("utf-8-sig").replace("\r\n", "\n")
            self.assertEqual(new.count(cleanup.CLEANUP), 1)
            self.assertIn(cleanup.CONTRACT[:-3] + "2);", new)
            for name in ["NativePrintBinary", "NativePrintFingerprint", "PrepareNativePrint", "ClaimNativePrint", "ConfirmNativePrint", "NativePrintScope"]:
                pattern = r"(?ms)^(?:Function|Procedure) " + name + r"\(.*?^End(?:Function|Procedure)"
                self.assertEqual(re.search(pattern, old).group(), re.search(pattern, new).group())
            self.assertIn('Line.Insert("vatRate", NativeTax.vatRate)', new)
            self.assertEqual(new.count('Function RentalStatementVAT('), 1)

    def test_cli_passes_vat_metadata_explicitly_without_changing_default_version(self):
        source = (ROOT / "scripts/build-one-c.py").read_text()
        parsed = ast.parse(source)
        calls = [node for node in ast.walk(parsed) if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "generate"]
        self.assertEqual(len(calls), 1)
        self.assertIn("rental_vat_metadata", {key.arg for key in calls[0].keywords})
        self.assertEqual(builder().VERSION, "0.4.1")


if __name__ == "__main__": unittest.main()
