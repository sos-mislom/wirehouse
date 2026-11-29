"""Normal, journaled signature correction for manifest-owned signed/live leases.

No dates, amounts, documents or registers are rewritten. Root is the only native
runner; default is a no-COM plan and apply is limited to its disposable COPY.
"""
import argparse
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import sys

s = importlib.util.spec_from_file_location("signature_native_base", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(s); sys.modules[s.name] = base; s.loader.exec_module(base)


def build_plan(dataset, parent, checkpoint):
    if dataset["namespace"] != parent["namespace"] or checkpoint["namespace"] != parent["namespace"]:
        raise base.SeedError("SIGNATURE_PARENT_SCOPE_MISMATCH")
    rows = {r["key"]: r for r in parent["rows"]}; aliases = {}
    for key, row in rows.items():
        saved = checkpoint["entries"].get(key, {})
        if saved.get("status") not in {"created", "preserved"} or saved.get("definitionHash") != base.digest(row):
            raise base.SeedError("COMPLETE_CONFIRMED_NATIVE_PARENT_REQUIRED:" + key)
        aliases[row["logicalId"]] = saved["nativeId"]
    selected = []
    def owned_reference(value):
        if value.get("kind") == "resolved_prerequisite":
            value = parent.get("prerequisiteRefs", {}).get(value["key"], {})
        if value.get("kind") != "reference" or value.get("logicalId") not in aliases:
            raise base.SeedError("CONFIRMED_OWNED_CONTRACT_REFERENCE_REQUIRED")
        return aliases[value["logicalId"]]
    for lease in dataset["records"]["leases"]:
        if lease["stage"] not in {"active", "signed", "prolongation"} or lease["accountingMaster"] != "one_c": continue
        key = "contract/" + lease["key"]
        row = rows.get(key)
        if not row or row["metadata"] != "Catalog.ДоговорыКонтрагентов": raise base.SeedError("EXACT_OWNED_NATIVE_CONTRACT_REQUIRED")
        selected.append({"key": key, "nativeId": aliases[row["logicalId"]], "metadata": row["metadata"], "definitionHash": base.digest(row), "ownerId": owned_reference(row["fields"]["Владелец"]), "organizationId": owned_reference(row["fields"]["Организация"]), "number": row["fields"]["Номер"]["value"] if isinstance(row["fields"]["Номер"], dict) else row["fields"]["Номер"], "setSigned": True})
    if not selected: raise base.SeedError("MANIFEST_SIGNED_OR_ACTIVE_CONTRACT_REQUIRED")
    return {"schemaVersion": 1, "namespace": parent["namespace"], "baseIdentityHash": checkpoint["baseIdentityHash"], "parentPlanHash": base.digest(parent), "parentCheckpointHash": base.digest(checkpoint), "rows": selected, "productionWrites": False, "externalCalls": False}


class SignatureAdapter:
    def __init__(self, app): self.app = app; self.ids = base.NativeAdapter(app, {}, {})
    def object(self, row):
        obj = self.ids.ref(row["metadata"], row["nativeId"]).GetObject()
        if obj is None or obj.DeletionMark or obj.ДоговорЗакрыт or not obj.АР_АрендныйДоговор or self.ids.native_id(obj.Owner) != row["ownerId"] or self.ids.native_id(obj.Организация) != row["organizationId"] or str(obj.Номер) != row["number"]:
            raise base.SeedError("OWNED_NATIVE_CONTRACT_IDENTITY_CHANGED")
        return obj
    def snapshot(self, row):
        obj = self.object(row); fields = {}
        for name in ["Code", "Description", "Owner", "DeletionMark"]:
            fields[name] = base.digest(str(self.app.XMLString(getattr(obj, name))))
        metadata = self.app.Metadata.Catalogs.ДоговорыКонтрагентов
        for index in range(metadata.Attributes.Count()):
            name = str(metadata.Attributes.Get(index).Name)
            if name != "ДоговорПодписан": fields[name] = base.digest(str(self.app.XMLString(getattr(obj, name))))
        for index in range(metadata.TabularSections.Count()):
            section = metadata.TabularSections.Get(index); table = getattr(obj, str(section.Name)); values = []
            for line_index in range(table.Count()):
                line = table.Get(line_index)
                values.append({str(section.Attributes.Get(i).Name): str(self.app.XMLString(getattr(line, str(section.Attributes.Get(i).Name)))) for i in range(section.Attributes.Count())})
            fields["table/" + str(section.Name)] = base.digest(values)
        return {"nativeId": row["nativeId"], "signed": bool(obj.ДоговорПодписан), "protectedFieldsHash": base.digest(fields), "protectedFieldHashes": fields}
    def sign(self, row, before):
        self.app.BeginTransaction()
        try:
            if self.snapshot(row) != before: raise base.SeedError("NATIVE_SIGNATURE_CONCURRENT_CHANGE")
            obj = self.object(row); obj.ДоговорПодписан = True
            if not obj.CheckFilling(): raise base.SeedError("NATIVE_SIGNATURE_CHECK_FILLING_REJECTED")
            obj.Write()
            after = self.snapshot(row)
            if not after["signed"] or after["protectedFieldsHash"] != before["protectedFieldsHash"]:
                raise base.SeedError("NATIVE_SIGNATURE_UNRELATED_FIELDS_CHANGED")
            self.app.CommitTransaction()
            return after
        except Exception:
            try:
                if self.app.TransactionActive(): self.app.RollbackTransaction()
            except Exception: pass
            raise


def execute(plan, adapter, journal):
    if journal.data.setdefault("planHash", base.digest(plan)) != base.digest(plan): raise base.SeedError("IMMUTABLE_SIGNATURE_PLAN_DIFFERS")
    created = preserved = 0
    for row in plan["rows"]:
        saved = journal.data["entries"].get(row["key"])
        current = adapter.snapshot(row)
        if saved:
            if saved["definitionHash"] != base.digest(row) or current["protectedFieldsHash"] != saved["before"]["protectedFieldsHash"]:
                raise base.SeedError("NATIVE_SIGNATURE_CHECKPOINT_CHANGED")
            if not current["signed"]: raise base.SeedError("UNRESOLVED_NATIVE_SIGNATURE_OUTCOME")
            if saved.get("proof") and saved["proof"] != current: raise base.SeedError("NATIVE_SIGNATURE_PROOF_CHANGED")
            journal.update(row["key"], status="confirmed", proof=current); preserved += 1; continue
        journal.update(row["key"], definitionHash=base.digest(row), status="normal_write_intent", before=current)
        if current["signed"]:
            journal.update(row["key"], status="confirmed", proof=current); preserved += 1; continue
        try: proof = adapter.sign(row, current)
        except Exception as error:
            journal.update(row["key"], status="outcome_unknown", diagnostic=base.native_diagnostic(error), **(adapter.ids.write_diagnostics() if hasattr(adapter, "ids") else {})); raise
        journal.update(row["key"], status="confirmed", proof=proof); created += 1
    return {"complete": True, "signedNormally": created, "preserved": preserved, "changedFields": ["ДоговорПодписан"], "productionWrites": False, "externalCalls": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["package", "master-plan", "master-checkpoint", "output"]: parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--apply", action="store_true"); parser.add_argument("--copy-root", type=Path); parser.add_argument("--mode", choices=["attach", "batch"], default="attach")
    args = parser.parse_args(); dataset = json.loads((args.package / "dataset.json").read_text("utf8")); manifest = json.loads((args.package / "manifest.json").read_text("utf8"))
    if base.digest(dataset) != manifest["datasetSha256"]: raise base.SeedError("DATASET_HASH_MISMATCH")
    plan = build_plan(dataset, json.loads(args.master_plan.read_text("utf8")), json.loads(args.master_checkpoint.read_text("utf8")))
    path = args.output / "execution-plan.json"
    if path.exists() and base.digest(json.loads(path.read_text("utf8"))) != base.digest(plan): raise base.SeedError("IMMUTABLE_SIGNATURE_PLAN_DIFFERS")
    base.save_json(path, plan)
    if not args.apply: print(json.dumps({"status": "planned", "rows": len(plan["rows"]), "nativeCalls": 0})); return
    sys.path.insert(0, str(base.ROOT / "integrations/one-c")); from native_connection import normalize_infobase_identity, connect_native
    connection = os.environ.get("ONE_C_CONNECTION_STRING", ""); identity = normalize_infobase_identity(connection); expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or ".local" not in Path(expected).parts or base.digest(identity) != plan["baseIdentityHash"]:
        raise base.SeedError("ONLY_EXPLICIT_PARENT_RENTAL_COPY_ALLOWED")
    handle = connect_native(connection, args.mode)
    try:
        if str(handle.application.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(handle.application.Metadata.Vendor) != 'Фирма "ЭЛИАС"' or str(handle.application.Metadata.Version) != "3.0.211.21/3.3.3.354": raise base.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
        result = execute(plan, SignatureAdapter(handle.application), base.Journal(args.output / "checkpoint.json", plan["namespace"], identity))
        base.save_json(args.output / "result.private.json", result); print(json.dumps(result))
    finally: handle.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, base.SeedError) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
