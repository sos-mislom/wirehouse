"""Separate configuration approval/adoption; no COM or native sessions."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("deposit_configuration", ROOT / "scripts/rental-demo/configure-native-deposit.py")
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)


class DepositTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name).resolve(); self.events = []; self.current = "vendor"
        self.row = {"key": "deposit/constant", "serviceId": "owned", "operation": "deposit_constant"}
        self.bindings = {"planHash": "p", "parentCheckpointHash": "m", "baseIdentityHash": "copy", "namespace": "owned", "definitionHash": module.base.digest(self.row)}
        self.checkpoint = {"entries": {}}
        self.command = {name: str(root / (name + ".json")) for name in ["configurationPlanPath", "configurationCheckpointPath", "parentCheckpointPath", "checkpointPath", "adoptionBeforeCheckpointPath"]}
        for name in ["parentCheckpointPath", "checkpointPath"]: module.base.save_json(Path(self.command[name]), self.checkpoint)
        owner = self
        class Constant:
            def Set(self, value): owner.events.append("set"); owner.current = value
        class App:
            Constants = SimpleNamespace(**{module.finance.DEPOSIT_CONSTANT: Constant()})
            def ValueToStringInternal(self, value): return value
            def BeginTransaction(self): owner.events.append("begin"); self.before = owner.current
            def CommitTransaction(self): owner.events.append("commit")
            def RollbackTransaction(self): owner.events.append("rollback"); owner.current = self.before
        self.app = App()
        self.adapter = SimpleNamespace(find=lambda row: SimpleNamespace(value=self.current), readback=lambda obj, row: {"nativeId": obj.value, "valueVerified": True})
        self.before = {"actual": {"nativeId": "vendor"}, "expected": {"nativeId": "owned"}, "value": "vendor", "postedDepositInvoices": 0}
        approved = {**self.bindings, "before": self.before, "beforeHash": module.base.digest(self.before), "sourceProofHash": "owned-service-proof"}
        module.base.save_json(Path(self.command["configurationPlanPath"]), approved)
        def context(app, command):
            return self.adapter, self.row, "owned", module.load(command["checkpointPath"]), self.bindings
        def snapshot(*args): return {**self.before, "actual": {"nativeId": self.current}, "value": self.current}
        self.patches = [patch.object(module, "ALLOWED", root), patch.object(module, "context", context), patch.object(module, "snapshot", snapshot)]
        for item in self.patches: item.start(); self.addCleanup(item.stop)

    def test_normal_set_readback_commit_then_separate_receipt_adoption(self):
        old = Path(self.command["checkpointPath"]).read_bytes()
        result = module.execute(self.app, self.command)
        self.assertEqual(self.events, ["begin", "set", "commit"])
        self.assertEqual(result["nativeConfigurationWrites"], 1)
        self.assertEqual(Path(self.command["checkpointPath"]).read_bytes(), old)
        adopted = module.adopt(self.app, self.command)
        self.assertTrue(adopted["adopted"])
        self.assertEqual(Path(self.command["adoptionBeforeCheckpointPath"]).read_bytes(), old)
        value = module.load(self.command["checkpointPath"])["entries"]["deposit/constant"]
        self.assertEqual(value["nativeId"], "owned")
        self.assertEqual(value["configurationReceiptHash"], result["receiptHash"])
        self.assertFalse(module.adopt(self.app, self.command)["adopted"])

    def test_before_change_blocks_without_set_and_unconfirmed_receipt_cannot_adopt(self):
        self.current = "foreign"
        with self.assertRaisesRegex(module.base.SeedError, "NATIVE_CONFIGURATION_BEFORE_CHANGED"):
            module.execute(self.app, self.command)
        self.assertEqual(self.events, [])
        module.base.save_json(Path(self.command["configurationCheckpointPath"]), {"status": "configuration_outcome_unknown"})
        with self.assertRaisesRegex(module.base.SeedError, "CONFIRMED_CONFIGURATION_RECEIPT_REQUIRED"):
            module.adopt(self.app, self.command)

    def test_unknown_native_outcome_never_sends_another_set(self):
        original = self.app.CommitTransaction
        def fail(): raise RuntimeError("unknown commit transport")
        self.app.CommitTransaction = fail
        with self.assertRaisesRegex(RuntimeError, "unknown commit"):
            module.execute(self.app, self.command)
        self.assertEqual(self.current, "vendor")
        self.events.clear(); self.app.CommitTransaction = original
        with self.assertRaisesRegex(module.base.SeedError, "CONFIGURATION_OUTCOME_UNRESOLVED_NO_RETRY"):
            module.execute(self.app, self.command)
        self.assertEqual(self.events, [])
        self.current = "owned"
        self.assertTrue(module.execute(self.app, self.command)["recoveredReadOnly"])
        self.assertEqual(self.events, [])


if __name__ == "__main__": unittest.main()
