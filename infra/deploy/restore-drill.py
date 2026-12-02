#!/usr/bin/env python3
"""Verify a paired backup in an isolated disposable Docker PostgreSQL.

No deployment env/compose is executed, no source database is contacted, no host
directory is mounted in Docker. Reports contain aggregate facts only.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import uuid

MIB = 1024 * 1024
LABEL = "wirehouse.restore-drill"


class DrillError(Exception):
    pass


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            value.update(chunk)
    return value.hexdigest()


def member_path(name):
    if "\\" in name or "\0" in name:
        raise DrillError("UNSAFE_ARCHIVE_PATH")
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or re.match(r"^[A-Za-z]:", name):
        raise DrillError("UNSAFE_ARCHIVE_PATH")
    return path


def validate_backup(directory, max_bytes=4 * 1024 * MIB, max_files=200000):
    directory = Path(directory).resolve(strict=True)
    required = [directory / name for name in ("database.dump", "uploads.tar.gz", "SHA256SUMS")]
    if any(p.is_symlink() or not p.is_file() for p in required):
        raise DrillError("BACKUP_FILES_REQUIRED")
    checksums = {}
    for line in required[2].read_text("utf8").splitlines():
        match = re.fullmatch(r"([a-fA-F0-9]{64}) [ *](.+)", line)
        if not match:
            raise DrillError("INVALID_CHECKSUM_MANIFEST")
        path = member_path(match[2])
        name = path.name
        if name not in ("database.dump", "uploads.tar.gz") or name in checksums:
            raise DrillError("INVALID_CHECKSUM_MANIFEST")
        checksums[name] = match[1].lower()
    if set(checksums) != {"database.dump", "uploads.tar.gz"}:
        raise DrillError("INVALID_CHECKSUM_MANIFEST")
    for name, expected in checksums.items():
        if digest(directory / name) != expected:
            raise DrillError("BACKUP_CHECKSUM_MISMATCH")
    # Inspect one non-secret setting only; never source this env file or run compose.
    env_file = directory / "deployment.env"
    if env_file.is_file():
        if env_file.is_symlink():
            raise DrillError("UNSAFE_BACKUP_ENV_FILE")
        with env_file.open(encoding="utf8") as env:
            for line in env:
                match = re.match(r"^\s*FILE_STORAGE_DRIVER\s*=\s*(.*?)\s*$", line)
                if match and match[1].strip("\"'") != "local":
                    raise DrillError("EXTERNAL_STORAGE_BACKUP_REQUIRED")
    with required[0].open("rb") as stream:
        if stream.read(5) != b"PGDMP":
            raise DrillError("POSTGRES_CUSTOM_DUMP_REQUIRED")
    files, directories, total = {}, set(), 0
    with tarfile.open(required[1], "r:gz") as archive:
        for member in archive:
            path = member_path(member.name)
            name = path.as_posix()
            if not (member.isfile() or member.isdir()):
                raise DrillError("ARCHIVE_LINK_OR_SPECIAL_FILE")
            if name in files or name in directories:
                raise DrillError("DUPLICATE_ARCHIVE_PATH")
            if member.isdir():
                directories.add(name)
            else:
                if member.size < 0:
                    raise DrillError("INVALID_ARCHIVE_SIZE")
                total += member.size
                files[name] = member.size
            if total > max_bytes or len(files) + len(directories) > max_files:
                raise DrillError("ARCHIVE_LIMIT_EXCEEDED")
    for name in files:
        if any(parent.as_posix() in files for parent in PurePosixPath(name).parents):
            raise DrillError("ARCHIVE_FILE_PARENT_CONFLICT")
    return {"directory": directory, "checksums": checksums, "files": files,
            "expandedBytes": total}


def extract_uploads(backup, target):
    target.mkdir(mode=0o700)
    root = target.resolve()
    with tarfile.open(backup["directory"] / "uploads.tar.gz", "r:gz") as archive:
        for member in archive:
            relative = member_path(member.name)
            path = target / relative.as_posix()
            if not path.resolve().is_relative_to(root):
                raise DrillError("UNSAFE_EXTRACTION_TARGET")
            if member.isdir():
                path.mkdir(parents=True, exist_ok=True, mode=0o700)
                continue
            if not member.isfile() or relative.as_posix() not in backup["files"]:
                raise DrillError("ARCHIVE_CHANGED_DURING_EXTRACTION")
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with archive.extractfile(member) as source, path.open("xb") as output:
                shutil.copyfileobj(source, output, MIB)
            path.chmod(0o600)
            if path.stat().st_size != backup["files"][relative.as_posix()]:
                raise DrillError("EXTRACTED_FILE_SIZE_MISMATCH")
    # Aggregate hash is stable and includes names, sizes and exact contents;
    # individual potentially identifying filenames never enter the report.
    value = hashlib.sha256()
    for name in sorted(backup["files"]):
        value.update(json.dumps([name, backup["files"][name], digest(target / name)],
                                separators=(",", ":")).encode("utf8"))
    return {"files": len(backup["files"]), "bytes": backup["expandedBytes"],
            "sha256": value.hexdigest()}


def data_fingerprint(stream, max_rows=2000000):
    """Compare COPY data, column layouts and sequence state, independent of order."""
    tables, sequences, rows, current = {}, [], [], None
    row_count = 0
    for line in stream:
        if isinstance(line, str):
            line = line.encode("utf8")
        if current is not None:
            if line.rstrip(b"\r\n") == b"\\.":
                value = hashlib.sha256(b"".join(sorted(rows))).hexdigest()
                tables[current] = {"rows": len(rows), "sha256": value}
                current, rows = None, []
            else:
                row_count += 1
                if row_count > max_rows:
                    raise DrillError("DATABASE_ROW_LIMIT_EXCEEDED")
                rows.append(hashlib.sha256(line.rstrip(b"\r\n")).digest())
        elif line.startswith(b"COPY ") and line.rstrip().endswith(b" FROM stdin;"):
            current = line.strip().decode("utf8")
            if current in tables:
                raise DrillError("DUPLICATE_COPY_SECTION")
        elif line.startswith(b"SELECT pg_catalog.setval("):
            sequences.append(line.strip())
    if current is not None:
        raise DrillError("INCOMPLETE_COPY_SECTION")
    canonical = json.dumps(tables, sort_keys=True, separators=(",", ":")).encode("utf8")
    return {"tables": len(tables), "rows": row_count,
            "dataSha256": hashlib.sha256(canonical).hexdigest(),
            "sequences": len(sequences),
            "sequenceSha256": hashlib.sha256(b"\n".join(sorted(sequences))).hexdigest()}


def container_command(name, run_id, image):
    if name != "wirehouse-restore-" + run_id or not re.fullmatch(r"[a-f0-9]{32}", run_id):
        raise DrillError("INVALID_RESOURCE_ID")
    return ["docker", "run", "--detach", "--pull=never", "--name", name,
            "--label", LABEL + "=" + run_id, "--network", "none", "--read-only",
            "--memory", "384m", "--cpus", "0.5", "--pids-limit", "128",
            "--log-driver", "none", "--security-opt", "no-new-privileges:true",
            "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "FOWNER",
            "--cap-add", "SETUID", "--cap-add", "SETGID",
            "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
            "--tmpfs", "/var/run/postgresql:rw,noexec,nosuid,size=16m",
            "--tmpfs", "/var/lib/postgresql/data:rw,nosuid,size=512m",
            "--env", "POSTGRES_USER=restore_check", "--env", "POSTGRES_DB=wirehouse_restore",
            "--env", "POSTGRES_HOST_AUTH_METHOD=trust", image]


def cleanup_directory(root, directory, run_id):
    root, directory = Path(root).resolve(), Path(directory).resolve()
    if (directory.parent != root or directory.name != "wirehouse-restore-" + run_id or
            directory.is_symlink() or
            (directory / ".restore-drill-id").read_text("ascii") != run_id):
        raise DrillError("REFUSING_UNOWNED_DIRECTORY_CLEANUP")
    shutil.rmtree(directory)


def verify_local_references(references, uploads):
    checked, unavailable, seen = 0, 0, set()
    for ref in references:
        if ref.get("externalKey"):
            unavailable += 1
            continue
        name = ref.get("storedName")
        if not name:
            continue
        if Path(name).name != name or "\\" in name or "/" in name:
            raise DrillError("UNSAFE_STORED_FILE_NAME")
        kind = ref["kind"]
        if kind not in ("documents", "tickets"):
            raise DrillError("UNSUPPORTED_FILE_STORAGE_KIND")
        path = uploads / ("documents" if kind == "documents" else "ticket-attachments") / name
        if not path.is_file() or path.is_symlink():
            unavailable += 1
            continue
        if ref.get("bytes") is not None and path.stat().st_size != ref["bytes"]:
            raise DrillError("REFERENCED_FILE_SIZE_MISMATCH")
        if ref.get("sha256") and digest(path) != ref["sha256"]:
            raise DrillError("REFERENCED_FILE_HASH_MISMATCH")
        seen.add((kind, name));checked += 1
    return {"references": checked, "uniqueFiles": len(seen), "unavailable": unavailable}


REFERENCES_SQL = """
SELECT coalesce(json_agg(r), '[]'::json) FROM (
 SELECT storage_kind AS kind, stored_name AS "storedName", size_bytes AS bytes,
        sha256, external_key AS "externalKey"
 FROM warehouse.entity_documents WHERE stored_name IS NOT NULL OR external_key IS NOT NULL
 UNION ALL SELECT 'tickets', stored_name, size_bytes, NULL, NULL FROM warehouse.ticket_attachments
 UNION ALL SELECT 'documents', stored_name, size_bytes, NULL, NULL FROM warehouse.lease_documents
 UNION ALL SELECT 'documents', stored_name, size_bytes, NULL, NULL FROM warehouse.tenant_note_attachments
) r;
"""

CONSTRAINTS_SQL = """SELECT json_build_object(
 'total',count(*),'notValidated',count(*) FILTER(WHERE NOT convalidated))
 FROM pg_catalog.pg_constraint
 WHERE connamespace='warehouse'::regnamespace AND contype IN ('f','c');"""

# Applied only after restoring into our owned, networkless disposable container.
# No constraint name is exempt; invalid historical rows fail the whole block.
VALIDATE_CONSTRAINTS_SQL = """
SET search_path=pg_catalog;
SET statement_timeout='60s';
SET lock_timeout='5s';
DO $wirehouse_restore_validation$
DECLARE pending record;
BEGIN
 FOR pending IN
  SELECT n.nspname, r.relname, c.conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class r ON r.oid=c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace
  WHERE n.nspname='warehouse' AND c.contype IN ('f','c') AND NOT c.convalidated
  ORDER BY n.nspname,r.relname,c.conname
 LOOP
  EXECUTE format('ALTER TABLE %I.%I VALIDATE CONSTRAINT %I',
                 pending.nspname,pending.relname,pending.conname);
 END LOOP;
