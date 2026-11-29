"""Property-scoped common contract and durable acceptance guards, without COM."""
import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
s = importlib.util.spec_from_file_location("common_accept", ROOT / "scripts/rental-demo/accept-native-common.py")
common = importlib.util.module_from_spec(s); s.loader.exec_module(common)


def plan():
    return common.build_plan({"meter": {"externalId": "13494098-41b7-435b-a611-05c3967b4cc1", "propertyExternalId": "8b89e6cb-70fa-4a2a-a233-ccbb26c0afe7", "scope": "common", "resource": "water", "active": True, "accountExternalId": None, "unitExternalId": None}, "expectedAllocations": [{"contractId": "f29ced23-bdbb-49f7-89cf-f977a8ea65dd", "unitId": "493d6a77-eb3a-4055-9e45-04d530d777fb", "coefficient": .6}, {"contractId": "a646795c-77a4-47bb-9eca-a521b47b7714", "unitId": "56787a1d-6ddb-4e4c-9412-b8c7ac0442a5", "coefficient": .4}]}, source_id="27701951-a6c5-4492-b9b4-146b8f3263b4", namespace="ef2c55f8-03b1-44cc-973f-f7c59c5331c6", period="2026-11", run_key="common-1")


class Adapter:
    def __init__(self):
        self.plan = plan(); self.fact = None; self.writes = 0; self.lose = False; self.commit = True
        self.state = {"nativeMeters": 24, "nativeAddenda": 16, "nativeReadingDocuments": 3, "nativeChargeRows": 3, "WH_Meters": 10, "WH_Inbox": 1, "WH_Readings": 0, "WH_NativeReadings": 0, "WH_WorkEvents": 1, "otherMeterHistoryHash": "unchanged", "profileHash": "unchanged"}
    def snapshot(self): return copy.deepcopy(self.state)
    def proof(self): return copy.deepcopy(self.fact)
    def verify(self, proof): return proof
    def call(self, method, message):
        if method == "ApplyMessage": raise common.BridgeError("NATIVE_COMMON_READING_NOT_CONFIGURED")
        if message["payload"]["accountExternalId"] is not None: raise common.BridgeError("NATIVE_COMMON_ACCOUNT_FORBIDDEN")
        if self.fact:
            if message != self.plan["message"]: raise common.BridgeError("MESSAGE_CONFLICT")
            return {"accepted": True, "duplicate": True}
        self.writes += 1
        if self.commit:
            self.fact = {"posted": True, "registerRows": 2, "allocations": self.plan["expectedAllocations"]}
            for key in ["nativeReadingDocuments", "WH_Inbox", "WH_Readings", "WH_NativeReadings"]: self.state[key] += 1
            self.state["nativeChargeRows"] += 2
        if self.lose: raise RuntimeError("lost return")
        return {"accepted": True, "duplicate": False}


class CommonTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.journal = common.base.Journal(Path(self.temp.name) / "checkpoint.json", plan()["namespace"], ["file", "copy"])
    def test_common_contract_has_no_synthetic_account_or_unit(self):
        value = plan(); self.assertIsNone(value["message"]["payload"]["accountExternalId"]); self.assertIsNone(value["meter"]["unitExternalId"])
        fixture = {"meter": copy.deepcopy(value["meter"]), "expectedAllocations": value["expectedAllocations"]}
        fixture["meter"]["accountExternalId"] = "anchor"
        with self.assertRaisesRegex(common.base.SeedError, "PROPERTY_OWNED_COMMON_METER_WITHOUT_ACCOUNT_REQUIRED"):
            common.build_plan(fixture, source_id=value["sourceId"], namespace=value["namespace"], period="2026-11", run_key="c")
    def test_candidate_replay_preserves_all_unrelated_facts_and_no_public_capability_claim(self):
        adapter = Adapter(); result = common.execute(adapter, self.journal)
        self.assertTrue(result["passed"]); self.assertFalse(result["capabilityChanges"]); self.assertFalse(result["crossSourceNegativeClaimed"])
        self.assertEqual(adapter.writes, 1)
        self.assertTrue(common.execute(adapter, self.journal)["passed"]); self.assertEqual(adapter.writes, 1)
    def test_unknown_commit_is_readback_only_and_unknown_absence_never_retries(self):
        adapter = Adapter(); adapter.lose = True
        with self.assertRaises(RuntimeError): common.execute(adapter, self.journal)
        adapter.lose = False; self.assertTrue(common.execute(adapter, self.journal)["passed"]); self.assertEqual(adapter.writes, 1)
        self.journal = common.base.Journal(Path(self.temp.name) / "missing.json", plan()["namespace"], ["file", "copy"])
        adapter = Adapter(); adapter.lose = True; adapter.commit = False
        with self.assertRaises(RuntimeError): common.execute(adapter, self.journal)
        with self.assertRaisesRegex(common.base.SeedError, "UNRESOLVED_COMMON_NATIVE_WRITE_OUTCOME"):
            common.execute(adapter, self.journal)
        self.assertEqual(adapter.writes, 1)
    def test_native_vendor_allocation_and_entire_scope_are_validated_before_posting(self):
        text = (ROOT / "integrations/one-c/src/RentalCommonMeters.bsl").read_text("utf8")
        store = text.split("Procedure StoreRentalCommonReading(", 1)[1].split("EndProcedure", 1)[0]
        self.assertLess(store.index("Doc.РаспределитьПоказанияСчетчиков()"), store.index("ValidateRentalCommonAllocations"))
        self.assertLess(store.index("ValidateRentalCommonAllocations"), store.index("Doc.Write(DocumentWriteMode.Posting)"))
        self.assertLess(store.index("Doc.Write(DocumentWriteMode.Posting)"), store.index("ValidateRentalCommonMovements"))
        self.assertNotIn('Record("WH_Accounts"', store)
        self.assertNotIn("Anchor", store)
        validate = text.split("Function ValidateRentalCommonAllocations(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('For Each Line In Doc["Показания"]', validate)
        for required in ["Settings.organizationId", "Unit.propertyExternalId <> Meter.propertyExternalId", "Lease.unitExternalId <> UnitId", "Seen.Get(AllocationKey)", 'Line["Счетчик"]', 'Line["ФактическоеНачало"]', 'Line["ФактическоеОкончание"]']:
            self.assertIn(required, validate)
        self.assertNotIn("Continue", validate)  # No silently discarded foreign rows.
        self.assertIn('RequireRentalRuble(Method["Валюта"])', validate)
        self.assertIn('Method["ПериодНачисления"] <> Enums["Периодичность"]["Месяц"]', validate)
        candidate = text.split("Function ApplyCommonReadingCandidate(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('Environment <> "test"', candidate); self.assertIn('IsInRole("WH_ExchangeAdmin")', candidate)
        profile = (ROOT / "integrations/one-c/src/NativeProfiles.bsl").read_text("utf8")
        self.assertIn('Result.Insert("nativeCommonMeterReadings", Profile = "rentestate30")', profile)
        self.assertNotRegex(validate, r"(?m)^\s*Key\s*=")

    def test_explicit_absent_retry_requires_exact_baseline_and_keeps_prior_outcome(self):
        adapter = Adapter(); adapter.lose = True; adapter.commit = False
        with self.assertRaises(RuntimeError): common.execute(adapter, self.journal)
        adapter.lose = False; adapter.commit = True
        adapter.state["nativeAddenda"] += 1
        with self.assertRaisesRegex(common.base.SeedError, "EXPLICIT_COMMON_RETRY_ABSENCE_NOT_PROVEN"):
            common.execute(adapter, self.journal, allow_absent_retry=True)
        adapter.state["nativeAddenda"] -= 1
        self.assertTrue(common.execute(adapter, self.journal, allow_absent_retry=True)["passed"])
        history = self.journal.data["entries"]["native-reading"]["retryHistory"]
        self.assertEqual(history[0]["previousStatus"], "outcome_unknown")
        self.assertTrue(history[0]["nativeProofAbsent"])


if __name__ == "__main__": unittest.main()
