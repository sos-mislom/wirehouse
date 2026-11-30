"""Portable045 source execution and generator checks; never Native compilation."""
from contextlib import ExitStack
import hashlib
import importlib.util
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest
from unittest.mock import patch

from one_c_rental_043_features_test import ROOT, builder, sample_boundary
import rental_boundary_patch as boundary
import rental_print_cleanup as printing
import rental_vat_patch as vat
import rental_vat_single_patch as single
import rental_meter_unit_patch as measured


def function(source, name):
    found = re.findall(r"(?ms)^(?:Function|Procedure) " + name + r"\([^\n]*\)(?: Export)?\n.*?^End(?:Function|Procedure)", source)
    if len(found) != 1:
        raise AssertionError(name)
    return found[0]


def profiles():
    tax = vat.VatPatch((ROOT / "integrations/one-c/src/RentalStatementVAT.patch.bsl").read_text(encoding="utf-8-sig"), vat.DOCUMENT_SHA256, vat.REGISTER_SHA256)
    whole = single.SingleVatPatch((ROOT / "integrations/one-c/src/RentalStatementVATSingle.patch.bsl").read_text(encoding="utf-8-sig"), {})
    return [sample_boundary(), printing.PrintCleanup(printing.MODULE_SHA256, printing.XML_SHA256, printing.PROCEDURE_SHA256), tax, whole]


def mocked_profiles():
    stack = ExitStack()
    for module, value in zip([boundary, printing, vat, single], profiles()):
        stack.enter_context(patch.object(module, "prepare", return_value=value))
    return stack


def args_for_profile(number):
    names = ["rental_period_boundary_metadata", "rental_print_cleanup_metadata", "rental_vat_metadata", "rental_vat_single_metadata"]
    return {"native_transport": True, **{key: Path("portable-no-native") for key in names[:number]}}