END
$wirehouse_restore_validation$;
"""


def validate_restored_constraints(read_snapshot, execute_validation, metrics):
    before = read_snapshot()
    metrics.update({"total": before["total"], "notValidatedBefore": before["notValidated"],
                    "validatedByDrill": 0, "notValidatedAfter": before["notValidated"],
                    "validationScope": "isolated_restored_database"})
    if before["total"] < 1:
        raise DrillError("RESTORED_CONSTRAINTS_REQUIRED")
    if before["notValidated"]:
        try:
            execute_validation(VALIDATE_CONSTRAINTS_SQL)
        except Exception as error:
            raise DrillError("RESTORED_CONSTRAINT_VALIDATION_FAILED") from error
    after = read_snapshot()
    metrics["notValidatedAfter"] = after["notValidated"]
    metrics["validatedByDrill"] = before["notValidated"] - after["notValidated"]
    if after["total"] != before["total"] or after["notValidated"]:
        raise DrillError("RESTORED_CONSTRAINTS_NOT_VALIDATED")
    return metrics


def perform_drill(backup, work_root, report_path, image="postgres:16-alpine", keep_files=False):
    if os.name != "posix" or not Path(work_root).is_absolute():
        raise DrillError("LINUX_AND_ABSOLUTE_WORK_ROOT_REQUIRED")
    work_root = Path(work_root).resolve()
    if work_root == Path("/") or work_root.is_relative_to(Path("/opt/wirehouse")) or work_root.is_relative_to(Path("/var/www")):
        raise DrillError("ISOLATED_WORK_ROOT_REQUIRED")
    if report_path.exists() or report_path.resolve().is_relative_to(backup["directory"]):
        raise DrillError("NEW_REPORT_OUTSIDE_BACKUP_REQUIRED")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,255}", image):
        raise DrillError("INVALID_POSTGRES_IMAGE")
    work_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if work_root.is_symlink() or work_root.stat().st_mode & 0o077:
        raise DrillError("PRIVATE_WORK_ROOT_REQUIRED")
    if shutil.disk_usage(work_root).free < backup["expandedBytes"] + 256 * MIB:
        raise DrillError("INSUFFICIENT_DRILL_DISK_SPACE")
    run_id = uuid.uuid4().hex; name = "wirehouse-restore-" + run_id
    directory = work_root / name; directory.mkdir(mode=0o700)
    (directory / ".restore-drill-id").write_text(run_id, "ascii")
    result = {"schemaVersion": 1, "runId": run_id, "passed": False,
              "backupSha256": backup["checksums"], "productionDatabaseContacted": False,
              "network": "none", "publishedPorts": 0, "hostMounts": 0,
              "sourceFilesModified": False, "restoreExecuted": False}
    phase = "extract_uploads"; started = time.monotonic(); created = False
    def command(args, *, data=None, stdin=None, timeout=180):
        with (directory / "command-errors.private.log").open("ab") as errors:
            Path(errors.name).chmod(0o600)
            process = subprocess.run(args, input=data, stdin=stdin, stdout=subprocess.PIPE,
                                     stderr=errors, timeout=timeout, check=False)
        if process.returncode:
            raise DrillError("COMMAND_FAILED_" + phase.upper())
        return process.stdout
    def fingerprint(args, *, stdin=None):
        with (directory / "command-errors.private.log").open("ab") as errors:
            Path(errors.name).chmod(0o600)
            process = subprocess.Popen(args, stdin=stdin, stdout=subprocess.PIPE, stderr=errors)
            deadline = time.monotonic() + 180
            # Timer also bounds a child blocked while producing its SQL stream.
            import threading
            timer = threading.Timer(180, process.kill); timer.start()
            try:
                value = data_fingerprint(process.stdout)
                if process.wait(timeout=max(1, deadline-time.monotonic())):
                    raise DrillError("DATABASE_FINGERPRINT_COMMAND_FAILED")
                return value
            finally:
                timer.cancel();process.stdout.close()
                if process.poll() is None: process.kill();process.wait()
    try:
        result["uploads"] = extract_uploads(backup, directory / "uploads")
        phase = "inspect_image"
        image_id = command(["docker", "image", "inspect", "--format", "{{.Id}}", image]).decode().strip()
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", image_id):
            raise DrillError("LOCAL_POSTGRES_IMAGE_REQUIRED")
        result["postgresImageId"] = image_id
        phase = "start_isolated_postgres"
        created = True
        command(container_command(name, run_id, image_id))
        phase = "wait_postgres"
        for attempt in range(60):
            pid = subprocess.run(["docker", "exec", name, "cat", "/proc/1/comm"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5)
            if pid.returncode or pid.stdout.strip() != b"postgres":
                time.sleep(1);continue
            probe = subprocess.run(["docker", "exec", name, "pg_isready", "-U", "restore_check", "-d", "wirehouse_restore"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            if probe.returncode == 0: break
            time.sleep(1)
        else: raise DrillError("ISOLATED_POSTGRES_STARTUP_TIMEOUT")
        phase = "read_expected_database"
        with (backup["directory"] / "database.dump").open("rb") as stream:
            expected = fingerprint(["docker", "exec", "-i", name, "pg_restore", "--data-only", "--no-owner", "--no-acl", "--file=-"], stdin=stream)
        if expected["tables"] == 0: raise DrillError("EMPTY_DATABASE_DUMP")
        phase = "restore_database"
        with (backup["directory"] / "database.dump").open("rb") as stream:
            command(["docker", "exec", "-i", name, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "-U", "restore_check", "-d", "wirehouse_restore"], stdin=stream)
        result["restoreExecuted"] = True
        phase = "compare_database"
        actual = fingerprint(["docker", "exec", name, "pg_dump", "--data-only", "--no-owner", "--no-acl", "-U", "restore_check", "-d", "wirehouse_restore"])
        if actual != expected: raise DrillError("RESTORED_DATABASE_CONTENT_MISMATCH")
        result["database"] = actual
        phase = "check_restored_constraints"
        psql = ["docker", "exec", "-i", name, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-At", "-U", "restore_check", "-d", "wirehouse_restore"]
        result["constraints"] = {}
        constraints = validate_restored_constraints(
            lambda: json.loads(command(psql, data=CONSTRAINTS_SQL.encode("utf8"))),
            lambda sql: command(psql, data=sql.encode("utf8")), result["constraints"])
        if constraints["validatedByDrill"]:
            phase = "recheck_data_after_constraint_validation"
            unchanged = fingerprint(["docker", "exec", name, "pg_dump", "--data-only", "--no-owner", "--no-acl", "-U", "restore_check", "-d", "wirehouse_restore"])
            if unchanged != expected:
                raise DrillError("CONSTRAINT_VALIDATION_CHANGED_DATABASE_CONTENT")
        constraints["dataUnchangedByValidation"] = True
        phase = "check_supported_database_storage"
        large_objects = command(["docker", "exec", name, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-At", "-U", "restore_check", "-d", "wirehouse_restore", "-c", "SELECT count(*) FROM pg_largeobject_metadata;"])
        if large_objects.strip() != b"0":
            raise DrillError("POSTGRES_LARGE_OBJECT_VERIFICATION_REQUIRED")
        phase = "check_file_references"
        refs = json.loads(command(["docker", "exec", "-i", name, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-At", "-U", "restore_check", "-d", "wirehouse_restore"], data=REFERENCES_SQL.encode("utf8")))
        result["fileReferences"] = verify_local_references(refs, directory / "uploads")
        if result["fileReferences"]["unavailable"]:
            raise DrillError("BACKUP_HAS_UNAVAILABLE_OR_EXTERNAL_FILE_REFERENCES")
        phase = "recheck_source_checksums"
        for filename, expected_hash in backup["checksums"].items():
            if digest(backup["directory"] / filename) != expected_hash:
                raise DrillError("BACKUP_CHANGED_DURING_DRILL")
        result["passed"] = True
    except Exception as error:
        result["errorCode"] = str(error) if isinstance(error, DrillError) else type(error).__name__
        result["phase"] = phase
    finally:
        result["elapsedSeconds"] = round(time.monotonic()-started, 3)
        if created:
            phase = "cleanup_container"
            try:
                label = command(["docker", "inspect", "--format", '{{index .Config.Labels "'+LABEL+'"}}', name], timeout=15).decode().strip()
                if label != run_id: raise DrillError("REFUSING_UNOWNED_CONTAINER_CLEANUP")
                command(["docker", "rm", "--force", name], timeout=30)
                result["containerRemoved"] = True
            except Exception:
                result["passed"] = False;result["containerRemoved"] = False
                result["cleanupErrorCode"] = "OWNED_CONTAINER_CLEANUP_FAILED"
        else: result["containerRemoved"] = True
        report_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd = os.open(report_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w", encoding="utf8") as report:
            json.dump(result, report, indent=2); report.write("\n")
        if result["passed"] and not keep_files:
            cleanup_directory(work_root, directory, run_id)
    return result


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backup-dir", type=Path)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--work-root", type=Path, default=Path("/var/tmp/wirehouse-restore-drills"))
    parser.add_argument("--postgres-image", default="postgres:16-alpine")
    parser.add_argument("--keep-files", action="store_true")
    parser.add_argument("--validate-only", action="store_true")
    parser.add_argument("--constraint-validation-sql", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        if args.constraint_validation_sql:
            print(VALIDATE_CONSTRAINTS_SQL);return 0
        if args.backup_dir is None:
            raise DrillError("BACKUP_DIRECTORY_REQUIRED")
        backup = validate_backup(args.backup_dir)
        if args.validate_only:
            print(json.dumps({"validationPassed": True, "restoreExecuted": False,
                              "archiveFiles": len(backup["files"]), "expandedBytes": backup["expandedBytes"]}))
            return 0
        if not args.report or not args.report.is_absolute():
            raise DrillError("ABSOLUTE_NEW_REPORT_REQUIRED")
        result = perform_drill(backup, args.work_root, args.report, args.postgres_image, args.keep_files)
        print(json.dumps(result));return 0 if result["passed"] else 1
    except Exception as error:
        code = str(error) if isinstance(error, DrillError) else type(error).__name__
        print(json.dumps({"passed": False, "restoreExecuted": False, "errorCode": code}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
