"""Owned fixture signature selection and durable lost-return recovery, no COM."""
import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
s = importlib.util.spec_from_file_location("signature_fixture", ROOT / "scripts/rental-demo/sign-native-contracts.py")
sig = importlib.util.module_from_spec(s); s.loader.exec_module(sig)


class Adapter:
    def __init__(self): self.signed = False; self.hash = "immutable-fields"; self.calls = 0; self.lose = False; self.commit = True
    def snapshot(self, row): return {"nativeId": row["nativeId"], "signed": self.signed, "protectedFieldsHash": self.hash}
    def sign(self, row, before):
        self.calls += 1
        if self.commit: self.signed = True
        if self.lose: raise RuntimeError("lost return")
        return self.snapshot(row)


class SignatureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.plan = {"namespace": "fixture", "rows": [{"key": "contract/one", "nativeId": "native-one"}]}
        self.journal = sig.base.Journal(Path(self.temp.name) / "checkpoint.json", "fixture", ["file", "copy"])

    def test_normal_signature_changes_only_owned_requested_flag_and_repeats_without_write(self):
        adapter = Adapter(); result = sig.execute(self.plan, adapter, self.journal)
        self.assertEqual(result["signedNormally"], 1)
        self.assertEqual(sig.execute(self.plan, adapter, self.journal)["preserved"], 1)
        self.assertEqual(adapter.calls, 1)

    def test_lost_return_recovers_by_readback_without_second_write(self):
        adapter = Adapter(); adapter.lose = True
        with self.assertRaises(RuntimeError): sig.execute(self.plan, adapter, self.journal)
        self.assertEqual(self.journal.data["entries"]["contract/one"]["status"], "outcome_unknown")
        adapter.lose = False
        self.assertEqual(sig.execute(self.plan, adapter, self.journal)["preserved"], 1)
        self.assertEqual(adapter.calls, 1)

    def test_unknown_absent_outcome_and_unrelated_changes_are_never_retried(self):
        adapter = Adapter(); adapter.lose = True; adapter.commit = False
        with self.assertRaises(RuntimeError): sig.execute(self.plan, adapter, self.journal)
        with self.assertRaisesRegex(sig.base.SeedError, "UNRESOLVED_NATIVE_SIGNATURE_OUTCOME"):
            sig.execute(self.plan, adapter, self.journal)
        adapter.hash = "changed"
        with self.assertRaisesRegex(sig.base.SeedError, "NATIVE_SIGNATURE_CHECKPOINT_CHANGED"):
            sig.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.calls, 1)

    def test_dataset_selection_includes_only_native_live_or_signed_stages(self):
        rows = [{"key": "owner", "logicalId": "owner", "metadata": "Catalog.Контрагенты"}, {"key": "organization", "logicalId": "organization", "metadata": "Catalog.Организации"}]
        leases = []
        for index, stage in enumerate(["active", "signed", "prolongation", "formed", "draft", "terminated"]):
            key = str(index)
            leases.append({"key": key, "stage": stage, "accountingMaster": "one_c"})
            rows.append({"key": "contract/" + key, "logicalId": key, "metadata": "Catalog.ДоговорыКонтрагентов", "fields": {"Владелец": {"kind": "reference", "logicalId": "owner"}, "Организация": {"kind": "reference", "logicalId": "organization"}, "Номер": key}})
        parent = {"namespace": "n", "rows": rows}
        checkpoint = {"namespace": "n", "baseIdentityHash": "b", "entries": {r["key"]: {"status": "created", "definitionHash": sig.base.digest(r), "nativeId": r["logicalId"]} for r in rows}}
        result = sig.build_plan({"namespace": "n", "records": {"leases": leases}}, parent, checkpoint)
        self.assertEqual([r["key"] for r in result["rows"]], ["contract/0", "contract/1", "contract/2"])
        checkpoint["entries"]["owner"]["status"] = "intent"
        with self.assertRaisesRegex(sig.base.SeedError, "COMPLETE_CONFIRMED_NATIVE_PARENT_REQUIRED"):
            sig.build_plan({"namespace": "n", "records": {"leases": leases}}, parent, checkpoint)


if __name__ == "__main__": unittest.main()
