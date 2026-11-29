"""Pure period selection and multi-journal ownership merge; no native calls."""
import copy
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
s = importlib.util.spec_from_file_location("finance_batch", ROOT / "scripts/rental-demo/prepare-native-finance-batch.py")
batch = importlib.util.module_from_spec(s); s.loader.exec_module(batch)


class BatchTests(unittest.TestCase):
    def test_only_full_completed_months_inside_lease_are_selected(self):
        self.assertEqual(batch.past_full_periods({"key": "lease", "startDate": "2026-05-01", "endDate": "2027-12-31"}, "2026-11-29"), ["2026-09", "2026-10"])
        self.assertEqual(batch.past_full_periods({"key": "historical", "startDate": "2026-03-01", "endDate": "2026-08-31"}, "2026-11-29"), ["2026-07", "2026-08"])
        with self.assertRaisesRegex(batch.base.SeedError, "TWO_PAST_FULL_NATIVE_LEASE_PERIODS_REQUIRED"):
            batch.past_full_periods({"key": "new", "startDate": "2026-10-15", "endDate": "2026-12-31"}, "2026-11-29")

    def checkpoint(self, key):
        proof = {"nativeId": key, "posted": True}
        return {"namespace": "n", "baseIdentityHash": "copy", "entries": {key: {"nativeId": key, "definitionHash": "definition", "snapshot": proof, "snapshotHash": batch.base.digest(proof), "status": "created"}}}

    def test_merge_retains_all_immutable_provenance_and_exact_matching_shared_refs(self):
        first, second = self.checkpoint("one"), self.checkpoint("two")
        second["entries"]["one"] = {**first["entries"]["one"], "status": "preserved"}
        before = copy.deepcopy([first, second]); merged = batch.merge_confirmed([first, second])
        self.assertEqual(set(merged["entries"]), {"one", "two"})
        self.assertEqual(merged["sourceCheckpoints"], before)
        self.assertEqual([first, second], before)

    def test_conflicting_or_uncertain_native_fact_cannot_become_owned_by_merge(self):
        first, second = self.checkpoint("one"), self.checkpoint("one")
        for field, value in [("status", "write_outcome_unknown"), ("definitionHash", "changed"), ("snapshotHash", "corrupt")]:
            candidate = copy.deepcopy(second); candidate["entries"]["one"][field] = value
            with self.assertRaises(batch.base.SeedError): batch.merge_confirmed([first, candidate])


if __name__ == "__main__": unittest.main()
