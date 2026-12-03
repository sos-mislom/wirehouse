import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest


DEPLOY = Path(__file__).resolve().parents[1] / "infra/deploy"
spec = importlib.util.spec_from_file_location("private_log", DEPLOY / "enable-private-access-log.py")
private_log = importlib.util.module_from_spec(spec)
spec.loader.exec_module(private_log)
declaration, = private_log.DECLARATION.findall((DEPLOY / "nginx.wirehouse.conf").read_text())


class NginxAccessLogTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.sites = Path(temp.name)
        # Include a legacy inherited log, existing combined log, and a disabled
        # health log. Unrelated directives and the third site must survive.
        self.before = {
            "wirehouse.conf": "server {\n    server_name wirehouse.92.118.115.96.nip.io sklad-kontur.92.118.115.96.nip.io;\n    access_log /var/log/nginx/wirehouse.access.log;\n}\n",
            "wirehouse-bytrix.conf": "server {\n    server_name bytrix.ru www.bytrix.ru;\n    location /health {\n        access_log off;\n    }\n}\n",
            "other.conf": "server {\n    server_name unrelated.invalid;\n}\n",
        }
        for name, value in self.before.items():
            (self.sites / name).write_bytes(value.encode())

    def test_single_declaration_precedes_both_sites_and_switch_is_idempotent(self):
        calls = []
        def validate():
            calls.append("validate")
        def reload_nginx():
            calls.append("reload")
        self.assertTrue(private_log.switch(self.sites, declaration, validate, reload_nginx))
        self.assertFalse(private_log.switch(self.sites, declaration, validate, reload_nginx))
        self.assertEqual(calls, ["validate", "validate", "reload", "validate"])
        alias = (self.sites / "wirehouse-bytrix.conf").read_text()
        base = (self.sites / "wirehouse.conf").read_text()
        self.assertTrue(alias.startswith(declaration))
        self.assertEqual((alias + base).count(declaration), 1)
        self.assertEqual((alias + base).count("access_log " + private_log.ACCESS + ";"), 2)
        self.assertIn("        access_log off;", alias)
        self.assertEqual((self.sites / "other.conf").read_text(), self.before["other.conf"])

    def test_log_metrics_have_only_approved_fields(self):
        template = declaration.split("escape=json '", 1)[1].rsplit("';", 1)[0]
        sample = { "time_iso8601": "2026-12-03T14:00:00+00:00", "request_id": "0" * 32,
            "server_name": "bytrix.ru", "upstream_http_x_request_id": "1" * 36,
            "status": "503", "upstream_status": "502, 503", "body_bytes_sent": "32",
            "request_time": "0.040", "upstream_response_time": "0.015, 0.025" }
        fields = json.loads(re.sub(r"\$(\w+)", lambda m: sample[m[1]], template))
        self.assertEqual(fields["status"], 503)
        self.assertEqual(fields["seconds"], 0.04)
        self.assertEqual(fields["apiRequestId"], sample["upstream_http_x_request_id"])

    def test_validation_or_reload_failure_restores_the_exact_previous_pair(self):
        for failure in ["validate", "reload"]:
            calls = []
            def run(stage):
                calls.append(stage)
                if calls == ["validate", "validate"] and failure == "validate":
                    raise RuntimeError("invalid candidate")
                if calls == ["validate", "validate", "reload"] and failure == "reload":
                    raise RuntimeError("reload failed")
            with self.assertRaises(RuntimeError):
                private_log.switch(self.sites, declaration, lambda: run("validate"), lambda: run("reload"))
            for filename, source in self.before.items():
                self.assertEqual((self.sites / filename).read_bytes(), source.encode())

    def test_unrelated_hostname_stops_before_first_write(self):
        path = self.sites / "wirehouse.conf"
        path.write_text(self.before["wirehouse.conf"].replace("wirehouse.92.118.115.96.nip.io", "other.invalid"))
        with self.assertRaises(ValueError):
            private_log.switch(self.sites, declaration, lambda: None, lambda: None)
        self.assertEqual((self.sites / "wirehouse-bytrix.conf").read_bytes(), self.before["wirehouse-bytrix.conf"].encode())

    def test_alias_generator_retains_the_single_declaration_when_regenerating_www(self):
        base, alias = self.sites / "wirehouse.conf", self.sites / "wirehouse-bytrix.conf"
        base.write_bytes((DEPLOY / "nginx.wirehouse.conf").read_bytes())
        private_log.switch(self.sites, declaration, lambda: None, lambda: None)
        script = (DEPLOY / "activate-bytrix.sh").read_text().split("<<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
        candidate = self.sites / "alias.candidate"
        subprocess.run([sys.executable, "-", str(base), str(candidate), "sklad-kontur.92.118.115.96.nip.io",
                        "yes", str(alias)], input=script, text=True, check=True)
        self.assertTrue(candidate.read_text().startswith(declaration))
        self.assertEqual((candidate.read_text() + base.read_text()).count(declaration), 1)
        self.assertIn("access_log " + private_log.ACCESS + ";", candidate.read_text())

    @unittest.skipUnless(shutil.which("nginx"), "nginx executable is required for native syntax validation")
    def test_native_nginx_validates_generated_directives_in_include_order(self):
        private_log.switch(self.sites, declaration, lambda: None, lambda: None)
        # Route logs to the isolated temporary prefix. There are no listeners
        # or reloads during -t, and no use of the host's nginx configuration.
        logs = self.sites / "logs"
        logs.mkdir()
        for name in private_log.FILES:
            path = self.sites / name
            path.write_text(path.read_text().replace("/var/log/nginx/wirehouse.access.log", "logs/access.log"))
        conf = self.sites / "syntax.conf"
        conf.write_text("error_log logs/error.log; pid logs/nginx.pid; events {} http { include wirehouse*.conf; }")
        subprocess.run(["nginx", "-p", str(self.sites) + "/", "-c", str(conf), "-t"], check=True)


if __name__ == "__main__":
    unittest.main()
