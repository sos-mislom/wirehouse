"""Legal one-day service planning, durable retry and transaction guards; no COM."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("service_work_test", ROOT / "scripts/rental-demo/seed-native-service-work.py")
work = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(work)


class FixturePlanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = "import{createRentalDataset}from'./scripts/rental-demo/catalog.mjs';import{createNativeSeedPlan}from'./scripts/rental-demo/native-plan.mjs';let dataset=createRentalDataset();process.stdout.write(JSON.stringify({dataset,plan:createNativeSeedPlan(dataset)}))"
        raw = json.loads(subprocess.check_output([os.environ.get("NODE_BINARY", "node"), "--input-type=module", "-e", source], cwd=ROOT, encoding="utf-8"))
        cls.dataset = raw["dataset"]
        cls.parent = work.base.build_seed(cls.dataset, raw["plan"], tranche="medium")
        cls.receipt = {"namespace": cls.dataset["namespace"], "baseIdentityHash": "e" * 64, "entries": {row["key"]: {"definitionHash": work.base.digest(row), "status": "created", "nativeId": row["logicalId"]} for row in cls.parent["rows"]}}

    def test_deterministic_ordinary_piece_service_no_meter_no_recurring_fee(self):
        before = work.base.digest([self.dataset, self.parent, self.receipt])
        plan = work.build_plan(self.dataset, self.parent, self.receipt)
        self.assertEqual(plan, work.build_plan(self.dataset, self.parent, self.receipt))
        self.assertEqual(before, work.base.digest([self.dataset, self.parent, self.receipt]))
        self.assertEqual(len(plan["rows"]), 4)
        unit, method, service, agreement = plan["rows"]
        self.assertEqual(unit["reuseByCode"], "796")
        self.assertEqual(method["fields"]["Формула"], "0")
        self.assertEqual(service["description"], "Ремонт и обслуживание")
        self.assertTrue(service["fields"]["Услуга"])
        for name in ["АР_ПостояннаяЧастьОплаты", "АР_УслугаАренды", "АР_ОплачиваетсяАвансом"]: self.assertFalse(service["fields"][name])
        self.assertTrue(service["currentNoVat"])
        self.assertEqual(agreement["metadata"], "Document.АР_ДополнительноеСоглашение")
        self.assertEqual(agreement["writeMode"], "Posting")
        self.assertFalse(agreement["initializeWithFill"])
        fields = agreement["nativeServiceAgreement"]["variableRow"]
        self.assertEqual(fields["ДатаНачалаСрокаАренды"], fields["ДатаОкончанияСрокаАренды"])
        self.assertEqual(fields["ДатаНачалаСрокаАренды"]["iso"], self.dataset["asOf"])
        self.assertEqual(fields["Количество"], work.base.decimal(1))
        self.assertEqual(fields["Ставка"], work.base.decimal(0))
        self.assertNotIn("Счетчик", fields)
        self.assertNotIn("КоэффициентОтнесенияСчетчика", fields)
        self.assertNotIn("nativeUtilityAgreement", agreement)
        self.assertFalse(plan["configured"])
        self.assertFalse(plan["nativeServiceActCreated"])

    def test_scope_dates_and_confirmed_entire_parent_fail_closed(self):
        for kwargs, code in [({"lease_key": "missing"}, "EXACT_NATIVE_WORK_LEASE"), ({"work_day": "2027-01-01"}, "WORK_DAY_OUTSIDE"), ({"work_day": "2026-05-01"}, "WORK_DAY_OUTSIDE")]:
            with self.assertRaisesRegex(work.SeedError, code): work.build_plan(self.dataset, self.parent, self.receipt, **kwargs)
        draft = copy.deepcopy(self.dataset)
        next(lease for lease in draft["records"]["leases"] if lease["key"] == "lease-1")["stage"] = "draft"
        with self.assertRaisesRegex(work.SeedError, "WORK_DAY_OUTSIDE"): work.build_plan(draft, self.parent, self.receipt)
        for change in ["status", "definitionHash"]:
            receipt = copy.deepcopy(self.receipt)
            receipt["entries"][next(iter(receipt["entries"]))][change] = "wrong"
            with self.assertRaisesRegex(work.SeedError, "VERIFIED_COMPLETE_NATIVE_PARENT"): work.build_plan(self.dataset, self.parent, receipt)

    def test_profile_is_patch_and_never_replaces_other_finance_or_creates_act(self):
        plan = work.build_plan(self.dataset, self.parent, self.receipt)
        def resolve(ref):
            if ref["kind"] == "resolved_prerequisite": return resolve(self.parent["prerequisiteRefs"][ref["key"]])
            return "native:" + ref["logicalId"]
        adapter = SimpleNamespace(resolve=resolve, native_id=lambda ref: ref)
        result = work.resolved_fixture(plan, adapter)
        self.assertEqual(set(result["financePatch"]), {"organizationId", "nomenclatureId", "createActs"})
        self.assertTrue(result["financePatch"]["createActs"])
        self.assertTrue(result["financePatch"]["nomenclatureId"].startswith("native:"))
        self.assertTrue(result["mergeExistingFinanceRequired"])
        self.assertEqual(result["siteWorkLine"]["unit"], "шт")
        self.assertEqual(result["siteWorkLine"]["kind"], "service")
        self.assertFalse(result["configured"])
        self.assertFalse(result["nativeServiceActCreated"])

    def test_actual_configuration_is_required(self):
        metadata = SimpleNamespace(Name="АрендаИУправлениеНедвижимостью", Vendor='Фирма "ЭЛИАС"', Version="3.0.211.21/3.3.3.354")
        work.require_rental_configuration(SimpleNamespace(Metadata=metadata))
        for field in ["Name", "Vendor", "Version"]:
            bad = copy.copy(metadata); setattr(bad, field, "other")
            with self.assertRaisesRegex(work.SeedError, "EXACT_RENTAL_CONFIGURATION"): work.require_rental_configuration(SimpleNamespace(Metadata=bad))


class NativeBoundaryTests(unittest.TestCase):
    def test_actual_basis_must_match_manifest_org_contract_and_party(self):
        contract = SimpleNamespace(identity="contract", Owner="party", Организация="organization")
        adapter = work.ServiceWorkAdapter(None, {}, {}, {"contractReference": "expected-contract", "organizationReference": "expected-org"})
        adapter.resolve = lambda value: contract if value == "expected-contract" else "organization"
        adapter.native_id = lambda value: value.identity if isinstance(value, SimpleNamespace) else value
        basis = SimpleNamespace(ДоговорКонтрагента=contract, Организация="organization", Контрагент="party")
        adapter.require_basis_scope(basis)
        for field in ["ДоговорКонтрагента", "Организация", "Контрагент"]:
            wrong = copy.copy(basis); setattr(wrong, field, "foreign")
            with self.assertRaisesRegex(work.SeedError, "SOURCE_OR_CONTRACT_SCOPE"): adapter.require_basis_scope(wrong)

    def test_verify_and_monthly_probe_happen_before_commit_and_rollback_on_failure(self):
        for fail in [False, True]:
            events = []
            app = SimpleNamespace(BeginTransaction=lambda: events.append("begin"), CommitTransaction=lambda: events.append("commit"), RollbackTransaction=lambda: events.append("rollback"))
            adapter = work.ServiceWorkAdapter(app, {}, {}, {})
            adapter.write = lambda obj, row: events.append("normal_posting")
            adapter.find = lambda row: "posted-document"
            def readback(obj, row):
                events.append("protected_terms_and_monthly_zero_probe")
                if fail: raise work.SeedError("WORK_TERM_CAUSES_AUTOMATIC_MONTHLY_CHARGE")
                return {"posted": True}
            adapter.readback = readback
            if fail:
                with self.assertRaisesRegex(work.SeedError, "AUTOMATIC_MONTHLY"): adapter.write_verified("new", {})
                self.assertEqual(events, ["begin", "normal_posting", "protected_terms_and_monthly_zero_probe", "rollback"])
            else:
                self.assertEqual(adapter.write_verified("new", {}), {"posted": True})
                self.assertEqual(events, ["begin", "normal_posting", "protected_terms_and_monthly_zero_probe", "commit"])

    def test_lost_commit_recovery_reads_exact_owned_guid_without_second_write(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = work.base.Journal(Path(directory) / "checkpoint.json", "namespace", ["file", "copy"])
            row = {"key": "service-work/agreement", "logicalId": "exact-owned-guid", "metadata": "Document.АР_ДополнительноеСоглашение"}
            class Adapter:
                def __init__(self): self.obj = None; self.aliases = {}; self.writes = 0
                def find(self, row): return self.obj
                def create(self, row): return "new"
                def write_verified(self, obj, row): self.writes += 1; self.obj = "posted"; raise OSError("lost commit return")
                def readback(self, obj, row): return {"nativeId": row["logicalId"], "posted": True, "preservedTablesHash": "unchanged"}
                def write_diagnostics(self): return {"userMessages": []}
            adapter = Adapter()
            with self.assertRaisesRegex(work.SeedError, "WRITE_OUTCOME_UNKNOWN"): work.finance.execute({"rows": [row]}, adapter, journal)
            self.assertEqual(journal.data["entries"][row["key"]]["status"], "write_outcome_unknown")
            result = work.finance.execute({"rows": [row]}, adapter, journal)
            self.assertEqual(adapter.writes, 1)
            self.assertEqual(result["preserved"], 1)
            self.assertTrue(result["complete"])

    def test_unknown_absent_write_cannot_be_retried_blindly(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = work.base.Journal(Path(directory) / "checkpoint.json", "namespace", ["file", "copy"])
            row = {"key": "service-work/agreement", "logicalId": "exact", "metadata": "Document.АР_ДополнительноеСоглашение"}
            journal.update(row["key"], definitionHash=work.base.digest(row), status="write_outcome_unknown")
            adapter = SimpleNamespace(find=lambda row: None)
            with self.assertRaisesRegex(work.SeedError, "UNRESOLVED_NATIVE_FINANCE_WRITE_OUTCOME"): work.finance.execute({"rows": [row]}, adapter, journal)


if __name__ == "__main__": unittest.main()
