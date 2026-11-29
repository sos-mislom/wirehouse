import copy
import importlib.util
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("common_fixture_test", ROOT / "scripts/rental-demo/seed-native-common-meter.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class CommonFixturePlanTests(unittest.TestCase):
    def test_actual_configuration_must_match_before_any_native_write(self):
        metadata = SimpleNamespace(Name="АрендаИУправлениеНедвижимостью", Vendor='Фирма "ЭЛИАС"', Version="3.0.211.21/3.3.3.354")
        MODULE.require_rental_configuration(SimpleNamespace(Metadata=metadata))
        for field in ["Name", "Vendor", "Version"]:
            wrong = copy.copy(metadata)
            setattr(wrong, field, "different")
            with self.assertRaisesRegex(MODULE.SeedError, "EXACT_RENTAL_CONFIGURATION_REQUIRED"):
                MODULE.require_rental_configuration(SimpleNamespace(Metadata=wrong))

    @classmethod
    def setUpClass(cls):
        source = "import{createRentalDataset}from'./scripts/rental-demo/catalog.mjs';import{createNativeSeedPlan}from'./scripts/rental-demo/native-plan.mjs';let dataset=createRentalDataset();process.stdout.write(JSON.stringify({dataset,plan:createNativeSeedPlan(dataset)}))"
        raw = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", source], cwd=ROOT, encoding="utf-8"))
        cls.dataset = raw["dataset"]
        cls.parent = MODULE.base.build_seed(raw["dataset"], raw["plan"], tranche="medium")
        cls.receipt = {"namespace": cls.dataset["namespace"], "baseIdentityHash": "e" * 64, "entries": {row["key"]: {"definitionHash": MODULE.base.digest(row), "status": "created", "nativeId": row["logicalId"]} for row in cls.parent["rows"]}}

    def test_dedicated_service_two_normal_addenda_no_readings_or_parent_mutation(self):
        before = MODULE.base.digest(self.parent)
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt)
        self.assertEqual(plan, MODULE.build_plan(self.dataset, self.parent, self.receipt))
        self.assertEqual(MODULE.base.digest(self.parent), before)
        self.assertEqual(len(plan["rows"]), 4)
        self.assertEqual([row["metadata"] for row in plan["rows"][:2]], ["Catalog.АР_СпособыНачисленияАренднойПлаты", "Catalog.Номенклатура"])
        self.assertEqual(plan["rows"][0]["fields"]["Формула"], "[Ставка] * [Показатель]")
        agreements = plan["rows"][2:]
        self.assertTrue(all(row["metadata"] == "Document.АР_ДополнительноеСоглашение" and row["writeMode"] == "Posting" for row in agreements))
        self.assertEqual([row["nativeUtilityAgreement"]["variableRow"]["КоэффициентОтнесенияСчетчика"] for row in agreements], [MODULE.base.decimal(6, 1), MODULE.base.decimal(4, 1)])
        self.assertEqual(agreements[0]["nativeUtilityAgreement"]["variableRow"]["Счетчик"], agreements[1]["nativeUtilityAgreement"]["variableRow"]["Счетчик"])
        self.assertEqual(plan["nativeReadingWrites"], 0)
        self.assertFalse(plan["sharedAllocationProven"])
        self.assertTrue(all("TEST" not in row["description"] and "DEMO" not in row["description"] for row in plan["rows"]))

    def test_property_owned_meter_has_no_anchor_account_or_unit(self):
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt, lease_keys=["lease-1", "lease-2"])
        self.assertEqual(plan["meterMapping"]["scope"], "common")
        self.assertIsNone(plan["meterMapping"]["accountExternalId"])
        self.assertIsNone(plan["meterMapping"]["unitExternalId"])
        self.assertEqual(plan["meterMapping"]["initialValue"], 0)
        self.assertNotEqual(plan["expectedAllocations"][0]["unitReference"], plan["expectedAllocations"][1]["unitReference"])
        service = plan["meterMapping"]["serviceReference"]["logicalId"]
        self.assertNotIn(service, {row["logicalId"] for row in self.parent["rows"]})

    def test_lease_dates_source_and_owned_complete_receipt_are_required(self):
        for kwargs, code in [({"lease_keys": ["lease-1", "lease-6"]}, "COMMON_LEASE_OUTSIDE"), ({"lease_keys": ["lease-1", "lease-1"]}, "TWO_DISTINCT_COMMON_LEASES"), ({"period": "2027-01"}, "FUTURE_COMMON"), ({"period": "2026-13"}, "INVALID_COMMON_PERIOD"), ({"meter_key": "property-1-meter-1"}, "EXISTING_PROPERTY_COMMON")]:
            with self.assertRaisesRegex(MODULE.SeedError, code): MODULE.build_plan(self.dataset, self.parent, self.receipt, **kwargs)
        receipt = copy.deepcopy(self.receipt)
        receipt["entries"][next(iter(receipt["entries"]))]["status"] = "write_outcome_unknown"
        with self.assertRaisesRegex(MODULE.SeedError, "VERIFIED_COMPLETE_NATIVE_PARENT_REQUIRED"): MODULE.build_plan(self.dataset, self.parent, receipt)
        dataset = copy.deepcopy(self.dataset)
        dataset["records"]["leases"][0]["endDate"] = "2026-11-15"
        with self.assertRaisesRegex(MODULE.SeedError, "COMMON_LEASE_OUTSIDE"): MODULE.build_plan(dataset, self.parent, self.receipt, lease_keys=["lease-1", "lease-2"])

    def test_resolved_harness_fixture_uses_verified_native_ids_not_fictional_account(self):
        plan = MODULE.build_plan(self.dataset, self.parent, self.receipt)
        class Resolver:
            def resolve(self, reference): return "native:" + reference["logicalId"]
            def native_id(self, reference): return reference
        fixture = MODULE.resolved_fixture(plan, Resolver())
        self.assertIsNone(fixture["meter"]["accountExternalId"])
        self.assertIsNone(fixture["meter"]["unitExternalId"])
        self.assertTrue(fixture["meter"]["externalId"].startswith("native:"))
        self.assertEqual([item["coefficient"] for item in fixture["expectedAllocations"]], [0.6, 0.4])
        self.assertTrue(all(item["contractId"].startswith("native:") for item in fixture["expectedAllocations"]))
        self.assertFalse(fixture["configured"])
        self.assertFalse(fixture["sharedAllocationProven"])


if __name__ == "__main__": unittest.main()
