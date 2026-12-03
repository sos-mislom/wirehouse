"""Check a built APK, AAB, IPA or simulator .app for embedded server credentials."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

# Public OAuth client IDs, push sender IDs and Firebase mobile API keys ship by design.
private_names = {".env", "keystore.properties", "service-account.json", "firebase-adminsdk.json"}
patterns = (
    re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----"),
    re.compile(rb'"type"\s*:\s*"service_account"'),
    re.compile(rb"\b(?:ghp_|github_pat_)[a-zA-Z0-9_]{36,}\b"),
    re.compile(rb"\b(?:xoxb|xoxp)-\d{7,}-\d{7,}-[A-Za-z0-9-]{12,}\b"),
    re.compile(rb"\b\d{7,12}:[\w-]{35}\b"),
)

def inspect(name, stream):
    base = Path(name).name.lower()
    if base in private_names or base.endswith((".p12", ".pfx", ".jks", ".keystore", ".p8")):
        return True
    previous = b""
    while block := stream.read(1024 * 1024):
        data = previous + block
        if any(pattern.search(data) for pattern in patterns):
            return True
        previous = data[-512:]
    return False

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path)
    artifact = parser.parse_args().artifact
    hits = []
    count = 0
    digest = None
    if artifact.is_dir() and artifact.suffix == ".app":
        for path in sorted(artifact.rglob("*")):
            if path.is_file() and not path.is_symlink():
                count += 1
                with path.open("rb") as stream:
                    if inspect(path.name, stream):
                        hits.append(path.relative_to(artifact).as_posix())
    else:
        with artifact.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        with zipfile.ZipFile(artifact) as package:
            for entry in package.infolist():
                if not entry.is_dir():
                    count += 1
                    with package.open(entry) as stream:
                        if inspect(entry.filename, stream):
                            hits.append(entry.filename)
    if not count:
        sys.exit("The package is empty")
    print(json.dumps({"artifact": artifact.name, "sha256": digest, "filesChecked": count,
                      "matchingFiles": hits, "passed": not hits}, indent=2))
    return bool(hits)

if __name__ == "__main__":
    sys.exit(main())
