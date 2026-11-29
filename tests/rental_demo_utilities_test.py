import copy
from decimal import Decimal
import importlib.util
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("rental_utilities_test", ROOT / "scripts/rental-demo/seed-native-utilities.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class UtilityPlanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        code = "import{createRentalDataset}from'./scripts/rental-demo/catalog.mjs';import{createNativeSeedPlan}from'./scripts/rental-demo/native-plan.mjs';let dataset=createRentalDataset();process.stdout.write(JSON.stringify({dataset,plan:createNativeSeedPlan(dataset)}))"
        raw = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", code], cwd=ROOT, encoding="utf-8"))
        cls.dataset = raw["dataset"]
        cls.parent = MODULE.base.build_seed(raw["dataset"], raw["plan"], tranche="medium")
        cls.receipt = {"namespace": cls.dataset["namespace"], "baseIdentityHash": "e" * 64, "entries": {row["key"]: {"definitionHash": MODULE.base.digest(row), "status": "created", "nativeId": row["logicalId"]} for row in cls.parent["rows"]}}

    def test_additive_native_agreements_preserve_all_confirmed_parent_definitions(self):
        before = MODULE.base.digest(self.parent)
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt)
        self.assertEqual(MODULE.base.digest(self.parent), before)
        self.assertEqual(len(plan["meterMappings"]), 5)
        self.assertFalse(plan["sharedAllocationProven"])
        self.assertFalse(plan["additionalFictionalMeters"])
        self.assertEqual(sum("nativeUtilityAgreement" in row for row in plan["rows"]), 5)
        self.assertTrue(all(row["metadata"] != "Document.АР_ЗаключениеДоговораАренды" for row in plan["rows"]))
        for row in plan["rows"]:
            if row.get("nativeUtilityAgreement"):
                self.assertEqual(row["nativeUtilityAgreement"]["variableRow"]["КоэффициентОтнесенияСчетчика"], {"kind": "decimal", "integer": 1, "scale": 0})

    def test_native_reading_reuses_parent_organization_counterparty_and_kind_prerequisites(self):
        values = MODULE.utility_prerequisites(self.parent)
        for organization in self.dataset["records"]["organizations"]:
            self.assertEqual(values["organization/" + organization["id"]], self.parent["prerequisiteRefs"]["organization/" + organization["id"]])
        for party in self.dataset["records"]["tenants"]:
            self.assertIn("counterparty/" + party["id"], values)
        self.assertEqual(values["contractKind/customer"]["name"], "СПокупателем")
        values.clear()
        self.assertTrue(self.parent["prerequisiteRefs"])

    def test_individual_heat_is_explicit_new_meter_not_a_relabelled_common_meter(self):
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt, individual_heating=True)
        self.assertEqual(len(plan["additionalFictionalMeters"]), 1)
        added = plan["additionalFictionalMeters"][0]
        self.assertEqual(added["scope"], "individual")
        self.assertTrue(added["accountId"])
        self.assertNotIn(added["id"], {meter["id"] for meter in self.dataset["records"]["meters"]})
        self.assertEqual(len(plan["meterMappings"]), 6)
        self.assertEqual(plan["unitEvidence"]["codes"], {"electricity": "245", "heating": "233"})
        self.assertTrue(all(item["meter"]["scope"] == "individual" for item in plan["meterMappings"]))

    def test_parent_receipts_and_contract_history_are_fail_closed(self):
        changed = copy.deepcopy(self.receipt)
        changed["entries"][next(iter(changed["entries"]))]["status"] = "write_outcome_unknown"
        with self.assertRaisesRegex(MODULE.SeedError, "VERIFIED_COMPLETE_NATIVE_PARENT_REQUIRED"):
            MODULE.build_plan(self.dataset, self.parent, changed)
        dataset = copy.deepcopy(self.dataset)
        next(meter for meter in dataset["records"]["meters"] if meter["resource"] == "electricity" and meter["accountId"])["unitId"] = dataset["records"]["units"][-1]["id"]
        with self.assertRaisesRegex(MODULE.SeedError, "DIRECT_NATIVE_UTILITY_CONTEXT_REQUIRED"):
            MODULE.build_plan(dataset, self.parent, self.receipt)
        dataset = copy.deepcopy(self.dataset)
        dataset["asOf"] = "2026-09-01"
        with self.assertRaisesRegex(MODULE.SeedError, "UTILITY_HISTORY_OUTSIDE_LEASE_OR_FUTURE"):
            MODULE.build_plan(dataset, self.parent, self.receipt)

    def test_generated_dates_are_current_or_historical_and_vendor_formula_is_explicit(self):
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt, individual_heating=True)
        for row in plan["rows"]:
            if row.get("nativeReading"):
                data = row["nativeReading"]
                self.assertLessEqual(data.get("postedOn", data["endsOn"]), self.dataset["asOf"])
            if row["metadata"] == "Catalog.АР_СпособыНачисленияАренднойПлаты":
                self.assertEqual(row["fields"]["Формула"], "[Ставка] * [Показатель]")

    def test_native_formula_readback_amount_is_checked_without_binary_finance_calculation(self):
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt)
        row = next(row for row in plan["rows"] if row.get("nativeReading"))
        values = row["nativeReading"]
        amount = Decimal(values["value"]["integer"] - values["previous"]["integer"]).scaleb(-3) * Decimal(row["expectedTariffMinor"]).scaleb(-2)
        line = SimpleNamespace(Сумма=amount)
        obj = SimpleNamespace(Показания=SimpleNamespace(Get=lambda _index: line))
        adapter = MODULE.UtilityAdapter(None, {}, {})
        with patch.object(MODULE.base.NativeAdapter, "verify", return_value=True):
            self.assertTrue(adapter.verify(obj, row))
            line.Сумма = amount + Decimal("0.01")
            self.assertFalse(adapter.verify(obj, row))


if __name__ == "__main__": unittest.main()
