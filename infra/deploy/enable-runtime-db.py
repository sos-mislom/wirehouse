#!/usr/bin/env python3
"""Prepare the dedicated PostgreSQL login for the next application rollout."""
import base64
import fcntl
import hashlib
import hmac
import os
from pathlib import Path
import secrets
import subprocess
import tempfile


ROOT = Path("/opt/wirehouse")
HERE = Path(__file__).resolve().parent
ROLE = "wirehouse_runtime"


def atomic_write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
        try:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        os.chmod(temp, 0o600)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def verifier(password):
    # PostgreSQL SCRAM-SHA-256 verifier for a random ASCII login password.
    # Only the verifier is passed to the owner-side SQL statement.
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode("ascii"), salt, 4096)
    stored = hashlib.sha256(hmac.digest(key, b"Client Key", "sha256")).digest()
    server = hmac.digest(key, b"Server Key", "sha256")
    b64 = lambda data: base64.b64encode(data).decode("ascii")
    return f"SCRAM-SHA-256$4096:{b64(salt)}${b64(stored)}:{b64(server)}"


def sql(statement):
    args = ["docker", "compose", "-p", "wirehouse", "-f", "compose.yml", "exec", "-T",
            "db", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-v", f"runtime_role={ROLE}",
            "-U", "wirehouse", "-d", "wirehouse"]
    result = subprocess.run(args, cwd=ROOT, input=statement, capture_output=True, text=True)
    if result.returncode:
        raise SystemExit("PostgreSQL runtime role preparation failed")
    return result.stdout.strip()


def main():
    os.umask(0o077)
    with (ROOT / ".deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        env = ROOT / ".env"
        data = env.read_bytes()
        entries = [line.partition(b"=")[2] for line in data.splitlines() if line.startswith(b"RUNTIME_DB_PASSWORD=")]
        if len(entries) > 1:
            raise SystemExit("Ambiguous runtime credential in .env")
        exists = sql(f"SELECT count(*) FROM pg_roles WHERE rolname='{ROLE}'") == "1"
        if exists and not entries:
            raise SystemExit("Existing login has no managed credential. Resolve role ownership before adoption")
        if entries:
            password = entries[0].decode("ascii")
            if len(password) != 64 or any(c not in "0123456789abcdef" for c in password):
                raise SystemExit("Unexpected runtime password format")
        else:
            password = secrets.token_hex(32)
            # Persist first. A failed/interrupted database operation can now be
            # retried using the same secret while the old API stays available.
            atomic_write(env, data.rstrip(b"\r\n") + b"\nRUNTIME_DB_PASSWORD=" + password.encode() + b"\n")
        if not exists:
            sql(f"CREATE ROLE {ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{verifier(password)}'")
        sql((HERE / "runtime-grants.sql").read_text())
        # Authenticate the actual password before enabling the overlay, including
        # adoption of an existing login and retries after a partial run.
        check = subprocess.run(
            ["docker", "compose", "-p", "wirehouse", "-f", "compose.yml", "exec", "-T", "db",
             "sh", "-ec", 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -XAtq -h 127.0.0.1 -U wirehouse_runtime -d wirehouse -c "SELECT current_user"'],
            cwd=ROOT, input=password + "\n", text=True, capture_output=True)
        if check.returncode or check.stdout.strip() != ROLE:
            raise SystemExit("Runtime database login failed. The running service was not switched")
        atomic_write(ROOT / "compose.runtime.yml", (HERE / "compose.runtime.yml").read_bytes())
        print("Runtime login ready. The next updater uses this login for the API.")


if __name__ == "__main__":
    main()
