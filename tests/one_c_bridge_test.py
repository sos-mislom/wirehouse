import json
import importlib.util
import io
import copy
import os
from contextlib import redirect_stdout
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
import wirehouse_bridge as bridge_module
from wirehouse_bridge import BridgeError, Config, Worker, Native, load_env, parse_json


class FakeNative:
    def __init__(self, error=None):
        self.calls = []
        self.error = error
        self.outgoing = None
        self.incoming_kinds = None

    def call(self, name, *args):
        self.calls.append((name, args))
        if name == "AdapterInfo":
            return json.dumps({'schemaVersion': 1, **({'incomingKinds': self.incoming_kinds} if self.incoming_kinds is not None else {})})
        if name == "InspectState":
            return '{}'
        if name == "ClaimOutgoing":
            row, self.outgoing = self.outgoing, None
            return json.dumps(row)
        if name == "ApplyMessage":
            if self.error:
                raise BridgeError(self.error)
            return '{"accepted":true,"duplicate":true}'


class FakeTransport:
    def __init__(self):
        self.calls = []
        self.environment = "test"
        self.items = [{"id": "row-1", "sourceId": "source-1", "messageId": "reading-1", "kind": "readings", "payload": {}}]
        self.incoming_status = "applied"
        self.outgoing_kinds = ["readings"]

    def call(self, suffix, data=None):
        self.calls.append((suffix, data))
        if suffix == "/capabilities":
            return {"sourceId": "source-1", "environment": self.environment, "schemaVersion": 1, "incomingKinds": ["accounts"], "outgoingKinds": self.outgoing_kinds}
        if suffix == "/outbox/claim":
            return {"items": self.items}
        if suffix == "/messages":
            return {"status": self.incoming_status}
        return {}


def meter_registration_payload():
    external = "1493ffcd-3a87-48cc-8190-9f03582859df"
    return {
        "schemaVersion": 1,
        "catalog": {"externalId": external, "version": 1, "propertyExternalId": "property-1",
                    "unitExternalId": "unit-1", "name": "Новый водосчётчик", "resource": "water",
                    "scope": "individual", "serialNumber": "DEMO-NEW", "initialValue": 0,
                    "tariff": 50, "active": True},
        "binding": {"externalId": external, "accountExternalId": "account-1", "initialValue": 0, "active": True},
    }


class RegistrationNative(FakeNative):
    def __init__(self):
        super().__init__()
        self.version = "0.3.0"
        self.auto_export = True
        self.bindings = {}
        self.catalogs = {}
        self.catalog_error = None
        self.meter_error = None

    def call(self, name, *args):
        if name == "AdapterInfo":
            self.calls.append((name, args))
            return json.dumps({"schemaVersion": 1, "adapterVersion": self.version, "autoExport": self.auto_export,
                               "outgoingKinds": ["accounts"], "incomingKinds": ["readings", "work_results", "work_reopened", "service_acts"]})
        if name == "PutMeter":
            self.calls.append((name, args))
            if self.meter_error:
                raise BridgeError(self.meter_error)
            value = json.loads(args[2])
            old = self.bindings.get(value["externalId"])
            if old and (old["accountExternalId"] != value["accountExternalId"] or old["initialValue"] != value["initialValue"]):
                raise BridgeError("METER_IDENTITY_IMMUTABLE")
            self.bindings[value["externalId"]] = value
            return None
        if name == "PutCatalog":
            self.calls.append((name, args))
            if self.catalog_error:
                raise BridgeError(self.catalog_error)
            self.catalogs[json.loads(args[3])["externalId"]] = json.loads(args[3])
            return None
        return super().call(name, *args)


