"""Pure source/generator checks; actual 1C applicability and posting are separate."""
import datetime as dt
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
import rental_boundary_patch as patch


def builder():
    spec = importlib.util.spec_from_file_location("boundary_builder", ROOT / "scripts/build-one-c.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def tree_hashes(root):
    return {p.relative_to(root).as_posix(): {"sha256Normalized": hashlib.sha256(p.read_text(encoding="utf-8-sig").replace("\r\n", "\n").encode()).hexdigest(),
                                          "utf8Bom": p.read_bytes().startswith(b"\xef\xbb\xbf")}
            for p in root.rglob("*") if p.is_file()}


def execute_insert(delta, end, marker):
    """Execute the actual tiny inserted BSL branch with strict platform doubles."""
    lines = delta.split("#Вставка\n", 1)[1].split("#КонецВставки", 1)[0].splitlines()
    translated, indent = [], 0
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("//"):
            continue
        if line == "КонецЕсли;":
            indent -= 1
            continue
        if line.startswith("Если ") and line.endswith(" Тогда"):
            statement = "if " + line[5:-6].replace(" = ", " == ") + ":"
            add_indent = True
        elif re.fullmatch(r"[\w.]+\(.*\);", line) or re.fullmatch(r"\w+ = .*;", line):
            statement, add_indent = line[:-1], False
        else:
            raise AssertionError("Unsupported inserted BSL: " + line)
        statement = statement.replace("Истина", "True").replace("Ложь", "False")
        translated.append("    " * indent + statement)
        if add_indent:
            indent += 1
    class Properties:
        def Свойство(self, name, current):
            # Simulate Structure.Property's by-reference output using the exact
            # variable written by this branch, without duplicating its policy.
            if name in marker:
                environment["WH_ГраницаВключена"] = marker[name]
                return True
            return False
    class Query:
        def УстановитьПараметр(self, name, value):
            self.parameters[name] = value
        parameters = {}
    query = Query()
    environment = {"ОкончаниеПериода": end, "ДополнительныеСвойства": Properties(),
                   "Запрос": query, "КонецДня": lambda d: d.replace(hour=23, minute=59, second=59, microsecond=0)}
    exec("\n".join(translated), environment)
    return query.parameters["КонецПериода"]


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        self.delta = (ROOT / "integrations/one-c/src/RentalReadingBoundary.patch.bsl").read_text(encoding="utf-8-sig")

    def test_actual_insert_includes_same_day_intraday_but_never_next_day(self):
        # Native Original proved date-only Doc.End=00:00 while AG is02:44:09.
        end = dt.datetime(2026, 11, 30)
        actual = execute_insert(self.delta, end, {patch.MARKER: True})
        self.assertEqual(actual, dt.datetime(2026, 11, 30, 23, 59, 59))
        self.assertLessEqual(dt.datetime(2026, 11, 30, 2, 44, 9), actual)
        self.assertGreater(dt.datetime(2026, 12, 1), actual)
        self.assertEqual(end, dt.datetime(2026, 11, 30))

    def test_absent_or_false_opt_in_preserves_vendor_default(self):
        end = dt.datetime(2026, 11, 30)
        for marker in [{}, {patch.MARKER: False}]:
            self.assertEqual(execute_insert(self.delta, end, marker), end)

    def test_scope_uses_vendor_query_no_replacement_rows_dates_or_posting(self):
        self.assertEqual(self.delta.count(patch.OLD_LINE), 1)
        for forbidden in ["НачалоПериода =", "ОкончаниеПериода =", "Показания.Добавить", "DataExchange", ".Write(", "Записать("]:
            self.assertNotIn(forbidden, self.delta)

    def test_unknown_vendor_function_and_malformed_delta_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "EXACT_VENDOR_READING_METHOD_REQUIRED"):
            patch.original_method("Function Different()\nEndFunction")
        with self.assertRaisesRegex(ValueError, "VENDOR_READING_METHOD_CHANGED"):
            patch.original_method("Функция ПолучитьДанныеПоказаний()\nВозврат 1;\nКонецФункции")
        with self.assertRaisesRegex(ValueError, "BALANCED_VENDOR_PATCH_DIRECTIVES_REQUIRED"):
            patch.controlled_original("#Вставка\nbad")

    def test_generated_marker_is_constructor_local_and_cleans_both_paths(self):
        source = (ROOT / "integrations/one-c/src/RentEstate.bsl").read_text(encoding="utf-8-sig")
        source += '\nResult = New Structure("adapterVersion,schemaVersion,autoExport", "0.4.1", 1, True);'
        selected = patch.BoundaryPatch("", self.delta, "metadata-only-test").common_module(source)
        body = selected.split("Procedure StoreRentalReading(", 1)[1].split("EndProcedure", 1)[0]
        self.assertEqual(body.count(patch.MARKER), 3)
        self.assertEqual(selected.count(patch.MARKER), 3)
        self.assertLess(body.index('Insert("' + patch.MARKER), body.index("Doc.ЗаполнитьСтрокиПоказания();"))
        self.assertRegex(body, r'Except\s+Doc\["ДополнительныеСвойства"\]\.Delete\("' + patch.MARKER + r'"\);\s+Raise;')
        self.assertRegex(body, r'EndTry;\s+Doc\["ДополнительныеСвойства"\]\.Delete')
        self.assertIn('"0.4.2"', selected)
        # All business/ownership/precision/posting controls remain literal.
        self.assertEqual(selected.count('Raise "NATIVE_METER_NOT_IN_CONTRACT"'), source.count('Raise "NATIVE_METER_NOT_IN_CONTRACT"'))
        self.assertIn("Doc.Write(DocumentWriteMode.Posting);", body)
        self.assertIn("ValidateRentalIndividualMovements(Doc, Line);", body)

    def test_adopted_object_has_only_module_mapping_no_vendor_schema_changes(self):
        build = builder()
        xml = patch.BoundaryPatch("", self.delta, "metadata-only-test").document_xml(build.HEADER, build.uid)
        document = ET.fromstring(xml).find(patch.NS + "Document")
        self.assertEqual(document.findtext(patch.NS + "Properties/" + patch.NS + "ExtendedConfigurationObject"), patch.DOCUMENT_UUID)
        self.assertEqual(document.findtext(patch.NS + "Properties/" + patch.NS + "ObjectBelonging"), "Adopted")
        self.assertEqual(list(document.find(patch.NS + "ChildObjects")), [])
        self.assertNotIn("<Attribute", xml)

    def test_default_bp_041_output_matches_reviewed2142_content_and_bom(self):
        # Pinned from the reviewed2142 generator. Works on a shallow CI checkout;
        # text line endings are platform-specific, while content/BOM are fixed.
        baseline = json.loads((ROOT / "tests/fixtures/one-c-default-041-output.json").read_text(encoding="utf-8"))
        self.assertEqual(baseline["baseCommit"], "2142f095e3ad3d415c7da63fd425d36f6c340854")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for native in [False, True]:
                new = root / ("new" + str(native))
                builder().generate(new, native_transport=native)
                self.assertEqual(tree_hashes(new), baseline["modes"][str(native).lower()])
                self.assertIn("<Version>0.4.1</Version>", (new / "Configuration.xml").read_text(encoding="utf-8-sig"))
                self.assertFalse((new / "Documents").exists())

    def test_opt_in_requires_native_transport_before_any_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "extension"
            with self.assertRaisesRegex(ValueError, "requires native transport"):
                builder().generate(output, rental_period_boundary_metadata=Path("never-read"))
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