def files(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


class MeasurementUnitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = measured.normalized((ROOT / "integrations/one-c/src/RentalMeterUnit.patch.bsl").read_text(encoding="utf-8-sig"))
        cls.unit_patch = measured.MeterUnitPatch(cls.source)

    def execute(self, service):
        # Translate the actual checked-in linear BSL function, including its
        # missing-reference branch; no independent Python unit inference.
        old = function(self.source, "RentalMeterMeasurementUnit")
        lines = ["def read(Service):"]
        for line in old.splitlines()[1:-1]:
            line = line.strip()
            if line.startswith("If Not "):
                condition, result = line.removeprefix("If Not ").removesuffix(" EndIf;").split(" Then Return ")
                lines.append("    if not " + condition + ": return " + result.rstrip(";"))
            else:
                lines.append("    " + line.replace("Return ", "return ").replace("New Structure(", "Structure(").rstrip(";"))
        namespace = {"Undefined": None, "ValueIsFilled": lambda v: v is not None,
                     "NativeId": lambda v: v.uuid, "String": str, "TrimAll": str.strip,
                     "Structure": lambda keys, *values: dict(zip(keys.split(","), values))}
        exec("\n".join(lines), namespace)
        return namespace["read"](service)

    def test_native_reference_code_name_copied_without_resource_or_room_guess(self):
        unit = types.SimpleNamespace(uuid="classifier-113", Code="113 ", Description=" м³ ")
        service = {"ЕдиницаИзмерения": unit, "resource": "electricity", "unitId": "premises-999"}
        self.assertEqual(self.execute(service), {"externalId": "classifier-113", "code": "113", "name": "м³"})
        self.assertEqual(unit.Code, "113 ")
        unit.Code = "custom"; unit.Description = "Неизвестная единица"
        self.assertEqual(self.execute(service)["code"], "custom")

    def test_unfilled_unit_is_undefined_wire_null_never_guessed_m3_or_sql_null(self):
        self.assertIsNone(self.execute({"ЕдиницаИзмерения": None, "resource": "water"}))
        self.assertIn("Return Undefined;", self.source)
        self.assertNotRegex(self.source, r"\bNull\b|\.(Write|Delete|Post|Записать)\(|New Query|Try|Except")
        self.assertNotIn(" * ", self.source)
        self.assertNotIn(" / ", self.source)

    def parent_source(self):
        with tempfile.TemporaryDirectory() as temporary, mocked_profiles():
            output = Path(temporary)
            builder().generate(output, **args_for_profile(4))
            return (output / "CommonModules/WH_Exchange/Ext/Module.bsl").read_text(encoding="utf-8-sig").replace("\r\n", "\n")

    def test_only_two_meter_projection_branches_and_adapter_literal_change(self):
        old = self.parent_source(); new = self.unit_patch.common_module(old)
        old_meter = function(old, "RentalMeterData"); new_meter = function(new, "RentalMeterData")
        self.assertEqual(new_meter.count('Data.Insert("measurementUnit"'), 2)
        self.assertIn(measured.INSERT_COMMON, new_meter)
        self.assertIn(measured.INSERT_INDIVIDUAL, new_meter)
        restored = new.removesuffix("\n" + self.source.rstrip("\n") + "\n").replace(new_meter, old_meter, 1).replace(measured.ADAPTER044.replace("0.4.4", "0.4.5"), measured.ADAPTER044, 1)
        self.assertEqual(restored, old)
        for name in ["PrepareNativePrint", "NativePrintBinary", "NativePrintFingerprint", "RentalStatementData", "RentalStatementVATMatch", "RentalStatementVATWholeDocumentMatch", "Snapshot", "CheckRentalMeterRegistration"]:
            self.assertEqual(function(new, name), function(old, name))
        with self.assertRaisesRegex(ValueError, "EXACT_REVIEWED_RENTAL_METER_FUNCTION"):
            self.unit_patch.common_module(new)
        with self.assertRaisesRegex(ValueError, "REVIEWED_RENTAL_METER"):
            self.unit_patch.common_module(old.replace('Item.initialValue, Tariff, Item.active', 'Item.initialValue, 0, Item.active', 1))

    def test_exact_patch_and_attribute_uuid_reference_type_are_required(self):
        self.assertEqual(hashlib.sha256(self.source.encode()).hexdigest(), measured.PATCH_SHA256)
        text = ('<MetaDataObject xmlns="' + measured.NS["m"] + '" xmlns:v8="' + measured.NS["v8"] + '"><Catalog><Properties><Name>Номенклатура</Name></Properties><ChildObjects><Attribute uuid="' + measured.ATTRIBUTE_UUID + '"><Properties><Name>ЕдиницаИзмерения</Name><Type><v8:Type>cfg:CatalogRef.КлассификаторЕдиницИзмерения</v8:Type></Type></Properties></Attribute></ChildObjects></Catalog></MetaDataObject>')
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); file = root / "Catalogs/Номенклатура.xml"; file.parent.mkdir()
            for xml, valid in [(text, True), (text.replace(measured.ATTRIBUTE_UUID, "bad"), False), (text.replace("cfg:CatalogRef.КлассификаторЕдиницИзмерения", "xs:string"), False)]:
                raw = xml.encode(); file.write_bytes(raw)
                with patch.object(measured, "CATALOG_SHA256", hashlib.sha256(raw).hexdigest()):
                    if valid:
                        self.assertEqual(measured.prepare(root).proof()["adapterVersion"], "0.4.5")
                    else:
                        with self.assertRaisesRegex(ValueError, "REFERENCE_ABI"):
                            measured.prepare(root)
            with self.assertRaisesRegex(ValueError, "MEASUREMENT_UNIT_METADATA"):
                measured.prepare(root)
            file.write_bytes(text.encode())
            modified = root / "changed.bsl"; modified.write_text(self.source + "\n// edited", encoding="utf8")
            with patch.object(measured, "CATALOG_SHA256", hashlib.sha256(text.encode()).hexdigest()):
                with self.assertRaisesRegex(ValueError, "PATCH_CHANGED"):
                    measured.prepare(root, modified)

    def test_all_parent_profiles_required_before_output_or_metadata_read(self):
        for omitted in ["native_transport", *list(args_for_profile(4))[1:]]:
            args = args_for_profile(4); args[omitted] = False if omitted == "native_transport" else None
            with tempfile.TemporaryDirectory() as temporary:
                output = Path(temporary) / "not-written"
                with self.assertRaisesRegex(ValueError, "measurement unit0.4.5 requires"):
                    builder().generate(output, rental_meter_unit_metadata=Path("never-read"), **args)
                self.assertFalse(output.exists())

    def test_045_generator_changes_only_version_and_common_module_against044(self):
        with tempfile.TemporaryDirectory() as temporary, mocked_profiles(), patch.object(measured, "prepare", return_value=self.unit_patch):
            root = Path(temporary); generator = builder()
            generator.generate(root / "old", **args_for_profile(4))
            generator.generate(root / "new", rental_meter_unit_metadata=Path("portable"), **args_for_profile(4))
            old, new = files(root / "old"), files(root / "new")
            self.assertEqual(len(old), 44); self.assertEqual(set(old), set(new))
            self.assertEqual({name for name in old if old[name] != new[name]}, {"Configuration.xml", "CommonModules/WH_Exchange/Ext/Module.bsl"})
            self.assertIn(b"<Version>0.4.5</Version>", new["Configuration.xml"])
            self.assertEqual(new["Configuration.xml"].replace(b"0.4.5", b"0.4.4"), old["Configuration.xml"])

    def test_all_pre045_raw_profile_outputs_match_exact_b4_builder(self):
        baseline = subprocess.check_output(["git", "show", "b4cfc606d417b2783d7518647d6073e9fcce16e6:scripts/build-one-c.py"], cwd=ROOT).decode("utf8")
        namespace = {"__file__": str(ROOT / "scripts/build-one-c.py"), "__name__": "frozen_b4_builder"}
        exec(compile(baseline, "frozen-b4-build-one-c.py", "exec"), namespace)
        with tempfile.TemporaryDirectory() as temporary, mocked_profiles():
            root = Path(temporary)
            for label, args in [("base041", {}), ("native041", {"native_transport": True}), ("rental042", args_for_profile(1)), ("print043", args_for_profile(2)), ("vat043", args_for_profile(3)), ("rental044", args_for_profile(4))]:
                namespace["generate"](root / (label + "-old"), **args)
                builder().generate(root / (label + "-new"), **args)
                self.assertEqual(files(root / (label + "-old")), files(root / (label + "-new")), label)


if __name__ == "__main__":
    unittest.main()
