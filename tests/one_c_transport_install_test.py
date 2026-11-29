"""Installer validation and no-secret/no-native default; no platform session."""
from contextlib import redirect_stdout
from dataclasses import replace
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/one-c"))
import configure_native_transport as install


class Native:
    def __init__(self, profile="rentestate30"):
        self.profile, self.calls = profile, []

    def call(self, name, *args):
        self.calls.append((name, args))
        if name == "SourceAdapterInfo":
            return json.dumps({"nativeProfile": self.profile, "nativeProfileReady": True, "supportsSourceProfiles": True})


class NativeTransportInstallerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name)
        (self.path / "1Cv8.1CD").touch()
        self.config = install.Config("http://127.0.0.1:5499", "8d42e580-80d2-4db7-9229-f34eab320f1b", "test", "private-source-key-" * 3, str(self.path), adapter_profile="rentestate30")

    def test_exact_origin_and_explicit_settings_reject_other_hosts_ports_paths_before_native(self):
        for url in ["http://localhost:5499", "http://127.0.0.1:5498", "http://127.0.0.1:5499/other", "http://127.0.0.1:5499/?secret=x"]:
            with self.subTest(url=url), self.assertRaises(install.BridgeError):
                install.settings(replace(self.config, base_url=url))
        public = replace(self.config, base_url="https://sklad-kontur.92.118.115.96.nip.io", environment="production")
        self.assertEqual(install.settings(public)["port"], 443)
        with self.assertRaisesRegex(install.BridgeError, "EXCHANGE_PRODUCTION_ORIGIN_REQUIRED"):
            install.settings(replace(public, base_url="https://different.example"))

    def test_profile_or_source_mismatch_never_configures_or_enables_a_job(self):
        native = Native("bp30")
        desired = install.settings(self.config)
        with self.assertRaisesRegex(install.BridgeError, "ADAPTER_PROFILE_MISMATCH"):
            install.provision(native, self.config, desired, schedule=True)
        self.assertEqual([name for name, args in native.calls], ["SourceAdapterInfo"])
        native = Native()
        desired["sourceId"] = "e66eeb5e-a72b-4f6f-8e51-4eeefac69a57"
        with self.assertRaisesRegex(install.BridgeError, "EXCHANGE_CONFIGURATION_IDENTITY_MISMATCH"):
            install.provision(native, self.config, desired)
        self.assertEqual(native.calls, [])

    def test_schedule_validation_precedes_configuration_and_no_result_contains_token(self):
        native = Native()
        desired = install.settings(self.config, enabled=True, display_name="Контур Недвижимость")
        with self.assertRaisesRegex(install.BridgeError, "INVALID_EXCHANGE_SCHEDULE"):
            install.provision(native, self.config, desired, schedule=True, interval=10)
        self.assertEqual(native.calls, [])
        result = install.provision(native, self.config, desired, schedule=True)
        self.assertEqual([name for name, args in native.calls], ["SourceAdapterInfo", "ConfigureNativeTransport", "EnableNativeSchedule"])
        self.assertEqual(native.calls[1][1][5], self.config.token)
        self.assertNotIn(self.config.token, json.dumps(result))
        self.assertFalse(result["runtimePassClaimed"])

    def test_default_cli_plan_never_instantiates_native_or_prints_a_credential(self):
        env = self.path / "private.env"
        env.write_text("\n".join(["ONE_C_CRM_URL=" + self.config.base_url, "ONE_C_SOURCE_ID=" + self.config.source_id, "ONE_C_ENVIRONMENT=test", "ONE_C_SOURCE_TOKEN=" + self.config.token, "ONE_C_DATABASE=" + self.config.database, "ONE_C_ADAPTER_PROFILE=rentestate30"]), "utf-8")
        output = io.StringIO()
        with patch.object(sys, "argv", ["configure_native_transport.py", "--env-file", str(env)]), patch.object(install, "Native", side_effect=AssertionError("Native must not be instantiated")), redirect_stdout(output):
            install.main()
        proof = json.loads(output.getvalue())
        self.assertEqual((proof["status"], proof["nativeCalls"]), ("planned", 0))
        self.assertNotIn(self.config.token, output.getvalue())


if __name__ == "__main__":
    unittest.main()
