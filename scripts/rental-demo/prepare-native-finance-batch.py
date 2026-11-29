"""Prepare/reuse ordinary native finance cases from the exact completed parent.

Default is pure planning. Apply uses one guarded COPY-only native connection;
execute_batch(app,...) can reuse the root's existing handle. No HTTP or direct
accounting movements, no modification of the parent plan or old journals.
"""
import argparse
import copy
import datetime as dt
import hashlib
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import sys

s = importlib.util.spec_from_file_location("batch_native_finance", Path(__file__).with_name("seed-native-finance.py"))
finance = importlib.util.module_from_spec(s); s.loader.exec_module(finance)
base = finance.base


def past_full_periods(lease, as_of, maximum=2):
    current = dt.date.fromisoformat(as_of).replace(day=1) - dt.timedelta(days=1)
    values = []
    for _ in range(36):
        start = current.replace(day=1)
        if lease["startDate"] <= start.isoformat() and lease["endDate"] >= current.isoformat(): values.append(start.isoformat()[:7])
        if len(values) == maximum: return sorted(values)
        current = start - dt.timedelta(days=1)
    raise base.SeedError("TWO_PAST_FULL_NATIVE_LEASE_PERIODS_REQUIRED:" + lease["key"])


def build_batch(dataset, parent, checkpoint, carry):
    identity_guard = {"namespace": parent["namespace"], "baseIdentityHash": checkpoint["baseIdentityHash"]}
    if dataset["namespace"] != parent["namespace"] or carry["namespace"] != parent["namespace"] or carry["baseIdentityHash"] != checkpoint["baseIdentityHash"]:
        raise base.SeedError("FINANCE_BATCH_PARENT_SCOPE_MISMATCH")
    for row in parent["rows"]:
        saved = checkpoint["entries"].get(row["key"], {})
        if saved.get("status") not in {"created", "preserved"} or saved.get("definitionHash") != base.digest(row):
            raise base.SeedError("COMPLETE_NATIVE_PARENT_REQUIRED:" + row["key"])
    leases = [l for l in dataset["records"]["leases"] if l["accountingMaster"] == "one_c"]
    leases.sort(key=lambda l: (l["organizationId"], l["key"]))
    cases = []
    for index, lease in enumerate(leases, 1):
        periods = past_full_periods(lease, dataset["asOf"])
        plan = finance.build_plan(parent, periods, include_deposit=False, bootstrap=True, lease_key="rental-document/" + lease["key"])
        cases.append({"key": f"{index:02d}-rent-" + lease["key"], "kind": "rent", "leaseKey": lease["key"], "organizationId": lease["organizationId"], "periods": periods, "plan": plan})
    # Lease 3 has no utility/common/registration addenda in this fixture. The
    # explicit October deposit addendum therefore remains its current terms;
    # source lease1/2 demo work and registered meters stay untouched.
    deposit_lease = next((l for l in leases if l["key"] == "lease-3" and l["stage"] == "active"), None)
    if deposit_lease is None: raise base.SeedError("ISOLATED_ACTIVE_DEPOSIT_LEASE_REQUIRED")
    deposit_period = past_full_periods(deposit_lease, dataset["asOf"], 1)[0]
    deposit = finance.build_plan(parent, [deposit_period], include_deposit=True, bootstrap=True, deposit_amount_minor=2400000, lease_key="rental-document/" + deposit_lease["key"])
    # Keep exact issued row definitions, omit rent already covered above.
    deposit["rows"] = [r for r in deposit["rows"] if r["operation"] != "accrual" and not (r["operation"] == "payment" and not r["deposit"])]
    cases.append({"key": "90-deposit-lease-3", "kind": "deposit", "leaseKey": deposit_lease["key"], "organizationId": deposit_lease["organizationId"], "periods": [deposit_period], "plan": deposit, "depositAmountMinor": 2400000, "invoiceIsNotDebtMovement": True})
    historical = next((l for l in leases if l["key"] == "historical-lease-2" and l["stage"] == "terminated"), None)
    if historical is None: raise base.SeedError("SEPARATE_HISTORICAL_TERMINATION_FIXTURE_REQUIRED")
    termination = finance.build_plan(parent, [past_full_periods(historical, dataset["asOf"], 1)[0]], include_deposit=False, termination_key="rental-document/" + historical["key"])
    termination["rows"] = [r for r in termination["rows"] if r["operation"] == "termination"]
    cases.append({"key": "91-termination-historical-lease-2", "kind": "termination", "leaseKey": historical["key"], "organizationId": historical["organizationId"], "periods": [], "plan": termination})
    return {"schemaVersion": 1, **identity_guard, "datasetHash": base.digest(dataset), "parentPlanHash": base.digest(parent), "parentCheckpointHash": base.digest(checkpoint), "initialCarryHash": base.digest(carry), "cases": cases, "nativeCalls": 0, "nativePassClaimed": False, "productionWrites": False, "externalCalls": False}


