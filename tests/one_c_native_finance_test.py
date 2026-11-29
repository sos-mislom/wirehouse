"""Finance plan/journal policy tests, without any native application calls."""
import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("native_finance_seed", ROOT / "scripts/rental-demo/seed-native-finance.py")
finance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(finance)


def seed():
    return {"namespace": "ef2c55f8-03b1-44cc-973f-f7c59c5331c6", "rows": [{
        "metadata": "Document.АР_ЗаключениеДоговораАренды", "key": "rental-document/active",
        "logicalId": "f3591d88-a137-48c3-b4a1-78d4a58e462f", "fields": {"ДатаОкончанияДоговора": {"iso": "2027-10-31"}}}]}


class Adapter:
    def __init__(self):
        self.rows = {}
        self.writes = 0
        self.aliases = {}
        self.fail_after_write = False

    def find(self, row):
        return self.rows.get(row["logicalId"])

    def create(self, row):
        return {"nativeId": row["logicalId"], "amount": "100.00", "posted": True}

    def write(self, obj, row):
        self.writes += 1
        self.rows[row["logicalId"]] = obj
        if self.fail_after_write:
            raise RuntimeError("simulated lost native return")

    def readback(self, obj, row):
        return copy.deepcopy(obj)


class NativeFinanceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.plan = finance.build_plan(seed(), ["2026-10"], include_deposit=False)
        self.plan["rows"] = self.plan["rows"][:1]
        self.journal = finance.base.Journal(Path(self.directory.name) / "checkpoint.json", self.plan["namespace"], ["file", "copy"])

    def test_plan_uses_distinct_stable_native_guids_and_standard_operation_order(self):
        first = finance.build_plan(seed(), ["2026-10", "2026-09"])
        second = finance.build_plan(seed(), ["2026-09", "2026-10"])
        self.assertEqual(first, second)
        self.assertEqual(len({r["logicalId"] for r in first["rows"]}), len(first["rows"]))
        self.assertEqual([r["operation"] for r in first["rows"]][-5:], ["deposit_unit", "deposit_service", "deposit_constant", "deposit_invoice", "payment"])
        self.assertFalse(first["productionWrites"])
        self.assertFalse(first["externalCalls"])

    def test_native_transaction_checks_full_readback_before_commit_and_rolls_back_rejection(self):
        events = []
        class App:
            def BeginTransaction(self): events.append("begin")
            def CommitTransaction(self): events.append("commit")
            def RollbackTransaction(self): events.append("rollback")
        adapter = object.__new__(finance.FinanceAdapter)
        adapter.app = App()
        adapter.write = lambda obj, row: events.append("write")
        adapter.find = lambda row: {"posted": True}
        def readback(obj, row):
            events.append("verify")
            if row.get("wrongScope"):
                raise finance.SeedError("NATIVE_FINANCE_SCOPE_MISMATCH")
            return obj
        adapter.readback = readback
        self.assertEqual(adapter.write_verified({}, {}), {"posted": True})
        self.assertEqual(events, ["begin", "write", "verify", "commit"])
        events.clear()
        with self.assertRaisesRegex(finance.SeedError, "NATIVE_FINANCE_SCOPE_MISMATCH"):
            adapter.write_verified({}, {"wrongScope": True})
        self.assertEqual(events, ["begin", "write", "verify", "rollback"])

    def test_payment_preparation_selects_exact_contract_before_vendor_fill(self):
        text = (ROOT / "scripts/rental-demo/seed-native-finance.py").read_text("utf-8")
        payment = text.split('if operation == "payment":', 1)[1].split('elif operation == "deposit_agreement":', 1)[0]
        self.assertLess(payment.index('for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]'), payment.index("obj.Fill(ref)"))
        self.assertIn('line.ДоговорКонтрагента = basis.ДоговорКонтрагента', payment)
        self.assertIn("self.validate_payment_scope(obj, row, basis=basis, native_basis=native_basis)", payment)

    def test_deposit_service_uses_current_vendor_vat_kind_not_removed_catalog_attribute(self):
        text = (ROOT / "scripts/rental-demo/seed-native-finance.py").read_text("utf-8")
        self.assertNotIn("obj.СтавкаНДС =", text)
        self.assertIn("obj.ВидСтавкиНДС = self.app.Enums.ВидыСтавокНДС.ВидСтавкиДляНоменклатуры(self.app.Enums.СтавкиНДС.БезНДС)", text)
        self.assertIn("self.app.XMLString(obj.ВидСтавкиНДС)", text)

    def test_interrupted_write_intent_without_native_fact_cannot_be_retried(self):
        row = self.plan["rows"][0]
        self.journal.update(row["key"], definitionHash=finance.digest(row), status="write_intent", nativeId=row["logicalId"], metadata=row["metadata"])
        adapter = Adapter()
        with self.assertRaisesRegex(finance.SeedError, "UNRESOLVED_NATIVE_FINANCE_WRITE_OUTCOME"):
            finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 0)

    def test_explicit_lease_selection_is_exact_and_preserves_original_default_plan(self):
        source = seed()
        other = copy.deepcopy(source["rows"][0])
        other.update(key="rental-document/other", logicalId="b867748d-7b7a-4d87-a251-707f3f7efa08")
        source["rows"].append(other)
        original = finance.build_plan(source, ["2026-10"], include_deposit=False)
        selected_first = finance.build_plan(source, ["2026-10"], include_deposit=False, lease_key=source["rows"][0]["key"])
        selected = finance.build_plan(source, ["2026-10"], include_deposit=False, lease_key=other["key"])
        self.assertEqual(original, selected_first)
        self.assertEqual(selected["rows"][0]["lease"], other)
        self.assertNotEqual(original["rows"][0]["logicalId"], selected["rows"][0]["logicalId"])
        with self.assertRaisesRegex(finance.SeedError, "EXACT_MANIFEST_LEASE_KEY_REQUIRED"):
            finance.build_plan(source, ["2026-10"], lease_key="missing")

    def test_explicit_lease_requires_same_complete_confirmed_native_parent(self):
        source = seed(); plan = finance.build_plan(source, ["2026-10"], include_deposit=False)
        identity = ["file", "copy"]
        row = source["rows"][0]
        parent = {"namespace": plan["namespace"], "baseIdentityHash": finance.digest(identity), "entries": {
            row["key"]: {"status": "created", "definitionHash": finance.digest(row), "nativeId": row["logicalId"], "metadata": row["metadata"]}}}
        finance.require_complete_native_parent(source, plan, parent, identity)
        changed = copy.deepcopy(parent); changed["entries"][row["key"]]["metadata"] = "Document.Unrelated"
        with self.assertRaisesRegex(finance.SeedError, "CONFIRMED_MANIFEST_LEASE_REQUIRED"):
            finance.require_complete_native_parent(source, plan, changed, identity)
        source["rows"].append({"key": "catalog/not-finished", "logicalId": "missing"})
        with self.assertRaisesRegex(finance.SeedError, "COMPLETE_CONFIRMED_NATIVE_PARENT_REQUIRED"):
            finance.require_complete_native_parent(source, plan, parent, identity)

    def test_subset_carry_keeps_only_exact_confirmed_intersection_and_copies_old_evidence(self):
        adapter = Adapter(); finance.execute(self.plan, adapter, self.journal)
        old = copy.deepcopy(self.journal.data)
        extra = copy.deepcopy(next(iter(old["entries"].values())))
        old["entries"]["accrual/other-lease/2026-09"] = extra
        immutable = copy.deepcopy(old)
        destination = finance.base.Journal(Path(self.directory.name) / "next" / "checkpoint.json", self.plan["namespace"], ["file", "copy"])
        carry = finance.carry_selected_checkpoint(self.plan, adapter, destination, old)
        self.assertEqual(carry["preservedEntries"], 1)
        self.assertEqual(len(carry["excludedConfirmedEntries"]), 1)
        self.assertEqual(old, immutable)
        self.assertEqual(finance.json.loads(destination.filename.with_name("carry-source.private.json").read_text("utf8")), old)
        self.assertEqual(finance.execute(self.plan, adapter, destination)["created"], 0)
        self.assertEqual(adapter.writes, 1)

    def test_subset_carry_refuses_any_unknown_write_changed_content_or_corrupt_proof(self):
        adapter = Adapter(); finance.execute(self.plan, adapter, self.journal)
        old = copy.deepcopy(self.journal.data)
        for mode in ["unknown", "changed", "corrupt"]:
            value = copy.deepcopy(old)
            entry = next(iter(value["entries"].values()))
            if mode == "unknown":
                value["entries"]["outside-selected-plan"] = {**entry, "status": "write_outcome_unknown"}
            elif mode == "changed": entry["definitionHash"] = "changed"
            else: entry["snapshot"]["amount"] = "0.01"
            destination = finance.base.Journal(Path(self.directory.name) / mode / "checkpoint.json", self.plan["namespace"], ["file", "copy"])
            with self.assertRaises(finance.SeedError):
                finance.carry_selected_checkpoint(self.plan, adapter, destination, value)
            self.assertEqual(destination.data["entries"], {})

    def test_termination_requires_separate_selected_native_lease(self):
        with self.assertRaisesRegex(finance.SeedError, "SEPARATE_TERMINATION_LEASE_REQUIRED"):
            finance.build_plan(seed(), ["2026-10"], termination_key="rental-document/active")
        source = seed()
        source["rows"].append({"metadata": "Document.АР_ЗаключениеДоговораАренды", "key": "rental-document/closed", "logicalId": "5a4d8b9c-e431-46b2-8508-c96435576bc4", "fields": {"ДатаОкончанияДоговора": {"iso": "2026-10-31"}}})
        result = finance.build_plan(source, ["2026-10"], termination_key="rental-document/closed")
        self.assertEqual(result["rows"][-1]["date"], "2026-10-31")

    def test_unknown_native_return_is_read_back_and_never_reposted(self):
        adapter = Adapter()
        adapter.fail_after_write = True
        with self.assertRaisesRegex(finance.SeedError, "NATIVE_FINANCE_WRITE_OUTCOME_UNKNOWN"):
            finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 1)
        self.assertEqual(self.journal.data["entries"][self.plan["rows"][0]["key"]]["status"], "write_outcome_unknown")
        adapter.fail_after_write = False
        result = finance.execute(self.plan, adapter, self.journal)
        self.assertEqual((result["created"], result["preserved"], adapter.writes), (0, 1, 1))

    def test_unowned_existing_guid_or_changed_saved_content_fails_without_write(self):
        adapter = Adapter()
        row = self.plan["rows"][0]
        adapter.rows[row["logicalId"]] = adapter.create(row)
        with self.assertRaisesRegex(finance.SeedError, "UNOWNED_NATIVE_FINANCE_GUID_EXISTS"):
            finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 0)
        adapter.rows.clear()
        finance.execute(self.plan, adapter, self.journal)
        adapter.rows[row["logicalId"]]["amount"] = "101.00"
        with self.assertRaisesRegex(finance.SeedError, "NATIVE_FINANCE_CONTENT_CHANGED"):
            finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 1)

    def test_definition_conflict_and_zero_write_limit_are_preserved(self):
        adapter = Adapter()
        self.assertEqual(finance.execute(self.plan, adapter, self.journal, max_new=0)["created"], 0)
        self.assertEqual(adapter.writes, 0)
        finance.execute(self.plan, adapter, self.journal)
        changed = copy.deepcopy(self.plan)
        changed["rows"][0]["date"] = "2026-09-30"
        with self.assertRaisesRegex(finance.SeedError, "FINANCE_CHECKPOINT_CONTENT_CONFLICT"):
            finance.execute(changed, adapter, self.journal)
        self.assertEqual(adapter.writes, 1)

    def test_periods_and_money_are_explicit_and_decimal(self):
        self.assertEqual(finance.period_dates("2028-02"), ("2028-02-01", "2028-02-29"))
        self.assertEqual(finance.money("0.105"), "0.11")
        with self.assertRaisesRegex(finance.SeedError, "INVALID_FINANCE_PERIOD"):
            finance.period_dates("October")

    def test_native_numeric_transport_reuses_explicit_decimal_variant_not_com_global(self):
        adapter = finance.FinanceAdapter(SimpleNamespace(), {}, {})
        with patch.object(finance.base, "com_number", side_effect=lambda value, scale: (value, scale)):
            value, scale = adapter.number("11200.51")
        self.assertEqual(str(value), "11200.51")
        self.assertEqual(scale, 0)

    def test_bootstrap_is_only_for_explicit_seed_owned_organization_and_configuration(self):
        source = seed()
        with self.assertRaisesRegex(finance.SeedError, "EXPLICIT_SEEDED_ORGANIZATION_REQUIRED"):
            finance.build_plan(source, ["2026-10"], bootstrap=True)
        organization = finance.base.reference("Catalog.Организации", "5d218983-9c2b-5a0a-ad92-13b12ef45005")
        source["rows"][0]["fields"]["Организация"] = organization
        with self.assertRaisesRegex(finance.SeedError, "ONLY_MANIFEST_OWNED_ORGANIZATION"):
            finance.build_plan(source, ["2026-10"], bootstrap=True)
        source["rows"].append({"metadata": organization["metadata"], "logicalId": organization["logicalId"], "key": "organization/north"})
        plan = finance.build_plan(source, ["2026-10"], bootstrap=True)
        config = [r for r in plan["rows"] if r["operation"] == "configuration"]
        self.assertEqual({r["metadata"].split(".")[1] for r in config}, finance.CONFIGURATION_REGISTERS)
        self.assertTrue(all(r["dimensions"]["Организация"] == organization for r in config))
        self.assertTrue(all(r["effectiveOn"] == "2026-01-01" for r in config))
        native_policy = next(r for r in config if r["metadata"].endswith(".УчетнаяПолитика"))
        self.assertEqual(native_policy["fields"], {})
        self.assertTrue(native_policy["requireExistingConfiguration"])
        self.assertTrue(native_policy["preserveNativeDefaults"])
        self.assertTrue(all(r["metadata"].startswith("InformationRegister.") for r in config))
        self.assertFalse(any(r["metadata"].startswith(("AccountingRegister.", "AccumulationRegister.")) for r in plan["rows"]))
        self.assertEqual(plan["rows"][0]["operation"], "fictional_bank")
        source["prerequisiteRefs"] = {"organization/site": organization}
        source["rows"][0]["fields"]["Организация"] = {"kind": "resolved_prerequisite", "key": "organization/site"}
        self.assertEqual(finance.build_plan(source, ["2026-10"], bootstrap=True)["rows"], plan["rows"])

    def test_fictional_accounts_have_valid_control_digits_and_no_network(self):
        for correspondent, prefix in [(False, "40702810000000000001"), (True, "30101810000000000001")]:
            value = finance.fictional_bank_account(prefix, "044599001", correspondent=correspondent)
            control = "099" if correspondent else "001"
            self.assertEqual(len(value), 20)
            self.assertEqual(sum(int(c) * (7, 1, 3)[i % 3] for i, c in enumerate(control + value)) % 10, 0)
            self.assertEqual(value, finance.fictional_bank_account(prefix, "044599001", correspondent=correspondent))

    def test_missing_unknown_write_is_not_automatically_submitted_again(self):
        adapter = Adapter()
        row = self.plan["rows"][0]
        self.journal.update(row["key"], definitionHash=finance.digest(row), status="write_outcome_unknown")
        with self.assertRaisesRegex(finance.SeedError, "UNRESOLVED_NATIVE_FINANCE_WRITE_OUTCOME"):
            finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 0)

    def test_matching_configuration_adoption_still_requires_exact_readback(self):
        row = self.plan["rows"][0]
        row["reuseMatchingConfiguration"] = True
        adapter = Adapter()
        adapter.rows[row["logicalId"]] = adapter.create(row)
        with patch.object(adapter, "readback", side_effect=finance.SeedError("NATIVE_CONFIGURATION_VALUE_CONFLICT")):
            with self.assertRaisesRegex(finance.SeedError, "NATIVE_CONFIGURATION_VALUE_CONFLICT"):
                finance.execute(self.plan, adapter, self.journal)
        self.assertEqual(adapter.writes, 0)

    def test_rub_resolves_by_actual_code_and_explicit_no_vat_conflicts_fail(self):
        currency_id = "9a9b7c41-fbbd-49ee-bb26-e764a34dc660"
        currency = SimpleNamespace(IsEmpty=lambda: False, Code="643", UUID=lambda: currency_id)
        finder = unittest.mock.Mock(return_value=currency)
        app = SimpleNamespace(Catalogs=SimpleNamespace(Валюты=SimpleNamespace(FindByCode=finder)), String=str)
        source = seed()
        source["prerequisiteRefs"] = {"organization/site-org": finance.base.reference("Catalog.Организации", "5d218983-9c2b-5a0a-ad92-13b12ef45005")}
        values, proof = finance.resolve_finance_prerequisites(app, source, {"values": {}})
        self.assertEqual(values["currency/RUB"]["logicalId"], currency_id)
        self.assertEqual(values["taxRate/site-org"]["name"], "БезНДС")
        self.assertEqual(proof["businessWrites"], 0)
        finder.assert_called_once_with("643")
        with self.assertRaisesRegex(finance.SeedError, "APPROVED_RUB_REFERENCE_CONFLICT"):
            finance.resolve_finance_prerequisites(app, source, {"values": {"currency/RUB": finance.base.reference("Catalog.Валюты", "8c35cad8-644d-467e-8069-c10e94291e81")}})

    def test_deposit_uses_separate_explicit_dated_addendum_without_rewriting_original(self):
        source = seed()
        original = copy.deepcopy(source)
        plan = finance.build_plan(source, ["2026-10"], deposit_amount_minor=2400000)
        row = plan["rows"][0]
        self.assertEqual((row["operation"], row["date"], row["amountMinor"]), ("deposit_agreement", "2026-10-01", 2400000))
        self.assertEqual(row["metadata"], "Document.АР_ДополнительноеСоглашение")
        self.assertNotEqual(row["logicalId"], source["rows"][0]["logicalId"])
        self.assertEqual(source, original)
        with self.assertRaisesRegex(finance.SeedError, "INVALID_EXPLICIT_FICTIONAL_DEPOSIT_AMOUNT"):
            finance.build_plan(source, ["2026-10"], include_deposit=False, deposit_amount_minor=2400000)

    def test_carry_keeps_confirmed_snapshots_and_refuses_changed_confirmed_definition(self):
        adapter = Adapter()
        finance.execute(self.plan, adapter, self.journal)
        previous = copy.deepcopy(self.journal.data)
        next_journal = finance.base.Journal(Path(self.directory.name) / "next.json", self.plan["namespace"], ["file", "copy"])
        finance.base.carry_checkpoint(self.plan, adapter, next_journal, previous)
        self.assertEqual(next_journal.data["entries"], previous["entries"])
        self.assertEqual(finance.execute(self.plan, adapter, next_journal)["preserved"], 1)
        changed = copy.deepcopy(self.plan)
        changed["rows"][0]["date"] = "2026-09-30"
        rejected = finance.base.Journal(Path(self.directory.name) / "rejected.json", self.plan["namespace"], ["file", "copy"])
        with self.assertRaisesRegex(finance.SeedError, "CARRY_CHANGED_CREATED_RECORD"):
            finance.base.carry_checkpoint(changed, adapter, rejected, previous)
        self.assertEqual(adapter.writes, 1)

    def test_filling_rejection_preserves_same_session_messages_before_any_write(self):
        adapter = Adapter()
        adapter.write_diagnostics = unittest.mock.Mock(return_value={"userMessages": ["Не заполнен счет учета расчетов"]})
        with patch.object(adapter, "create", side_effect=finance.SeedError("NATIVE_FINANCE_CHECK_FILLING_REJECTED")):
            with self.assertRaisesRegex(finance.SeedError, "NATIVE_FINANCE_CHECK_FILLING_REJECTED"):
                finance.execute(self.plan, adapter, self.journal)
        adapter.write_diagnostics.assert_called_once_with()
        entry = self.journal.data["entries"][self.plan["rows"][0]["key"]]
        self.assertEqual(entry["status"], "prepare_failed")
        self.assertEqual(entry["prepareFailures"][0]["userMessages"], ["Не заполнен счет учета расчетов"])
        self.assertEqual(adapter.writes, 0)
        self.assertEqual(finance.execute(self.plan, adapter, self.journal)["created"], 1)
        self.assertEqual(adapter.writes, 1)
        self.assertEqual(len(self.journal.data["entries"][self.plan["rows"][0]["key"]]["prepareFailures"]), 1)

    def test_receivable_and_advance_header_inputs_are_actual_chart_lookups_for_vendor_manager(self):
        fields = {}
        lookup = unittest.mock.Mock(side_effect=lambda code: SimpleNamespace(code=code, IsEmpty=lambda: False))
        app = SimpleNamespace(NewObject=lambda kind: SimpleNamespace(Insert=lambda name, value: fields.update({name: value})), ChartsOfAccounts=SimpleNamespace(Хозрасчетный=SimpleNamespace(FindByCode=lookup)))
        adapter = finance.FinanceAdapter(app, {}, {})
        adapter.buyer_accounts()
        self.assertEqual({name: ref.code for name, ref in fields.items()}, {"СчетРасчетовПокупателя": "62.01", "СчетАвансовПокупателя": "62.02"})
        self.assertEqual([call.args for call in lookup.call_args_list], [("62.01",), ("62.02",)])

    def test_deposit_invoice_uses_confirmed_owned_bank_without_overwriting_org_default(self):
        text = (ROOT / "scripts/rental-demo/seed-native-finance.py").read_text("utf-8")
        invoice = text.split('obj.ВидОперации = self.app.Enums.АР_ВидыОперацийСчетНаАренду.ОплатаДепозита', 1)[1]
        self.assertLess(invoice.index('obj.СчетОрганизации = self.bank(basis.Организация)'), invoice.index('obj.CheckFilling()'))
        self.assertIn('NATIVE_DEPOSIT_INVOICE_BANK_SCOPE_MISMATCH', text)
        self.assertNotIn('Организация.ОсновнойБанковскийСчет =', text)


if __name__ == "__main__":
    unittest.main()