class BridgeTests(unittest.TestCase):
    def registration_worker(self):
        native = RegistrationNative()
        transport = FakeTransport()
        transport.outgoing_kinds = ["readings", "work_results", "work_reopened", "service_acts", "meter_registrations"]
        transport.items = [{"id": "meter-row-1", "sourceId": "source-1", "messageId": "meter-registration-1", "kind": "meter_registrations", "payload": meter_registration_payload()}]
        return Worker(self.config, native, transport), native, transport

    def test_new_meter_registration_uses_two_exported_calls_and_acknowledges_only_after_both(self):
        worker, native, transport = self.registration_worker()
        result = worker.run_once()
        writes = [(name, args) for name, args in native.calls if name in ["PutMeter", "PutCatalog", "ApplyMessage"]]
        self.assertEqual([name for name, _ in writes], ["PutMeter", "PutCatalog"])
        self.assertEqual(writes[0][1][:2], ("source-1", "test"))
        self.assertEqual(writes[1][1][:3], ("source-1", "test", "meters"))
        self.assertEqual(json.loads(writes[0][1][2]), meter_registration_payload()["binding"])
        self.assertEqual(json.loads(writes[1][1][3]), meter_registration_payload()["catalog"])
        self.assertEqual(result["received"], 1)
        self.assertEqual(transport.calls[-1], ("/outbox/meter-row-1/ack", {"accepted": True}))
        self.assertIn("meter_registrations", next(data["kinds"] for suffix, data in transport.calls if suffix == "/outbox/claim"))

    def test_meter_registration_claims_are_gated_by_native_version_autoexport_and_remote_capability(self):
        for version, auto, remote in [("0.2.9", True, True), ("0.3.0", False, True), (None, True, True), ("0.3.0", True, False)]:
            with self.subTest(version=version, auto=auto, remote=remote):
                worker, native, transport = self.registration_worker()
                native.version, native.auto_export = version, auto
                transport.items = []
                if not remote:
                    transport.outgoing_kinds.remove("meter_registrations")
                worker.run_once()
                selected = next(data["kinds"] for suffix, data in transport.calls if suffix == "/outbox/claim")
                self.assertNotIn("meter_registrations", selected)
                self.assertFalse(any(name in ["PutMeter", "PutCatalog"] for name, _ in native.calls))

    def test_meter_registration_replays_after_partial_native_failure_without_creating_another_meter(self):
        worker, native, transport = self.registration_worker()
        native.catalog_error = "ONE_C_OPERATION_UNCERTAIN"
        with self.assertRaisesRegex(BridgeError, "ONE_C_OPERATION_UNCERTAIN"):
            worker.run_once()
        self.assertEqual(len(native.bindings), 1)
        self.assertEqual(len(native.catalogs), 0)
        self.assertFalse(any(suffix.endswith("/ack") for suffix, _ in transport.calls))
        original = copy.deepcopy(native.bindings)
        native.catalog_error = None
        self.assertEqual(worker.run_once()["received"], 1)
        self.assertEqual(native.bindings, original)
        self.assertEqual(len(native.catalogs), 1)
        self.assertEqual([name for name, _ in native.calls].count("PutMeter"), 2)

    def test_lost_meter_registration_ack_is_safe_to_replay(self):
        worker, native, transport = self.registration_worker()
        original_call = transport.call
        def lost_ack(suffix, data=None):
            if suffix.endswith("/ack"):
                raise BridgeError("CRM_UNAVAILABLE")
            return original_call(suffix, data)
        transport.call = lost_ack
        with self.assertRaisesRegex(BridgeError, "CRM_UNAVAILABLE"):
            worker.run_once()
        before = copy.deepcopy((native.bindings, native.catalogs))
        transport.call = original_call
        self.assertEqual(worker.run_once()["received"], 1)
        self.assertEqual((native.bindings, native.catalogs), before)

    def test_meter_registration_rejects_malformed_catalogs_and_mismatched_binding_without_native_writes(self):
        changes = [
            lambda p: p.update({"sourceId": "another-source"}),
            lambda p: p.update({"schemaVersion": True}),
            lambda p: p["catalog"].update({"unknown": 1}),
            lambda p: p["catalog"].update({"version": 2}),
            lambda p: p["catalog"].update({"resource": "gas"}),
            lambda p: p["binding"].update({"externalId": "other-meter"}),
            lambda p: p["binding"].update({"initialValue": 99}),
            lambda p: p["binding"].update({"active": False}),
            lambda p: p["binding"].update({"initialValue": float("nan")}),
            lambda p: p["catalog"].update({"tariff": -1}),
        ]
        for change in changes:
            with self.subTest(change=change):
                worker, native, transport = self.registration_worker()
                change(transport.items[0]["payload"])
                self.assertEqual(worker.run_once()["rejected"], 1)
                self.assertFalse(any(name in ["PutMeter", "PutCatalog", "ApplyMessage"] for name, _ in native.calls))
                self.assertEqual(transport.calls[-1], ("/outbox/meter-row-1/ack", {"accepted": False, "error": "INVALID_METER_REGISTRATION"}))

    def test_meter_registration_deterministic_identity_conflicts_are_visible_failures(self):
        for error, target in [("METER_IDENTITY_IMMUTABLE", "meter_error"), ("ACCOUNT_NOT_FOUND", "meter_error"), ("VERSION_CONFLICT", "catalog_error")]:
            with self.subTest(error=error):
                worker, native, transport = self.registration_worker()
                setattr(native, target, error)
                self.assertEqual(worker.run_once()["rejected"], 1)
                self.assertEqual(transport.calls[-1], ("/outbox/meter-row-1/ack", {"accepted": False, "error": error}))

    def test_cli_does_not_report_success_when_a_business_message_was_rejected(self):
        from types import SimpleNamespace
        for count in [0,1]:
            worker=SimpleNamespace(run_once=lambda:{'sent':0,'received':0,'duplicates':0,'rejected':count})
            with patch.object(sys,'argv',['wirehouse_bridge.py']),patch.object(bridge_module.Config,'from_env',return_value=self.config),patch.object(bridge_module,'Worker',return_value=worker),redirect_stdout(io.StringIO()) as output:
                code=bridge_module.main()
            self.assertEqual(code,1 if count else 0)
            self.assertEqual(json.loads(output.getvalue())['status'],'failed' if count else 'ok')
    def test_server_connection_and_mutually_exclusive_database_modes(self):
        config=Config("https://crm.example.invalid","source-1","production","x"*43,"",server="one-c.internal:1541",infobase='Accounting "A"',user='integration',password='local-test-only',connection_mode="batch")
        config.validate()
        from types import SimpleNamespace
        calls=[]
        application=SimpleNamespace(WH_Exchange=object())
        handle=SimpleNamespace(application=application,close=lambda:None)
        def connect(value,mode):
            self.assertEqual(mode,"batch")
            calls.append(value)
            return handle
        with patch.object(bridge_module,'connect_native',side_effect=connect): Native(config)
        self.assertEqual(calls,['Srvr="one-c.internal:1541";Ref="Accounting ""A""";Usr="integration";Pwd="local-test-only";'])
        with self.assertRaisesRegex(BridgeError,"INVALID_SERVER_DATABASE"):
            Config("https://crm.example.invalid","source-1","production","x"*43,"C:/database",server="one-c.internal",infobase="Accounting").validate()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        (Path(self.directory.name) / "1Cv8.1CD").touch()
        self.config = Config("http://127.0.0.1:19045", "source-1", "test", "x" * 43, self.directory.name)
        self.native = FakeNative()
        self.transport = FakeTransport()

    def worker(self):
        return Worker(self.config, self.native, self.transport)

    def test_ack_follows_native_commit_and_duplicates_are_success(self):
        result = self.worker().run_once()
        self.assertEqual((result["received"], result["duplicates"]), (1, 1))
        self.assertIn(("/outbox/claim", {"limit": 50, "kinds": ["readings"]}), self.transport.calls)
        self.assertIn(("/outbox/row-1/ack", {"accepted": True}), self.transport.calls)

    def test_semantic_failure_is_visible_and_never_positively_acknowledged(self):
        self.native.error = "METER_NOT_FOUND"
        self.assertEqual(self.worker().run_once()["rejected"], 1)
        self.assertEqual(self.transport.calls[-1], ("/outbox/row-1/ack", {"accepted": False, "error": "METER_NOT_FOUND"}))

    def test_native_capabilities_select_new_supported_work_kinds(self):
        kinds = ["readings", "work_results", "work_reopened", "service_acts"]
        self.native.incoming_kinds = kinds
        self.transport.outgoing_kinds = kinds + ["future_kind"]
        self.transport.items[0]["kind"] = "service_acts"
        self.assertEqual(self.worker().run_once()["received"], 1)
        self.assertIn(("/outbox/claim", {"limit": 50, "kinds": kinds}), self.transport.calls)

    def test_old_native_adapter_does_not_claim_work_events(self):
        self.transport.outgoing_kinds = ["readings", "service_acts"]
        self.worker().run_once()
        self.assertIn(("/outbox/claim", {"limit": 50, "kinds": ["readings"]}), self.transport.calls)

    def test_act_reconciliation_error_is_negatively_acknowledged(self):
        self.native.error = "ACT_TOTAL_MISMATCH"
        self.assertEqual(self.worker().run_once()["rejected"], 1)
        self.assertEqual(self.transport.calls[-1], ("/outbox/row-1/ack", {"accepted": False, "error": "ACT_TOTAL_MISMATCH"}))

    def test_uncertain_native_commit_is_not_acknowledged(self):
        self.native.error = "ONE_C_OPERATION_UNCERTAIN"
        with self.assertRaisesRegex(BridgeError, "ONE_C_OPERATION_UNCERTAIN"):
            self.worker().run_once()
        self.assertFalse(any(suffix.endswith("/ack") for suffix, _ in self.transport.calls))

    def test_environment_is_checked_before_claim_or_native_mutation(self):
        self.transport.environment = "production"
        with self.assertRaisesRegex(BridgeError, "CAPABILITIES_MISMATCH"):
            self.worker().run_once()
        self.assertEqual(self.native.calls, [])
        self.assertEqual(len(self.transport.calls), 1)

    def test_foreign_source_in_claim_is_rejected(self):
        self.transport.items[0]["sourceId"] = "other-source"
        with self.assertRaisesRegex(BridgeError, "INVALID_CLAIM_MESSAGE"):
            self.worker().run_once()
        self.assertFalse(any(name == "ApplyMessage" for name, _ in self.native.calls))

    def test_http_200_failed_package_is_not_success(self):
        self.native.outgoing = {"messageId": "packet-1", "packet": {"messageId": "packet-1", "kind": "accounts", "schemaVersion": 1, "environment": "test", "items": []}}
        self.transport.incoming_status = "failed"
        result = self.worker().run_once()
        self.assertEqual((result["sent"], result["rejected"]), (0, 1))
        self.assertIn(("ConfirmOutgoing", ("source-1", "test", "packet-1", False)), self.native.calls)

    def test_insecure_remote_or_production_urls_and_credential_urls_are_rejected(self):
        for url, env in [("http://example.test", "test"), ("http://127.0.0.1", "production"), ("https://user:secret@example.test", "test"), ("https://example.test?token=secret", "test")]:
            with self.subTest(url=url):
                config = Config(url, "source-1", env, "x" * 43, self.directory.name)
                with self.assertRaises(BridgeError):
                    config.validate()

    def test_json_rejects_duplicates_nonfinite_and_malformed_input(self):
        for raw in ['{"id":1,"id":2}', '{"value":NaN}', '{"value":Infinity}', '{', 'null trailing']:
            with self.subTest(raw=raw), self.assertRaises(BridgeError):
                parse_json(raw)

    def test_private_env_file_preserves_opaque_secrets_and_existing_environment(self):
        path = Path(self.directory.name) / 'agent.env'
        path.write_text('ONE_C_PASSWORD="private=opaque value"\nONE_C_USER=file-user\n', encoding='utf-8-sig')
        with patch.dict(os.environ, {'ONE_C_USER': 'process-user'}, clear=True):
            load_env(path)
            self.assertEqual(os.environ['ONE_C_PASSWORD'], 'private=opaque value')
            self.assertEqual(os.environ['ONE_C_USER'], 'process-user')

    def test_server_credentials_are_not_accepted_as_agent_configuration(self):
        path = Path(self.directory.name) / 'wrong.env'
        path.write_text('JWT_ACCESS_SECRET=do-not-load\n', encoding='utf-8')
        with patch.dict(os.environ, {}, clear=True), self.assertRaisesRegex(BridgeError, 'INVALID_ENV_FILE'):
            load_env(path)

    def configure(self):
        spec = importlib.util.spec_from_file_location('configure_one_c_test', ROOT / 'scripts/configure-one-c.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        mapping = Path(self.directory.name) / 'mapping.json'
        mapping.write_text(json.dumps({'accounts': [{'externalId': 'account-1'}], 'meters': [{'externalId': 'meter-1'}]}), encoding='utf-8')
        with patch.object(sys, 'argv', ['configure-one-c.py', '--env-file', 'private.env', '--mapping', str(mapping)]), patch.object(module, 'load_env'), patch.object(module.Config, 'from_env', return_value=self.config), patch.object(module, 'Transport', return_value=self.transport), patch.object(module, 'Native', return_value=self.native), redirect_stdout(io.StringIO()) as output:
            code = module.main()
        return code, json.loads(output.getvalue())

    def test_configuration_rejects_remote_environment_before_native_writes(self):
        self.transport.environment = 'production'
        code, result = self.configure()
        self.assertEqual((code, result['code']), (1, 'CAPABILITIES_MISMATCH'))
        self.assertEqual(self.native.calls, [])

    def test_configuration_stages_native_mappings_and_queue_without_sending_business_data(self):
        code, result = self.configure()
        self.assertEqual((code, result['status']), (0, 'configured'))
        self.assertEqual([name for name, _ in self.native.calls], ['AdapterInfo', 'ConfigureSource', 'PutAccount', 'PutMeter', 'QueueAccounts'])
        self.assertEqual([suffix for suffix, _ in self.transport.calls], ['/capabilities'])


if __name__ == '__main__':
    unittest.main()
