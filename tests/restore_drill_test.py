import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "infra/deploy/restore-drill.py"
spec = importlib.util.spec_from_file_location("restore_drill", SCRIPT)
drill = importlib.util.module_from_spec(spec);spec.loader.exec_module(drill)


class RestoreDrillSafety(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wirehouse-restore-unit-")
        self.root = Path(self.temp.name)
        self.backup = self.root / "backup";self.backup.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def make_backup(self, entries=None):
        entries = entries if entries is not None else [(".", None), ("./documents", None), ("./documents/passport.pdf", b"%PDF-1.4 fixture only")]
        (self.backup / "database.dump").write_bytes(b"PGDMPfixture-not-a-real-dump")
        with tarfile.open(self.backup / "uploads.tar.gz", "w:gz") as tar:
            for name, value in entries:
                member = tarfile.TarInfo(name)
                if value is None: member.type = tarfile.DIRTYPE
                elif isinstance(value, tuple): member.type, member.linkname = value
                else: member.size = len(value)
                tar.addfile(member, io.BytesIO(value) if isinstance(value, bytes) else None)
        self.checksums()

    def checksums(self):
        lines = [drill.digest(self.backup / n) + "  backups/20261203/" + n for n in ("database.dump", "uploads.tar.gz")]
        (self.backup / "SHA256SUMS").write_text("\n".join(lines) + "\n", "utf8")

    def test_existing_backup_manifest_and_safe_tar_extract_exact_bytes(self):
        self.make_backup()
        backup = drill.validate_backup(self.backup)
        result = drill.extract_uploads(backup, self.root / "restored")
        self.assertEqual((self.root / "restored/documents/passport.pdf").read_bytes(), b"%PDF-1.4 fixture only")
        self.assertEqual(result["files"], 1)
        self.assertNotIn("passport", json.dumps(result))
        cli = subprocess.run([sys.executable, str(SCRIPT), "--backup-dir", str(self.backup), "--validate-only"], capture_output=True, check=True)
        self.assertEqual(json.loads(cli.stdout)["restoreExecuted"], False)

    def test_checksum_mismatch_never_extracts(self):
        self.make_backup();(self.backup / "database.dump").write_bytes(b"changed")
        with self.assertRaisesRegex(drill.DrillError, "CHECKSUM_MISMATCH"):
            drill.validate_backup(self.backup)
        self.assertFalse((self.root / "restored").exists())

    def test_manifest_paths_and_duplicate_entries_are_rejected(self):
        self.make_backup()
        good = (self.backup / "SHA256SUMS").read_text("utf8")
        for bad in [good + good.splitlines()[0] + "\n", good.replace("backups/20261203/database.dump", "../database.dump"), "not-a-hash\n"]:
            (self.backup / "SHA256SUMS").write_text(bad, "utf8")
            with self.assertRaises(drill.DrillError): drill.validate_backup(self.backup)

    def test_no_traversal_absolute_windows_or_special_tar_members(self):
        for entry in [("../outside", b"x"), ("/outside", b"x"), ("C:/outside", b"x"), ("dir\\outside", b"x"),
                      ("documents/link", (tarfile.SYMTYPE, "../../outside")), ("documents/hardlink", (tarfile.LNKTYPE, "outside")),
                      ("documents/fifo", (tarfile.FIFOTYPE, ""))]:
            with self.subTest(entry=entry[0]):
                self.make_backup([entry])
                with self.assertRaises(drill.DrillError): drill.validate_backup(self.backup)
        self.assertFalse((self.root / "outside").exists())

    def test_archive_duplicates_parent_conflicts_and_limits(self):
        for entries in [[("a", b"x"), ("./a", b"y")], [("a", b"x"), ("a/b", b"y")]]:
            self.make_backup(entries)
            with self.assertRaises(drill.DrillError): drill.validate_backup(self.backup)
        self.make_backup()
        with self.assertRaisesRegex(drill.DrillError, "LIMIT_EXCEEDED"): drill.validate_backup(self.backup, max_bytes=1)
        with self.assertRaisesRegex(drill.DrillError, "LIMIT_EXCEEDED"): drill.validate_backup(self.backup, max_files=1)

    def test_external_object_storage_is_never_claimed_restored_from_local_tar(self):
        self.make_backup()
        (self.backup / "deployment.env").write_text("PRIVATE_FAKE_PASSWORD=not-executed\nFILE_STORAGE_DRIVER=s3\n", "utf8")
        with self.assertRaisesRegex(drill.DrillError, "EXTERNAL_STORAGE_BACKUP_REQUIRED"):
            drill.validate_backup(self.backup)

    def test_multiset_fingerprint_detects_changes_and_sequence_state(self):
        a = b"COPY warehouse.sample (id, value) FROM stdin;\n1\tone\n2\ttwo\n\\.\nSELECT pg_catalog.setval('warehouse.seq', 2, true);\n"
        b = a.replace(b"1\tone\n2\ttwo", b"2\ttwo\n1\tone")
        expected = drill.data_fingerprint(io.BytesIO(a))
        self.assertEqual(expected, drill.data_fingerprint(io.BytesIO(b)))
        self.assertNotEqual(expected, drill.data_fingerprint(io.BytesIO(a.replace(b"two", b"changed"))))
        self.assertNotEqual(expected, drill.data_fingerprint(io.BytesIO(a.replace(b", 2,", b", 3,"))))
        self.assertEqual(expected["rows"], 2)
        self.assertNotIn("warehouse.sample", json.dumps(expected))

    def test_truncated_copy_and_row_limit_fail(self):
        with self.assertRaisesRegex(drill.DrillError, "INCOMPLETE_COPY_SECTION"):
            drill.data_fingerprint(io.BytesIO(b"COPY x (id) FROM stdin;\n1\n"))
        with self.assertRaisesRegex(drill.DrillError, "ROW_LIMIT_EXCEEDED"):
            drill.data_fingerprint(io.BytesIO(b"COPY x (id) FROM stdin;\n1\n2\n\\.\n"), max_rows=1)

    def test_container_is_networkless_without_ports_or_host_or_production_volumes(self):
        run_id = "a" * 32
        command = drill.container_command("wirehouse-restore-" + run_id, run_id, "sha256:" + "b" * 64)
        self.assertEqual(command[command.index("--network") + 1], "none")
        self.assertIn("--read-only", command)
        for flag in ["--volume", "-v", "--mount", "-p", "--publish", "--publish-all"]: self.assertNotIn(flag, command)
        self.assertNotIn("wirehouse_postgres", " ".join(command))
        with self.assertRaises(drill.DrillError): drill.container_command("wirehouse-db-1", run_id, "postgres:16-alpine")

    def test_file_references_verify_size_hash_and_block_unavailable_objects(self):
        self.make_backup();drill.extract_uploads(drill.validate_backup(self.backup), self.root / "uploads")
        path = self.root / "uploads/documents/passport.pdf"
        ref = {"kind": "documents", "storedName": "passport.pdf", "bytes": path.stat().st_size, "sha256": drill.digest(path)}
        self.assertEqual(drill.verify_local_references([ref], self.root / "uploads")["unavailable"], 0)
        with self.assertRaisesRegex(drill.DrillError, "HASH_MISMATCH"):
            drill.verify_local_references([{**ref, "sha256": "0" * 64}], self.root / "uploads")
        with self.assertRaisesRegex(drill.DrillError, "UNSAFE_STORED_FILE_NAME"):
            drill.verify_local_references([{**ref, "storedName": "../other"}], self.root / "uploads")
        for bad in [{**ref, "storedName": "missing.pdf"}, {**ref, "externalKey": "private-archive/key"}]:
            self.assertEqual(drill.verify_local_references([bad], self.root / "uploads")["unavailable"], 1)

    def test_cleanup_refuses_unmarked_or_wrong_resource_and_only_removes_owned_child(self):
        run_id = "c" * 32;target = self.root / ("wirehouse-restore-" + run_id);target.mkdir()
        (target / ".restore-drill-id").write_text("other", "ascii")
        with self.assertRaisesRegex(drill.DrillError, "REFUSING_UNOWNED"):
            drill.cleanup_directory(self.root, target, run_id)
        self.assertTrue(target.is_dir())
        (target / ".restore-drill-id").write_text(run_id, "ascii")
        drill.cleanup_directory(self.root, target, run_id)
        self.assertFalse(target.exists());self.assertTrue(self.backup.exists())

    def test_pending_constraints_are_validated_without_ignoring_failures_or_names(self):
        snapshots = iter([{"total": 8, "notValidated": 2}, {"total": 8, "notValidated": 0}])
        statements, metrics = [], {}
        result = drill.validate_restored_constraints(lambda: next(snapshots), statements.append, metrics)
        self.assertEqual(result["validatedByDrill"], 2)
        self.assertEqual(result["notValidatedBefore"], 2)
        self.assertEqual(result["notValidatedAfter"], 0)
        self.assertEqual(statements, [drill.VALIDATE_CONSTRAINTS_SQL])
        self.assertIn("%I.%I VALIDATE CONSTRAINT %I", statements[0])
        self.assertNotIn("floor_plans", statements[0])
        self.assertNotIn("conname NOT", statements[0])
        def invalid_history(_sql): raise RuntimeError("isolated check violation")
        failed = {}
        with self.assertRaisesRegex(drill.DrillError, "CONSTRAINT_VALIDATION_FAILED"):
            drill.validate_restored_constraints(lambda: {"total": 8, "notValidated": 2}, invalid_history, failed)
        self.assertEqual(failed["notValidatedBefore"], 2)
        self.assertEqual(failed["validatedByDrill"], 0)
        snapshots = iter([{"total": 8, "notValidated": 2}, {"total": 8, "notValidated": 1}])
        with self.assertRaisesRegex(drill.DrillError, "CONSTRAINTS_NOT_VALIDATED"):
            drill.validate_restored_constraints(lambda: next(snapshots), lambda _sql: None, {})


if __name__ == "__main__": unittest.main()
