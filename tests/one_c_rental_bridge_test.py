"""Profile dispatch and attached scheduling tests; no COM or 1C is started."""
from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/one-c"))
import wirehouse_bridge as bridge
from native_connection import NativeConnectionError
from watch_one_c import AttachedExchange
from configure_rental import configure


class ProfileNative:
    def __init__(self, profile="rentestate30", registrations=False):
        self.calls = []
        self.info = {"schemaVersion": 1, "adapterVersion": "0.4.0", "autoExport": True,
                     "supportsSourceProfiles": True, "nativeProfile": profile,
                     "nativeProfileReady": True, "meterRegistrations": registrations,
                     "outgoingKinds": ["accounts"], "incomingKinds": ["readings"]}
        self.source_info = dict(self.info)

    def call(self, name, *args):
        self.calls.append(name)
        if name == "AdapterInfo":
            return json.dumps(self.info)
        if name == "SourceAdapterInfo":
            return json.dumps(self.source_info)
        if name == "ClaimOutgoing":
            return "null"
        return "{}"


class Transport:
    def __init__(self):
        self.calls = []

    def call(self, suffix, value=None):
        self.calls.append((suffix, value))
        if suffix == "/capabilities":
            return {"sourceId": "source-1", "environment": "test", "schemaVersion": 1,
                    "incomingKinds": ["accounts"], "outgoingKinds": ["readings", "meter_registrations"]}
        return {"items": []}


class RentalBridgeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        (Path(self.directory.name) / "1Cv8.1CD").touch()
        self.config = bridge.Config("http://localhost:19045", "source-1", "test", "x" * 43,
                                    self.directory.name, adapter_profile="rentestate30")

    def test_rental_source_requires_explicit_profile_and_source_handshake_before_claim(self):
        native, transport = ProfileNative(), Transport()
        result = bridge.Worker(self.config, native, transport).run_once()
        self.assertEqual(result["received"], 0)
        self.assertEqual(native.calls[:3], ["AdapterInfo", "SourceAdapterInfo", "InspectState"])
        self.assertEqual(next(v["kinds"] for k, v in transport.calls if k == "/outbox/claim"), ["readings"])

    def test_profile_mismatch_or_unconfigured_source_never_queues_or_claims(self):
        cases = [
            ("", {"nativeProfile": "rentestate30"}),
            ("bp30", {"nativeProfile": "rentestate30"}),
            ("rentestate30", {"nativeProfile": "bp30"}),
            ("rentestate30", {"nativeProfile": "unknown"}),
            ("rentestate30", {"nativeProfileReady": False}),
            ("rentestate30", {"supportsSourceProfiles": False}),
        ]
        for expected, changes in cases:
            with self.subTest(expected=expected, changes=changes):
                native, transport = ProfileNative(), Transport()
                native.source_info.update(changes)
                with self.assertRaisesRegex(bridge.BridgeError, "ADAPTER_PROFILE_MISMATCH"):
                    bridge.Worker(replace(self.config, adapter_profile=expected), native, transport).run_once()
                self.assertNotIn("QueueAll", native.calls)
                self.assertNotIn("InspectState", native.calls)
                self.assertFalse(any(k == "/outbox/claim" for k, _ in transport.calls))

    def test_missing_new_profile_handshake_cannot_silently_become_bp(self):
        for version, expected in [("0.3.0", "rentestate30"), ("0.4.0", "bp30"), ("0.5.0", "")]:
            native, transport = ProfileNative(), Transport()
            native.info.pop("supportsSourceProfiles")
            native.info["adapterVersion"] = version
            with self.assertRaisesRegex(bridge.BridgeError, "ADAPTER_PROFILE_REQUIRED"):
                bridge.Worker(replace(self.config, adapter_profile=expected), native, transport).run_once()
            self.assertNotIn("QueueAll", native.calls)

    def test_new_profile_meter_registration_requires_explicit_native_capability(self):
        for profile, supported in [("bp30", False), ("bp30", True), ("rentestate30", False)]:
            with self.subTest(profile=profile, supported=supported):
                native, transport = ProfileNative(profile, supported), Transport()
                bridge.Worker(replace(self.config, adapter_profile=profile), native, transport).run_once()
                kinds = next(v["kinds"] for k, v in transport.calls if k == "/outbox/claim")
                self.assertEqual("meter_registrations" in kinds, supported)

    def test_rental_registration_cannot_fall_back_to_two_legacy_shadow_writes(self):
        native, transport = ProfileNative(registrations=True), Transport()
        with self.assertRaisesRegex(bridge.BridgeError, "ADAPTER_PROFILE_MISMATCH"):
            bridge.Worker(self.config, native, transport).run_once()
        self.assertNotIn("QueueAll", native.calls)
        self.assertFalse(any(k == "/outbox/claim" for k, _ in transport.calls))

    def test_verified_native_registration_capability_uses_one_native_transaction_and_ack(self):
        from one_c_bridge_test import meter_registration_payload
        native, transport = ProfileNative(registrations=True), Transport()
        native.info["nativeMeterRegistrations"] = True
        native.source_info["nativeMeterRegistrations"] = True
        original_native, original_transport = native.call, transport.call
        def native_call(name, *args):
            if name == "RegisterRentalMeter":
                native.calls.append(name)
                return '{"accepted":true,"duplicate":true}'
            return original_native(name, *args)
        def transport_call(suffix, value=None):
            result = original_transport(suffix, value)
            if suffix == "/outbox/claim":
                result["items"] = [{"id": "native-meter-1", "sourceId": "source-1", "messageId": "meter-1",
                                    "kind": "meter_registrations", "payload": meter_registration_payload()}]
            return result
        native.call, transport.call = native_call, transport_call
        result = bridge.Worker(self.config, native, transport).run_once()
        self.assertEqual((result["received"], result["duplicates"]), (1, 1))
        self.assertEqual(native.calls.count("RegisterRentalMeter"), 1)
        self.assertNotIn("PutMeter", native.calls)
        self.assertNotIn("PutCatalog", native.calls)
        self.assertEqual(transport.calls[-1], ("/outbox/native-meter-1/ack", {"accepted": True}))

    def test_default_native_constructor_attaches_and_close_never_quits(self):
        calls = []
        handle = SimpleNamespace(application=SimpleNamespace(WH_Exchange=object()), close=lambda: calls.append("close"))
        with patch.object(bridge, "connect_native", return_value=handle) as connect:
            native = bridge.Native(self.config)
            self.assertEqual(connect.call_args.kwargs, {"mode": "attach"})
            native.close()
        self.assertEqual(calls, ["close"])
        with patch.object(bridge, "connect_native", side_effect=NativeConnectionError("NATIVE_ATTACH_UNAVAILABLE_NO_FALLBACK")):
            with self.assertRaisesRegex(bridge.BridgeError, "^NATIVE_ATTACH_UNAVAILABLE_NO_FALLBACK$"):
                bridge.Native(self.config)

    def test_rental_reading_ack_uses_committed_same_submission_proof_even_for_duplicate(self):
        for fail_proof in [False, True]:
            native, transport = ProfileNative(), Transport()
            payload = {"submissionId": "submission-1", "meterExternalId": "meter-1", "previous": 0, "value": 10}
            proof = {"submissionId": "submission-1", "meterId": "meter-1", "posted": True, "previous": 0, "value": 10, "registerRows": 2}
            old_native, old_transport = native.call, transport.call
            def call(name, *args):
                if name == "ApplyMessage": native.calls.append(name); return '{"accepted":true,"duplicate":true}'
                if name == "GetNativeReading":
                    native.calls.append(name)
                    if fail_proof: raise bridge.BridgeError("ONE_C_OPERATION_UNCERTAIN")
                    return json.dumps(proof)
                return old_native(name, *args)
            def remote(suffix, value=None):
                result = old_transport(suffix, value)
                if suffix == "/outbox/claim": result["items"] = [{"id": "reading-1", "sourceId": "source-1", "messageId": "reading-1", "kind": "readings", "payload": payload}]
                return result
            native.call, transport.call = call, remote
            if fail_proof:
                with self.assertRaisesRegex(bridge.BridgeError, "ONE_C_OPERATION_UNCERTAIN"):
                    bridge.Worker(self.config, native, transport).run_once()
                self.assertFalse(any("/ack" in path for path, _ in transport.calls))
            else:
                self.assertEqual(bridge.Worker(self.config, native, transport).run_once()["duplicates"], 1)
                self.assertEqual(transport.calls[-1], ("/outbox/reading-1/ack", {"accepted": True, "result": proof}))
            self.assertLess(native.calls.index("ApplyMessage"), native.calls.index("GetNativeReading"))

    def test_watch_reuses_single_attachment_for_two_sources_and_multiple_passes(self):
        created, calls = [], []
        native = SimpleNamespace(close=lambda: calls.append("close"))
        def factory(config):
            created.append(config.source_id)
            return native
        def worker(config, *, native):
            return SimpleNamespace(verify=lambda: calls.append("verify:" + config.source_id),
                                   run_once=lambda: (calls.append("run:" + config.source_id) or
                                                    {"sent": 1, "received": 0, "duplicates": 0, "rejected": 0}))
        watcher = AttachedExchange([self.config, replace(self.config, source_id="source-2")], native_factory=factory, worker_factory=worker)
        self.assertEqual(watcher.tick()["sent"], 2)
        self.assertEqual(watcher.tick()["sent"], 2)
        self.assertEqual(created, ["source-1"])
        self.assertEqual(calls[:4], ["verify:source-1", "verify:source-2", "run:source-1", "run:source-2"])
        watcher.close()
        self.assertEqual(calls[-1], "close")

    def test_watcher_pauses_if_any_source_verification_fails_before_any_exchange(self):
        calls = []
        def worker(config, *, native):
            def verify():
                if config.source_id == "source-2":
                    raise bridge.BridgeError("ADAPTER_PROFILE_MISMATCH")
            return SimpleNamespace(verify=verify, run_once=lambda: calls.append("WRITE"))
        watcher = AttachedExchange([self.config, replace(self.config, source_id="source-2")],
                                   native_factory=lambda _: SimpleNamespace(close=lambda: calls.append("close")), worker_factory=worker)
        self.assertEqual(watcher.tick(), {"status": "paused", "code": "ADAPTER_PROFILE_MISMATCH"})
        self.assertEqual(calls, ["close"])

    def test_watcher_never_falls_back_to_batch_and_rejects_mixed_environment(self):
        for configs, code in [([replace(self.config, connection_mode="batch")], "WATCHER_ATTACH_REQUIRED"),
                              ([self.config, self.config], "WATCHER_DUPLICATE_SOURCE"),
                              ([self.config, replace(self.config, source_id="source-2", database="", server="other", infobase="rental")], "WATCHER_INFOBASE_MISMATCH")]:
            with self.assertRaisesRegex(bridge.BridgeError, code):
                AttachedExchange(configs, native_factory=lambda _: self.fail("must not connect"))

    def test_rental_configuration_uses_native_profile_before_supplemental_accounts_and_queue(self):
        native = ProfileNative()
        transport = Transport()
        call = transport.call
        def capabilities(suffix, value=None):
            result = call(suffix, value)
            if suffix == "/capabilities":
                result["incomingKinds"] = ["properties", "units", "tenants", "leases", "meters", "accounts", "statements"]
            return result
        transport.call = capabilities
        result = configure(self.config, {"profile": {"schemaVersion": 1}, "accounts": [{"externalId": "account-1"}], "meters": []}, native=native, transport=transport)
        self.assertEqual(result["delivery"], "queued")
        self.assertEqual(native.calls, ["AdapterInfo", "ConfigureSource", "ConfigureRentalSource", "PutAccount", "SourceAdapterInfo", "QueueAll"])
        self.assertFalse(any(k in {"/messages", "/outbox/claim"} for k, _ in transport.calls))

    def test_rental_configuration_cannot_use_bp_or_deliver_on_native_configuration_failure(self):
        with self.assertRaisesRegex(bridge.BridgeError, "ADAPTER_PROFILE_REQUIRED"):
            configure(replace(self.config, adapter_profile="bp30"), {}, native=ProfileNative(), transport=Transport())
        native, transport = ProfileNative(), Transport()
        original = transport.call
        transport.call = lambda k, v=None: ({**original(k, v), "incomingKinds": ["properties", "units", "tenants", "leases", "meters", "accounts", "statements"]} if k == "/capabilities" else original(k, v))
        original_native = native.call
        def reject(name, *args):
            if name == "ConfigureRentalSource":
                raise bridge.BridgeError("NATIVE_SOURCE_SCOPE_CONFLICT")
            return original_native(name, *args)
        native.call = reject
        with self.assertRaisesRegex(bridge.BridgeError, "NATIVE_SOURCE_SCOPE_CONFLICT"):
            configure(self.config, {"profile": {}, "accounts": [{}], "meters": []}, native=native, transport=transport)
        self.assertNotIn("QueueAll", native.calls)
        self.assertNotIn("PutAccount", native.calls)

    def test_native_reading_boundary_uses_vendor_membership_formula_and_posting(self):
        source = (Path(__file__).resolve().parents[1] / "integrations/one-c/src/RentEstate.bsl").read_text(encoding="utf-8-sig")
        reading = source.split("Procedure StoreRentalReading(", 1)[1].split("EndProcedure", 1)[0]
        tokens = ["Doc.ЗаполнитьСтрокиПоказания();", "NativeLines.FindRows(",
                  'Raise "NATIVE_METER_NOT_IN_CONTRACT"', 'Raise "NATIVE_READING_INTERVAL_AMBIGUOUS"',
                  "Doc.РассчитатьСтрокуПоФормуле(Line);", "Doc.CheckFilling()", "Doc.Write(DocumentWriteMode.Posting)",
                  "Link.Write()"]
        positions = [reading.index(token) for token in tokens]
        self.assertEqual(positions, sorted(positions))
        self.assertNotIn('Line["Сумма"] =', reading)
        self.assertNotIn("DataExchange.Load =", reading)
        self.assertNotIn("CreateRecordSet", reading)


if __name__ == "__main__":
    unittest.main()
