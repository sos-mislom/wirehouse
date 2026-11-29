"""Explicit fixture repair intent/transaction policy; no COM/native calls."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("owned_repair", ROOT / "scripts/rental-demo/repair-native-payment.py")
repair = importlib.util.module_from_spec(spec); spec.loader.exec_module(repair)


class Collection:
    def __init__(self, values): self.values = values
    def Count(self): return len(self.values)
    def Get(self, index): return self.values[index]


class RepairTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.events = []
        self.row = {"key": "payment/owned", "logicalId": "owned-guid", "metadata": "Document.Payment"}
        self.obj = SimpleNamespace(foo="wrong-contract", Number="00017", Ref="owned-guid", Date="date")
        self.obj.CheckFilling = lambda: True
        self.bindings = {"planHash": "p", "checkpointHash": "c", "parentCheckpointHash": "m", "baseIdentityHash": "copy"}
        owner = self
        class App:
            Metadata = SimpleNamespace(Documents=SimpleNamespace(Payment=SimpleNamespace(Attributes=Collection([SimpleNamespace(Name="foo")]), TabularSections=Collection([]))))
            def BeginTransaction(self): owner.events.append("begin"); self.before = owner.obj.foo
            def CommitTransaction(self): owner.events.append("commit")
            def RollbackTransaction(self): owner.events.append("rollback"); owner.obj.foo = self.before
        self.app = App()
        self.adapter = SimpleNamespace(create=lambda row: SimpleNamespace(foo="correct-contract", Date="date"), find=lambda row: self.obj,
                                       validate_payment_scope=lambda obj, row: self.events.append("scope"),
                                       write=lambda obj, row: self.events.append("write"), native_id=lambda ref: ref,
                                       readback=lambda obj, row: {"nativeId": obj.Ref, "posted": True, "contract": obj.foo}, write_diagnostics=lambda: {})
        self.patches = [patch.object(repair, "ALLOWED", self.root),
                        patch.object(repair, "context", lambda app, command: (self.adapter, self.row, self.obj, self.bindings)),
                        patch.object(repair, "snapshot", lambda adapter, obj, row: {"foo": obj.foo, "dataVersion": obj.foo})]
        for item in self.patches: item.start(); self.addCleanup(item.stop)
        self.command = {"repairPlanPath": str(self.root / "repair-plan.json"), "repairCheckpointPath": str(self.root / "repair-checkpoint.json")}

    def test_prepare_is_readonly_and_repair_preserves_guid_number_and_commits_last(self):
        before = self.obj.foo
        receipt = repair.probe(self.app, self.command)
        self.assertEqual(receipt["nativeBusinessWrites"], 0)
        self.assertEqual(self.obj.foo, before); self.assertEqual(self.events, [])
        result = repair.execute(self.app, self.command)
        self.assertTrue(result["complete"]); self.assertEqual(result["nativeBusinessWrites"], 1)
        self.assertEqual(self.obj.Ref, "owned-guid"); self.assertEqual(self.obj.Number, "00017")
        self.assertEqual(self.events, ["begin", "scope", "write", "commit"])
        self.events.clear()
        replay = repair.execute(self.app, self.command)
        self.assertTrue(replay["recoveredReadOnly"]); self.assertEqual(self.events, [])

    def test_whole_before_changed_or_original_journal_changed_blocks_before_native_write(self):
        repair.probe(self.app, self.command)
        self.obj.foo = "concurrent-change"
        with self.assertRaisesRegex(repair.base.SeedError, "NATIVE_REPAIR_BEFORE_CHANGED"):
            repair.execute(self.app, self.command)
        self.assertEqual(self.events, [])
        self.obj.foo = "wrong-contract"; self.bindings["checkpointHash"] = "changed-original"
        with self.assertRaisesRegex(repair.base.SeedError, "REPAIR_APPROVAL_BINDING_MISMATCH"):
            repair.execute(self.app, self.command)
        self.assertEqual(self.events, [])

    def test_failed_verified_posting_rolls_back_and_future_attempt_never_writes_again(self):
        repair.probe(self.app, self.command)
        def reject(obj, row): raise repair.base.SeedError("WRONG_NATIVE_LEDGER")
        self.adapter.readback = reject
        with self.assertRaisesRegex(repair.base.SeedError, "WRONG_NATIVE_LEDGER"):
            repair.execute(self.app, self.command)
        self.assertEqual(self.obj.foo, "wrong-contract")
        self.assertEqual(self.events, ["begin", "scope", "write", "rollback"])
        self.events.clear()
        with self.assertRaisesRegex(repair.base.SeedError, "WRONG_NATIVE_LEDGER"):
            repair.execute(self.app, self.command)
        self.assertEqual(self.events, [])
        self.assertEqual(json.loads(Path(self.command["repairCheckpointPath"]).read_text())["status"], "repair_outcome_unknown")


if __name__ == "__main__": unittest.main()