def merge_confirmed(checkpoints):
    first = checkpoints[0]; entries = {}
    for checkpoint in checkpoints:
        if checkpoint["namespace"] != first["namespace"] or checkpoint["baseIdentityHash"] != first["baseIdentityHash"]:
            raise base.SeedError("MERGED_FINANCE_CARRY_SCOPE_MISMATCH")
        for key, saved in checkpoint["entries"].items():
            if saved.get("status") not in {"created", "preserved"} or not saved.get("snapshot") or saved.get("snapshotHash") != base.digest(saved["snapshot"]):
                raise base.SeedError("MERGED_FINANCE_CARRY_UNCONFIRMED:" + key)
            if key in entries and any(entries[key].get(k) != saved.get(k) for k in ["definitionHash", "nativeId", "snapshotHash"]):
                raise base.SeedError("MERGED_FINANCE_CARRY_CONFLICT:" + key)
            entries.setdefault(key, copy.deepcopy(saved))
    return {"schemaVersion": 1, "namespace": first["namespace"], "baseIdentityHash": first["baseIdentityHash"], "entries": entries, "sourceCheckpointHashes": [base.digest(c) for c in checkpoints], "sourceCheckpoints": checkpoints}


def execute_batch(app, batch, parent, parent_checkpoint, initial_carry, approved, output, identity, *, max_cases=None):
    if (str(app.Metadata.Name), str(app.Metadata.Vendor), str(app.Metadata.Version)) != ("АрендаИУправлениеНедвижимостью", 'Фирма "ЭЛИАС"', "3.0.211.21/3.3.3.354"):
        raise base.SeedError("EXACT_NATIVE_RENTAL_CONFIGURATION_REQUIRED")
    if base.digest(identity) != batch["baseIdentityHash"] or base.digest(parent) != batch["parentPlanHash"] or base.digest(parent_checkpoint) != batch["parentCheckpointHash"] or base.digest(initial_carry) != batch["initialCarryHash"]:
        raise base.SeedError("IMMUTABLE_FINANCE_BATCH_INPUT_CHANGED")
    if not approved.get("approvedNoVatFictionalScenario"): raise base.SeedError("EXPLICIT_FICTIONAL_TAX_SCENARIO_REQUIRED")
    aliases = {r["logicalId"]: parent_checkpoint["entries"][r["key"]]["nativeId"] for r in parent["rows"]}
    checkpoints, results = [initial_carry], []
    prerequisites, _ = finance.resolve_finance_prerequisites(app, parent, approved)
    for case in batch["cases"]:
        if max_cases is not None and len(results) >= max_cases: break
        target = Path(output) / case["key"]; plan = case["plan"]
        finance.require_complete_native_parent(parent, plan, parent_checkpoint, identity)
        adapter = finance.FinanceAdapter(app, prerequisites, aliases.copy())
        journal = base.Journal(target / "checkpoint.json", batch["namespace"], identity)
        if not journal.data["entries"]:
            finance.carry_selected_checkpoint(plan, adapter, journal, merge_confirmed(checkpoints))
        # All selected/native shared anchors are checked before any setup write.
        for row in plan["rows"]: adapter.scope(row)
        result = finance.execute(plan, adapter, journal)
        base.save_json(target / "result.private.json", result)
        if not result["complete"]: raise base.SeedError("FINANCE_BATCH_CASE_INCOMPLETE:" + case["key"])
        checkpoints.append(copy.deepcopy(journal.data)); results.append({"key": case["key"], **result})
        base.save_json(Path(output) / "progress.private.json", {"complete": len(results) == len(batch["cases"]), "results": results, "productionWrites": False, "externalCalls": False})
    return {"complete": len(results) == len(batch["cases"]), "results": results, "productionWrites": False, "externalCalls": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["package", "native-seed", "carry-from", "output"]: parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--prerequisites", type=Path); parser.add_argument("--copy-root", type=Path); parser.add_argument("--mode", choices=["attach", "batch"], default="attach"); parser.add_argument("--max-cases", type=int); parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    dataset = json.loads((args.package / "dataset.json").read_text("utf8")); manifest = json.loads((args.package / "manifest.json").read_text("utf8"))
    if base.digest(dataset) != manifest["datasetSha256"]: raise base.SeedError("DATASET_HASH_MISMATCH")
    parent = json.loads((args.native_seed / "execution-plan.json").read_text("utf8")); checkpoint = json.loads((args.native_seed / "checkpoint.json").read_text("utf8")); carry = json.loads(args.carry_from.read_text("utf8"))
    batch = build_batch(dataset, parent, checkpoint, carry); path = args.output / "batch-plan.json"
    if path.exists() and base.digest(json.loads(path.read_text("utf8"))) != base.digest(batch): raise base.SeedError("IMMUTABLE_BATCH_PLAN_DIFFERS")
    base.save_json(path, batch)
    for case in batch["cases"]: base.save_json(args.output / case["key"] / "execution-plan.json", case["plan"])
    if not args.apply: print(json.dumps({"status": "planned", "cases": len(batch["cases"]), "nativeCalls": 0, "batchHash": base.digest(batch)})); return
    sys.path.insert(0, str(base.ROOT / "integrations/one-c")); from native_connection import connect_native, normalize_infobase_identity
    connection = os.environ.get("ONE_C_CONNECTION_STRING", ""); identity = normalize_infobase_identity(connection); expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or ".local" not in Path(expected).parts: raise base.SeedError("ONLY_EXPLICIT_RENTAL_COPY_ALLOWED")
    approved = json.loads(args.prerequisites.read_text("utf8")) if args.prerequisites else {}
    handle = connect_native(connection, args.mode)
    try:
        result = execute_batch(handle.application, batch, parent, checkpoint, carry, approved, args.output, identity, max_cases=args.max_cases)
        base.save_json(args.output / "result.private.json", result); print(json.dumps(result))
    finally: handle.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, base.SeedError) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
