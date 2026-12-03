"""Check the delivered ZIP, including the SQL bytes advertised in its data dictionary."""
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def verify(path):
    with ZipFile(path) as archive:
        bad_file = archive.testzip()
        if bad_file:
            raise ValueError(f"Damaged ZIP member: {bad_file}")
        schema = json.loads(archive.read("docs/api/database-schema.json"))
        prefix = "apps/api/src/persistence/migrations/"
        actual = {
            name[len(prefix):]: hashlib.sha256(archive.read(name)).hexdigest()
            for name in archive.namelist() if name.startswith(prefix) and name.endswith(".sql")
        }
        declared = {m["name"]: m["sha256"] for m in schema["migrations"]}
        if not actual or actual != declared:
            raise ValueError("Delivered SQL files differ from the data dictionary")
        api = json.loads(archive.read("docs/api/openapi.json"))
        if not api["openapi"].startswith("3.") or not api["paths"]:
            raise ValueError("Missing OpenAPI 3 contract")
        return {
            "revision": archive.comment.decode("ascii"),
            "openapi": api["openapi"],
            "paths": len(api["paths"]),
            "tables": len(schema["tables"]),
            "foreignKeys": len(schema["foreignKeys"]),
            "verifiedSqlChecksums": len(actual),
        }


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1])), indent=2))
