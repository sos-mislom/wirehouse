"""No COM: exercise ownership, lost-return recovery and native-fact invariants."""
import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("meter_acceptance", ROOT / "scripts/rental-demo/accept-native-meter.py")
acceptance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acceptance)


def plan():
    binding = {"externalId": "8c2a45af-5f86-418f-b1cd-ced587f043b1", "scope": "individual", "resource": "water", "active": True,
               "propertyExternalId": "baf04b76-0187-4f72-943d-c5962448f359", "unitExternalId": "56787a1d-6ddb-4e4c-9412-b8c7ac0442a5",
               "accountExternalId": "native-account-1", "serviceId": "493d6a77-eb3a-4055-9e45-04d530d777fb"}
    mapping = {"profile": {"meters": [binding]}, "accounts": [{"externalId": "native-account-1", "status": "active"}]}
    return acceptance.build_plan(mapping, [{"externalId": binding["externalId"], "tariff": 62.5}],
        namespace="ef2c55f8-03b1-44cc-973f-f7c59c5331c6", source_id="27701951-a6c5-4492-b9b4-146b8f3263b4", run_key="water-1", as_of="2026-11-29")


class Adapter:
    def __init__(self):
        self.plan = plan()
        self.state = {"nativeMeters": 24, "nativeAddenda": 14, "nativeReadingDocuments": 49,
                      "WH_Meters": 9, "WH_Inbox": 3, "WH_Readings": 2, "WH_NativeReadings": 2, "WH_WorkEvents": 0,
                      "oldMeter": {"id": self.plan["originalMeterId"], "deleted": False, "historyHash": "history", "historyRows": 3}}
        self.registration_fact = self.reading_fact = None
        self.calls = []
        self.lose_registration_reply = False
        self.commit_registration = True
        self.mutate_on_duplicate = False

    def snapshot(self): return copy.deepcopy(self.state)
    def registration(self): return copy.deepcopy(self.registration_fact)
    def reading(self): return copy.deepcopy(self.reading_fact)
    def verify_registration(self, value):
        if value != self.registration_fact: raise AssertionError("wrong registration")
        return value
    def verify_reading(self, value):
        if value != self.reading_fact: raise AssertionError("wrong reading")
        return value
    def call(self, method, source, environment, payload):
        self.calls.append(method)
        self.assert_scope = (source, environment)
        payload = acceptance.json.loads(payload)
        if method == "RegisterRentalMeter":
            if self.registration_fact:
                if payload != self.plan["registration"]: raise acceptance.BridgeError("MESSAGE_CONFLICT")
                if self.mutate_on_duplicate: self.state["nativeMeters"] += 1
                return {"accepted": True, "duplicate": True}
            if self.commit_registration:
                self.registration_fact = {"meterId": self.plan["registration"]["catalog"]["externalId"], "posted": True}
                for key in ["nativeMeters", "nativeAddenda", "WH_Meters", "WH_Inbox", "WH_WorkEvents"]: self.state[key] += 1
            if self.lose_registration_reply: raise RuntimeError("lost native return")
        elif method == "ApplyMessage":
            if payload == self.plan["priorMonthRejected"]: raise acceptance.BridgeError("NATIVE_METER_NOT_COMMISSIONED")
            if self.reading_fact: return {"accepted": True, "duplicate": True}
            self.reading_fact = {"meterId": self.plan["registration"]["catalog"]["externalId"], "posted": True, "registerRows": 1}
            for key in ["nativeReadingDocuments", "WH_Inbox", "WH_Readings", "WH_NativeReadings"]: self.state[key] += 1
        else: raise AssertionError(method)
        return {"accepted": True, "duplicate": False}


class AcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.journal = acceptance.base.Journal(Path(self.temp.name) / "checkpoint.json", plan()["namespace"], ["file", "copy"])

    def test_plan_is_stable_additional_meter_current_month_and_previous_month(self):
        value = plan()
        self.assertEqual(value, plan())
        self.assertNotEqual(value["registration"]["catalog"]["externalId"], value["originalMeterId"])
        self.assertEqual(value["firstReading"]["payload"]["period"], "2026-11")
        self.assertEqual(value["priorMonthRejected"]["payload"]["period"], "2026-10")
        self.assertEqual(value["firstReading"]["payload"]["value"], 1.234)
        self.assertFalse(value["photoWorkflowClaimed"])
        self.assertFalse(value["capabilityChanges"])

    def test_actual_executor_enforces_counts_preserved_history_and_exact_replays(self):
        adapter = Adapter()
        result = acceptance.execute(adapter, self.journal)
        self.assertTrue(result["passed"])
        self.assertEqual(result["before"]["oldMeter"], result["after"]["oldMeter"])
        self.assertEqual(len(adapter.calls), 6)
        self.assertEqual(adapter.assert_scope, (adapter.plan["sourceId"], "test"))
        calls_before = len(adapter.calls)
        again = acceptance.execute(adapter, self.journal)
        self.assertTrue(again["passed"])
        self.assertEqual(len(adapter.calls), calls_before)

    def test_lost_native_return_recovers_by_readback_without_second_registration(self):
        adapter = Adapter(); adapter.lose_registration_reply = True
        with self.assertRaisesRegex(RuntimeError, "lost native return"):
            acceptance.execute(adapter, self.journal)
        self.assertEqual(self.journal.data["entries"]["registration"]["status"], "outcome_unknown")
        adapter.lose_registration_reply = False
        self.assertTrue(acceptance.execute(adapter, self.journal)["passed"])
        self.assertEqual(adapter.calls.count("RegisterRentalMeter"), 3)  # create + explicit duplicate + conflict

    def test_unknown_absent_write_is_not_retried(self):
        adapter = Adapter(); adapter.commit_registration = False; adapter.lose_registration_reply = True
        with self.assertRaises(RuntimeError): acceptance.execute(adapter, self.journal)
        with self.assertRaisesRegex(acceptance.base.SeedError, "UNRESOLVED_ACCEPTANCE_NATIVE_OUTCOME"):
            acceptance.execute(adapter, self.journal)
        self.assertEqual(adapter.calls.count("RegisterRentalMeter"), 1)

    def test_unowned_native_fact_or_changed_plan_never_claims_pass(self):
        adapter = Adapter(); adapter.registration_fact = {"posted": True}
        with self.assertRaisesRegex(acceptance.base.SeedError, "UNOWNED_ACCEPTANCE_NATIVE_FACT_EXISTS"):
            acceptance.execute(adapter, self.journal)
        self.assertEqual(adapter.calls, [])
        adapter.registration_fact = None
        acceptance.execute(adapter, self.journal)
        adapter.plan["asOf"] = "2026-11-30"
        with self.assertRaisesRegex(acceptance.base.SeedError, "METER_ACCEPTANCE_PLAN_CONFLICT"):
            acceptance.execute(adapter, self.journal)

    def test_duplicate_with_extra_native_write_is_detected(self):
        adapter = Adapter(); adapter.mutate_on_duplicate = True
        with self.assertRaisesRegex(acceptance.base.SeedError, "REPLAY_OR_REJECTION_CHANGED_NATIVE_FACTS"):
            acceptance.execute(adapter, self.journal)
        self.assertNotIn("first-reading", self.journal.data["entries"])

    def test_explicit_absent_registration_retry_preserves_failure_history_and_checks_all_baseline_fields(self):
        adapter = Adapter(); adapter.commit_registration = False; adapter.lose_registration_reply = True
        with self.assertRaises(RuntimeError): acceptance.execute(adapter, self.journal)
        adapter.state["oldMeter"]["historyHash"] = "changed"
        with self.assertRaisesRegex(acceptance.base.SeedError, "EXPLICIT_REGISTRATION_RETRY_ABSENCE_NOT_PROVEN"):
            acceptance.execute(adapter, self.journal, allow_absent_registration_retry=True)
        adapter.state["oldMeter"]["historyHash"] = "history"; adapter.commit_registration = True; adapter.lose_registration_reply = False
        self.assertTrue(acceptance.execute(adapter, self.journal, allow_absent_registration_retry=True)["passed"])
        retry = self.journal.data["entries"]["registration"]["retryHistory"][0]
        self.assertEqual(retry["previousStatus"], "outcome_unknown")
        self.assertTrue(retry["nativeProofAbsent"])
        self.assertEqual(len(self.journal.data["entries"]["registration"]["attemptFailures"]), 1)

    def test_saved_profile_and_stream_hashes_are_required_on_explicit_retry(self):
        adapter = Adapter(); metadata = {"existingProfileHash": "profile", "WH_StreamsHash": "stream", "WH_SnapshotsHash": "snapshot"}
        adapter.stable_metadata = lambda: copy.deepcopy(metadata)
        adapter.commit_registration = False; adapter.lose_registration_reply = True
        with self.assertRaises(RuntimeError): acceptance.execute(adapter, self.journal)
        metadata["WH_StreamsHash"] = "changed"
        with self.assertRaisesRegex(acceptance.base.SeedError, "EXPLICIT_REGISTRATION_RETRY_METADATA_CHANGED"):
            acceptance.execute(adapter, self.journal, allow_absent_registration_retry=True)
        self.assertTrue(self.journal.data["stableMetadataOriginalCaptured"])


if __name__ == "__main__": unittest.main()
