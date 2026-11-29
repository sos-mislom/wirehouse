import copy
import datetime as dt
from decimal import Decimal
import importlib.util
from pathlib import Path
import tempfile
import subprocess
import json
import unittest
import uuid

SOURCE = Path(__file__).resolve().parents[1] / "scripts/rental-demo/seed-native.py"
SPEC = importlib.util.spec_from_file_location("rental_seed_under_test", SOURCE)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class Record:
    def __init__(self, row):
        self.Ref = row["logicalId"]
        self.definition = copy.deepcopy(row)


class Adapter:
    def __init__(self):
        self.records, self.calls, self.aliases = {}, [], {}
        self.fail_after_write = False
    def find(self, row):
        self.calls.append(("find", row["key"]))
        return self.records.get(row["logicalId"])
    def verify(self, obj, row):
        return obj.definition == row
    def native_id(self, ref):
        return ref
    def create(self, row):
        self.calls.append(("create/Fill/CheckFilling", row["key"]))
        return Record(row)
    def write(self, obj, row):
        self.calls.append(("Write", row["key"]))
        self.records[row["logicalId"]] = obj
        if self.fail_after_write:
            self.fail_after_write = False
            raise TimeoutError("unknown native write outcome")


class SeedPlanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = "import{createRentalDataset}from'./scripts/rental-demo/catalog.mjs';import{createNativeSeedPlan}from'./scripts/rental-demo/native-plan.mjs';let dataset=createRentalDataset();process.stdout.write(JSON.stringify({dataset,plan:createNativeSeedPlan(dataset)}))"
        fixture = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", source], cwd=SOURCE.parents[2], encoding="utf-8"))
        cls.dataset, cls.plan = fixture["dataset"], fixture["plan"]

    def test_medium_preserves_minimal_definitions_and_labels_unconnected_meter_catalogs(self):
        minimal = MODULE.build_seed(self.dataset, self.plan)
        medium = MODULE.build_seed(self.dataset, self.plan, tranche="medium")
        by_key = {item["key"]: item for item in medium["rows"]}
        self.assertEqual(len(minimal["rows"]), 24)
        for row in minimal["rows"]:
            self.assertEqual(MODULE.digest(row), MODULE.digest(by_key[row["key"]]))
        self.assertEqual(sum(item["metadata"] == "Catalog.АР_Счетчики" for item in medium["rows"]), 24)
        self.assertEqual(len(medium["unconnectedMeters"]), 17)
        self.assertTrue(all(not item["postedReadings"] for item in medium["unconnectedMeters"]))
        current = [item["nativeReading"] for item in medium["rows"] if item.get("nativeReading", {}).get("postedOn")]
        self.assertEqual(len(current), 3)
        self.assertTrue(all(item["postedOn"] == self.dataset["asOf"] and item["endsOn"] > item["postedOn"] for item in current))

    def test_cfe_account_open_ended_date_remains_json_null(self):
        seed = MODULE.build_seed(self.dataset, self.plan, tranche="medium")
        class Receipt:
            data = {"entries": {row["key"]: {"status": "created", "nativeId": row["logicalId"]} for row in seed["rows"]}}
        mappings = MODULE.resolved_mappings(seed, self.dataset, self.plan, Receipt())
        accounts = [account for source in mappings["profiles"] for account in source["mapping"]["accounts"]]
        self.assertEqual(len(accounts), 14)
        self.assertEqual(sum(account["validTo"] is None for account in accounts), 12)
        self.assertFalse(any(account["validTo"] == "" for account in accounts))

    def test_native_history_refuses_future_closed_contract_and_discontinuous_readings(self):
        for mutation, code in [
            (lambda d: d.update(asOf="2026-09-01"), "FUTURE_NATIVE_READING_NOT_ALLOWED"),
            (lambda d: d["records"]["leases"][0].update(endDate="2026-09-30"), "READING_HISTORY_OUTSIDE_NATIVE_LEASE"),
            (lambda d: d["records"]["readings"][0].update(previousMilli=1), "NATIVE_READING_HISTORY_NOT_CONTIGUOUS"),
        ]:
            dataset = copy.deepcopy(self.dataset)
            mutation(dataset)
            with self.assertRaisesRegex(MODULE.SeedError, code):
                MODULE.build_seed(dataset, self.plan, tranche="medium")


