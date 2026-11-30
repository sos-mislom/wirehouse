"""Portable046 checks. No compilation, COM, database, network or native calls."""
import codecs
import hashlib
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

from one_c_rental_meter_unit_test import ROOT, builder, mocked_profiles, args_for_profile, files, function
import rental_meter_unit_patch as measured
import rental_contract_type_patch as contract


def canonical_output(raw):
    """Keep required UTF-8 BOM; normalize only declared platform CRLF/LF."""
    if not raw.startswith(codecs.BOM_UTF8):
        raise ValueError("GENERATED_UTF8_BOM_REQUIRED")
    text = raw[len(codecs.BOM_UTF8):].decode("utf-8", errors="strict")
    if "\r" in text.replace("\r\n", ""):
        raise ValueError("UNDECLARED_BARE_CR")
    return codecs.BOM_UTF8 + text.replace("\r\n", "\n").encode("utf-8")


def canonical_manifest(output):
    return {name: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            for name, raw in sorted(output.items()) for data in [canonical_output(raw)]}


class ContractTypeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = (ROOT / "integrations/one-c/src/RentalContractType.patch.bsl").read_text(encoding="utf-8-sig")
        cls.patch = contract.ContractTypePatch(cls.source)
        cls.meter = measured.MeterUnitPatch((ROOT / "integrations/one-c/src/RentalMeterUnit.patch.bsl").read_text(encoding="utf-8-sig"))

    def execute(self, value, metadata_name="ВидыДоговоровКонтрагентов", index=0):
        # Execute the actual linear BSL projection, preserving its fail-closed
        # type/index guards. Fake metadata supplies the symbolic enum name.
        translated = []
        for raw in function(self.source, "RentalContractType").splitlines()[1:-1]:
            line = raw.strip().replace("New Structure(", "Structure(")
            if line.startswith("If "):
                condition, statement = line.removeprefix("If ").removesuffix(" EndIf;").split(" Then ")
                condition = condition.replace("Not ", "not ").replace("<>", "!=")
                statement = statement.removesuffix(";").replace("Return ", "return ").replace("Raise ", "raise ValueError(")
                if "raise ValueError(" in statement:
                    statement += ")"
                translated.append("    if " + condition + ": " + statement)
            else:
                translated.append("    " + line.replace("Return ", "return ").removesuffix(";"))
        enum = types.SimpleNamespace(Name=metadata_name, EnumValues=types.SimpleNamespace(Get=lambda n: types.SimpleNamespace(Name=["СПокупателем", "СПоставщиком"][n])))
        manager = types.SimpleNamespace(IndexOf=lambda v: index)
        scope = {"Undefined": None, "ValueIsFilled": lambda v: v is not None,
                 "TypeOf": lambda v: v.refType, "Type": lambda v: v,
                 "Metadata": types.SimpleNamespace(Enums={"ВидыДоговоровКонтрагентов": enum}),
                 "Enums": {"ВидыДоговоровКонтрагентов": manager}, "String": lambda v: v.presentation,
                 "TrimAll": str.strip, "Structure": lambda keys, *vals: dict(zip(keys.split(","), vals))}
        exec("def read(Contract):\n" + "\n".join(translated), scope)
        return scope["read"]({"ВидДоговора": value, "Description": "Договор аренды"})

    def test_enum_metadata_code_and_value_presentation_not_contract_description(self):
        value = types.SimpleNamespace(refType="EnumRef.ВидыДоговоровКонтрагентов", presentation=" С покупателем ")
        self.assertEqual(self.execute(value), {"code": "СПокупателем", "name": "С покупателем", "refType": value.refType})
        value.presentation = "С поставщиком"
        self.assertEqual(self.execute(value, index=1)["code"], "СПоставщиком")

    def test_empty_is_wire_null_and_invalid_type_or_index_stops(self):
        self.assertIsNone(self.execute(None))
        for value, index in [(types.SimpleNamespace(refType="CatalogRef.Договоры", presentation="Аренда"), 0),
                             (types.SimpleNamespace(refType="EnumRef.ВидыДоговоровКонтрагентов", presentation="Вид"), -1)]:
            with self.assertRaisesRegex(ValueError, "NATIVE_CONTRACT_TYPE_UNSUPPORTED"):
                self.execute(value, index=index)
        self.assertNotRegex(self.source, r"\bNull\b|\.(Write|Post|Delete)\(|New Query|Try|Except|\.Description")

    def generated(self, version):
        with tempfile.TemporaryDirectory() as temporary, mocked_profiles(), patch.object(measured, "prepare", return_value=self.meter), patch.object(contract, "prepare", return_value=self.patch):
            root = Path(temporary)
            args = {**args_for_profile(4), "rental_meter_unit_metadata": Path("portable")}
            if version == 46:
                args["rental_contract_type_metadata"] = Path("portable")
            builder().generate(root, **args)
            return files(root)

    def test_046_changes_only_config_version_and_contract_projection(self):
        old, new = self.generated(45), self.generated(46)
        self.assertEqual(len(old), 44)
        self.assertEqual(set(old), set(new))
        self.assertEqual({k for k in old if old[k] != new[k]}, {"Configuration.xml", "CommonModules/WH_Exchange/Ext/Module.bsl"})
        self.assertEqual(new["Configuration.xml"].replace(b"0.4.6", b"0.4.5"), old["Configuration.xml"])
        old_bsl = old["CommonModules/WH_Exchange/Ext/Module.bsl"].decode("utf-8-sig").replace("\r\n", "\n")
        new_bsl = new["CommonModules/WH_Exchange/Ext/Module.bsl"].decode("utf-8-sig").replace("\r\n", "\n")
        self.assertIn('Data.Insert("contractType", RentalContractType(Contract));', function(new_bsl, "RentalLeaseData"))
        for name in ["RentalMeterData", "RentalMeterMeasurementUnit", "RentalStatementData", "NativePrintBinary", "NativePrintFingerprint", "PrepareNativePrint", "Snapshot"]:
            self.assertEqual(function(new_bsl, name), function(old_bsl, name), name)
        suffix = "\n" + self.source.rstrip("\n") + "\n\n"  # save() adds the final newline.
        self.assertTrue(new_bsl.endswith(suffix))
        restored = (new_bsl.removesuffix(suffix) + "\n").replace(function(new_bsl, "RentalLeaseData"), function(old_bsl, "RentalLeaseData"), 1).replace(contract.ADAPTER045.replace("0.4.5", "0.4.6"), contract.ADAPTER045, 1)
        self.assertEqual(restored, old_bsl)
        with self.assertRaisesRegex(ValueError, "EXACT_REVIEWED_RENTAL_LEASE_FUNCTION"):
            self.patch.common_module(new_bsl)

    def test_optin_requires_045_before_any_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary) / "absent"
            with self.assertRaisesRegex(ValueError, "contract type0.4.6 requires"):
                builder().generate(out, rental_contract_type_metadata=Path("never-read"))
            self.assertFalse(out.exists())

    def test_045_generator_matches_frozen_b2_in_all_files(self):
        golden = json.loads((ROOT / "tests/fixtures/one-c/rental045-b2-golden.json").read_text(encoding="utf-8"))
        self.assertEqual(golden["baselineRevision"], "b2da9a5ef86eab0f39984b34642b37a472f4ca35")
        self.assertEqual(golden["normalization"], {"encoding": "utf-8", "bom": "required-and-preserved",
                                                 "lineEndings": "CRLF-or-LF-to-LF", "bareCR": "reject"})
        self.assertEqual(golden["mockedProfiles"], True)
        self.assertEqual(len(golden["files"]), 44)
        self.assertEqual(canonical_manifest(self.generated(45)), golden["files"])

    def test_golden_normalization_accepts_only_platform_eol_and_preserves_bom_and_text(self):
        lf = codecs.BOM_UTF8 + "<Name>Договоры</Name>\n".encode("utf-8")
        crlf = lf.replace(b"\n", b"\r\n")
        self.assertEqual(canonical_manifest({"file.xml": lf}), canonical_manifest({"file.xml": crlf}))
        for raw in [lf.removeprefix(codecs.BOM_UTF8), codecs.BOM_UTF8 + b"bad\rline", codecs.BOM_UTF8 + b"\xff"]:
            with self.assertRaises((ValueError, UnicodeDecodeError)):
                canonical_output(raw)
        self.assertNotEqual(canonical_manifest({"file.xml": lf}), canonical_manifest({"file.xml": lf.replace(b"Name", b"Other")}))

    def test_golden_keeps_all_names_and_rejects_one_changed_file(self):
        output = self.generated(45)
        expected = canonical_manifest(output)
        name = "Configuration.xml"
        for changed in [{k: v for k, v in output.items() if k != name},
                        {**output, "extra.xml": output[name]},
                        {**output, name: output[name].replace(b"0.4.5", b"0.4.9")}]:
            self.assertNotEqual(canonical_manifest(changed), expected)

    def test_patch_pin_and_native_attribute_enum_abi(self):
        self.assertEqual(hashlib.sha256(self.source.encode()).hexdigest(), contract.PATCH_SHA256)
        catalog = ('<MetaDataObject xmlns="' + contract.NS["m"] + '" xmlns:v8="' + contract.NS["v8"] + '"><Catalog><Properties><Name>ДоговорыКонтрагентов</Name></Properties><ChildObjects><Attribute uuid="' + contract.ATTRIBUTE_UUID + '"><Properties><Name>ВидДоговора</Name><Type><v8:Type>cfg:EnumRef.ВидыДоговоровКонтрагентов</v8:Type></Type></Properties></Attribute></ChildObjects></Catalog></MetaDataObject>').encode()
        enum = ('<MetaDataObject xmlns="' + contract.NS["m"] + '"><Enum><Properties><Name>ВидыДоговоровКонтрагентов</Name></Properties></Enum></MetaDataObject>').encode()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); (root / "Catalogs").mkdir(); (root / "Enums").mkdir()
            file = root / "Catalogs/ДоговорыКонтрагентов.xml"; file.write_bytes(catalog)
            (root / "Enums/ВидыДоговоровКонтрагентов.xml").write_bytes(enum)
            with patch.object(contract, "CATALOG_SHA256", hashlib.sha256(catalog).hexdigest()), patch.object(contract, "ENUM_SHA256", hashlib.sha256(enum).hexdigest()):
                self.assertEqual(contract.prepare(root).proof()["adapterVersion"], "0.4.6")
                file.write_bytes(catalog.replace(b"cfg:EnumRef.", b"cfg:CatalogRef."))
                with patch.object(contract, "CATALOG_SHA256", hashlib.sha256(file.read_bytes()).hexdigest()):
                    with self.assertRaisesRegex(ValueError, "ENUM_ABI"):
                        contract.prepare(root)


if __name__ == "__main__":
    unittest.main()