class SeedPolicyTests(unittest.TestCase):
    def test_native_history_is_filled_before_reading_table_references_are_taken(self):
        calls = []
        class NativeReading:
            history_ready = False
            def ЗаполнитьСтрокиПоказания(self, building, service):
                calls.append(("generate", building, service))
            def ЗаполнитьНачальныеПоказания(self):
                calls.append(("history",))
                self.history_ready = True
            @property
            def Показания(self):
                self_assert = self.history_ready
                if not self_assert: raise AssertionError("table read before native history reload")
                calls.append(("table",))
                return [{"previous": Decimal("196.492")}]
        table = MODULE.fill_reading_rows(NativeReading(), lambda name: calls.append(("phase", name)), lambda: "nativeUndefined")
        self.assertEqual(table[0]["previous"], Decimal("196.492"))
        self.assertEqual([item[0] for item in calls], ["phase", "generate", "phase", "history", "phase", "table"])
        self.assertEqual(calls[1], ("generate", "nativeUndefined", "nativeUndefined"))

    def test_typed_numeric_transport_is_decimal_without_binary_float_calculation(self):
        self.assertEqual(MODULE.com_number(196492, 3, lambda value: value), Decimal("196.492"))
        self.assertEqual(MODULE.com_number(1234567891, 2, lambda value: value), Decimal("12345678.91"))
        self.assertTrue(MODULE.decimal_matches(196.492, {"integer":196492,"scale":3}))
        self.assertFalse(MODULE.decimal_matches(196.493, {"integer":196492,"scale":3}))
        calls = []
        self.assertIsNone(MODULE.com_undefined(lambda value: calls.append(value)))
        self.assertEqual(calls, [None])
    def test_typed_date_uses_com_date_factory_without_global_native_date_method(self):
        calls = []
        result = MODULE.com_date("2026-11-29", lambda value: calls.append(value) or value)
        self.assertEqual(result, dt.datetime(2026, 11, 29, tzinfo=dt.timezone.utc))
        self.assertEqual(result.utcoffset(), dt.timedelta(0))
        self.assertEqual(calls, [dt.datetime(2026, 11, 29, tzinfo=dt.timezone.utc)])
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="wirehouse-native-seed-")
        self.addCleanup(self.directory.cleanup)
        self.namespace = str(uuid.uuid5(uuid.NAMESPACE_DNS, "wirehouse-native-seed-unit"))
        self.row = {"metadata": "Catalog.АР_Счетчики", "key": "meter", "logicalId": str(uuid.uuid5(uuid.UUID(self.namespace), "meter")), "description": "Водомер", "fields": {"НомерСчетчика": "ПУ-101"}, "method": "CreateItem"}
        self.seed = {"namespace": self.namespace, "rows": [self.row]}
        self.path = Path(self.directory.name) / "checkpoint.json"
        self.journal = MODULE.Journal(self.path, self.namespace, ("file", "d:\\private\\rental-copy"))

    def test_create_then_repeat_preserves_without_rewrite(self):
        adapter = Adapter()
        first = MODULE.execute(self.seed, adapter, self.journal)
        self.assertEqual(first["created"], 1)
        self.assertFalse(first["allRequirementsPassed"])
        count = len([c for c in adapter.calls if c[0] == "Write"])
        second = MODULE.execute(self.seed, adapter, self.journal)
        self.assertEqual(second["preserved"], 1)
        self.assertEqual(count, len([c for c in adapter.calls if c[0] == "Write"]))

    def test_uncertain_write_recovers_exact_guid_without_reposting(self):
        adapter = Adapter()
        adapter.fail_after_write = True
        with self.assertRaisesRegex(MODULE.SeedError, "OUTCOME_UNKNOWN"):
            MODULE.execute(self.seed, adapter, self.journal)
        self.assertEqual(self.journal.data["entries"]["meter"]["status"], "write_outcome_unknown")
        reopened = MODULE.Journal(self.path, self.namespace, ("file", "d:\\private\\rental-copy"))
        result = MODULE.execute(self.seed, adapter, reopened)
        self.assertEqual(result["preserved"], 1)
        self.assertEqual(len([c for c in adapter.calls if c[0] == "Write"]), 1)

    def test_absent_unknown_write_requires_explicit_review_and_preserves_redacted_cause(self):
        class Refusing(Adapter):
            refuse = True
            def write(self, obj, row):
                if self.refuse: raise RuntimeError('Native refused Write; Pwd="private-value"; Token=secret-value; field required')
                return super().write(obj, row)
            def write_diagnostics(self):
                return {"userMessages": ["Native cancellation detail"]}
        adapter = Refusing()
        with self.assertRaisesRegex(MODULE.SeedError, "NATIVE_WRITE_OUTCOME_UNKNOWN"):
            MODULE.execute(self.seed, adapter, self.journal)
        failure = self.journal.data["entries"]["meter"]["writeFailures"][0]
        self.assertEqual(failure["exceptionType"], "RuntimeError")
        self.assertIn("field required", failure["nativeDiagnostic"])
        self.assertNotIn("private-value", failure["nativeDiagnostic"])
        self.assertNotIn("secret-value", failure["nativeDiagnostic"])
        self.assertEqual(failure["phase"]["phase"], "write_native_object")
        self.assertEqual(failure["userMessages"], ["Native cancellation detail"])
        adapter.refuse = False
        with self.assertRaisesRegex(MODULE.SeedError, "UNKNOWN_NATIVE_WRITE_REQUIRES_REVIEW"):
            MODULE.execute(self.seed, adapter, self.journal)
        self.assertFalse(adapter.records)
        result = MODULE.execute(self.seed, adapter, self.journal, retry_absent_unknown={"meter"})
        self.assertEqual(result["created"], 1)
        self.assertEqual(self.journal.data["entries"]["meter"]["writeFailures"], [failure])

    def test_uncertain_conflicting_object_is_not_adopted(self):
        adapter = Adapter()
        adapter.fail_after_write = True
        with self.assertRaises(MODULE.SeedError):
            MODULE.execute(self.seed, adapter, self.journal)
        adapter.records[self.row["logicalId"]].definition["description"] = "Чужой прибор"
        with self.assertRaisesRegex(MODULE.SeedError, "CONTENT_CONFLICT"):
            MODULE.execute(self.seed, adapter, self.journal)

    def test_existing_progress_is_preserved_without_reset(self):
        adapter = Adapter()
        MODULE.execute(self.seed, adapter, self.journal)
        adapter.records[self.row["logicalId"]].definition["description"] = "Изменено в демонстрации"
        result = MODULE.execute(self.seed, adapter, self.journal)
        self.assertEqual(result["preserved"], 1)
        self.assertTrue(self.journal.data["entries"]["meter"]["existingProgressPreserved"])
        self.assertEqual(adapter.records[self.row["logicalId"]].definition["description"], "Изменено в демонстрации")

    def test_unowned_guid_changed_recipe_and_wrong_copy_fail_closed(self):
        adapter = Adapter()
        adapter.records[self.row["logicalId"]] = Record(self.row)
        with self.assertRaisesRegex(MODULE.SeedError, "UNOWNED_NATIVE_GUID"):
            MODULE.execute(self.seed, adapter, self.journal)
        adapter.records.clear()
        MODULE.execute(self.seed, adapter, self.journal)
        changed = copy.deepcopy(self.seed)
        changed["rows"][0]["description"] = "Другая версия набора"
        with self.assertRaisesRegex(MODULE.SeedError, "CHECKPOINT_CONTENT_CONFLICT"):
            MODULE.execute(changed, adapter, self.journal)
        with self.assertRaisesRegex(MODULE.SeedError, "CHECKPOINT_SCOPE_MISMATCH"):
            MODULE.Journal(self.path, self.namespace, ("file", "d:\\original-base"))

    def test_partial_tranche_does_not_claim_completion(self):
        adapter = Adapter()
        result = MODULE.execute(self.seed, adapter, self.journal, max_new=0)
        self.assertEqual(result["created"], 0)
        self.assertFalse(result["completedSelectedRows"])
        self.assertEqual(adapter.calls, [("find", "meter")])

    def test_owned_date_repair_is_explicit_and_keeps_before_image(self):
        row = {**self.row, "metadata": "Catalog.ДоговорыКонтрагентов", "fields": {"Дата": {"kind": "date", "iso": "2026-05-01"}}}
        seed = {**self.seed, "rows": [row]}
        journal = self.journal
        class DateAdapter(Adapter):
            def can_repair_contract_date(self, obj, expected):
                return expected["metadata"] == "Catalog.ДоговорыКонтрагентов"
            def contract_date_before(self, obj):
                return "2026-04-30T00:00:00"
            def repair_contract_date(self, obj, expected):
                self.calls.append(("repair", expected["key"]))
                self.definition_before_write = copy.deepcopy(journal.data["entries"][expected["key"]]["repair"])
                obj.definition = copy.deepcopy(expected)
        adapter = DateAdapter()
        wrong = copy.deepcopy(row)
        wrong["fields"]["Дата"]["iso"] = "2026-04-30"
        adapter.records[row["logicalId"]] = Record(wrong)
        journal.update(row["key"], definitionHash=MODULE.digest(row), status="intent", nativeId=row["logicalId"])
        with self.assertRaisesRegex(MODULE.SeedError, "NATIVE_CONTENT_CONFLICT"):
            MODULE.execute(seed, adapter, journal)
        result = MODULE.execute(seed, adapter, journal, repair_owned_contract_date=True)
        self.assertEqual(result["preserved"], 1)
        self.assertEqual(adapter.definition_before_write["status"], "authorized_repair_intent")
        receipt = journal.data["entries"][row["key"]]["repair"]
        self.assertEqual(receipt["status"], "verified")
        self.assertEqual(receipt["before"], "2026-04-30T00:00:00")
        self.assertEqual(receipt["expectedCalendarDate"], "2026-05-01")

    def test_carry_preserves_only_matching_confirmed_definitions_and_verifies_dropped_intent_absence(self):
        other = {**self.row, "key": "structure", "logicalId": str(uuid.uuid5(uuid.UUID(self.namespace), "structure")), "fields": {}}
        seed = {**self.seed, "rows": [self.row, other]}
        previous = copy.deepcopy(self.journal.data)
        previous["entries"] = {"meter": {"definitionHash": MODULE.digest(self.row), "status": "created", "nativeId": self.row["logicalId"]}, "structure": {"definitionHash": "old-folder-definition", "status": "intent", "nativeId": other["logicalId"]}}
        adapter = Adapter()
        result = MODULE.carry_checkpoint(seed, adapter, self.journal, previous)
        self.assertEqual(result["preservedEntries"], 1)
        self.assertEqual(result["omittedUnwrittenIntents"][0]["key"], "structure")
        self.assertEqual(set(self.journal.data["entries"]), {"meter"})
        self.assertEqual(adapter.calls, [("find", "structure")])
        self.assertEqual(previous["entries"]["structure"]["status"], "intent")

    def test_carry_rejects_changed_created_definitions_or_existing_unconfirmed_guid(self):
        previous = copy.deepcopy(self.journal.data)
        previous["entries"]["meter"] = {"definitionHash": "old-definition", "status": "created", "nativeId": self.row["logicalId"]}
        with self.assertRaisesRegex(MODULE.SeedError, "CARRY_CHANGED_CREATED_RECORD"):
            MODULE.carry_checkpoint(self.seed, Adapter(), self.journal, previous)
        previous["entries"]["meter"]["status"] = "intent"
        adapter = Adapter()
        adapter.records[self.row["logicalId"]] = Record(self.row)
        with self.assertRaisesRegex(MODULE.SeedError, "CARRY_CHANGED_RECORD_EXISTS"):
            MODULE.carry_checkpoint(self.seed, adapter, self.journal, previous)


if __name__ == "__main__":
    unittest.main()
