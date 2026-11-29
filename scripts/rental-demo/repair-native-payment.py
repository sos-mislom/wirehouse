"""Explicit normal correction of one exact journal-owned fictional COPY payment.

probe(app, paths) prepares only; execute(app, paths) is a separately approved
mutation. Neither opens a native connection. Original seed plans/checkpoints
remain immutable, and uncertain repair outcomes never trigger another Write.
"""
import copy
import importlib.util
import json
import ntpath
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location("owned_payment_finance", Path(__file__).with_name("seed-native-finance.py"))
finance = importlib.util.module_from_spec(spec); spec.loader.exec_module(finance)
base = finance.base
ALLOWED = Path("D:/Users/User/Desktop/whirehouse/repo/.local/rental-exchange-20261129/one-c").resolve()


def path(value, *, exists=True):
    result = Path(value).resolve(strict=exists)
    if not result.is_relative_to(ALLOWED) or result.suffix.lower() != ".json":
        raise base.SeedError("EXACT_CANONICAL_NATIVE_PROOF_PATH_REQUIRED")
    return result


def load(value):
    return json.loads(path(value).read_text("utf-8-sig"))


def context(app, command):
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Vendor) != 'Фирма "ЭЛИАС"' or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
        raise base.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    plan, checkpoint, parent = load(command["planPath"]), load(command["checkpointPath"]), load(command["parentCheckpointPath"])
    sys.path.insert(0, str(base.ROOT / "integrations/one-c"))
    from native_connection import normalize_infobase_identity
    identity = normalize_infobase_identity(str(app.InfoBaseConnectionString()))
    expected = ("file", ntpath.normcase(ntpath.normpath(str(ALLOWED / "rental-copy"))))
    if identity != expected or parent.get("baseIdentityHash") != base.digest(identity):
        raise base.SeedError("ONLY_EXACT_CONFIRMED_RENTAL_COPY_ALLOWED")
    if checkpoint.get("namespace") != plan["namespace"] or parent.get("namespace") != plan["namespace"] or checkpoint.get("baseIdentityHash") != parent.get("baseIdentityHash"):
        raise base.SeedError("NATIVE_REPAIR_SCOPE_MISMATCH")
    selected = [row for row in plan["rows"] if row["key"] == command["key"]]
    if len(selected) != 1 or selected[0]["operation"] != "payment":
        raise base.SeedError("EXACT_OWNED_PAYMENT_INTENT_REQUIRED")
    row = selected[0]; saved = checkpoint["entries"].get(row["key"], {})
    if saved.get("definitionHash") != base.digest(row) or saved.get("nativeId") != row["logicalId"] or saved.get("status") not in {"write_intent", "write_outcome_unknown"}:
        raise base.SeedError("EXACT_UNCONFIRMED_OWNED_PAYMENT_INTENT_REQUIRED")
    owned_lease = parent["entries"].get(row["lease"]["key"], {})
    if owned_lease.get("definitionHash") != base.digest(row["lease"]) or owned_lease.get("status") not in {"created", "preserved"}:
        raise base.SeedError("CONFIRMED_MANIFEST_LEASE_REQUIRED")
    aliases = {r["logicalId"]: checkpoint["entries"][r["key"]]["nativeId"] for r in plan["rows"] if r["key"] in checkpoint["entries"] and checkpoint["entries"][r["key"]].get("nativeId")}
    aliases[row["lease"]["logicalId"]] = owned_lease["nativeId"]
    adapter = finance.FinanceAdapter(app, {}, aliases)
    obj = adapter.find(row)
    if obj is None or not obj.Posted or obj.DeletionMark or str(obj.Комментарий) != "Аренда / " + row["logicalId"]:
        raise base.SeedError("EXACT_POSTED_OWNED_PAYMENT_REQUIRED")
    basis = adapter.scope(row)
    if adapter.native_id(obj.Организация) != adapter.native_id(basis.Организация) or adapter.native_id(obj.Контрагент) != adapter.native_id(basis.Контрагент):
        raise base.SeedError("NATIVE_REPAIR_ORGANIZATION_OR_PARTY_MISMATCH")
    adapter.prerequisites["bankAccount/" + adapter.native_id(basis.Организация)] = base.reference("Catalog.БанковскиеСчета", adapter.native_id(obj.СчетОрганизации))
    owned_contracts = {entry["nativeId"] for entry in parent["entries"].values() if entry.get("metadata") == "Catalog.ДоговорыКонтрагентов" and entry.get("status") in {"created", "preserved"}}
    if adapter.native_id(obj.ДоговорКонтрагента) not in owned_contracts:
        raise base.SeedError("NATIVE_REPAIR_FOREIGN_CONTRACT_FORBIDDEN")
    return adapter, row, obj, {"planHash": base.digest(plan), "checkpointHash": base.digest(checkpoint), "parentCheckpointHash": base.digest(parent), "baseIdentityHash": parent["baseIdentityHash"]}


def snapshot(adapter, obj, row):
    app = adapter.app; meta = getattr(app.Metadata.Documents, row["metadata"].split(".", 1)[1])
    def serialize(value): return str(app.ValueToStringInternal(value))
    values = {name: serialize(getattr(obj, name)) for name in ["Date", "Number", "Posted", "DeletionMark"]}
    for index in range(meta.Attributes.Count()):
        name = str(meta.Attributes.Get(index).Name); values[name] = serialize(getattr(obj, name))
    tables = {}
    for index in range(meta.TabularSections.Count()):
        section = meta.TabularSections.Get(index); name = str(section.Name); table = getattr(obj, name)
        columns = [str(section.Attributes.Get(i).Name) for i in range(section.Attributes.Count())]
        tables[name] = [{column: serialize(getattr(table.Get(i), column)) for column in columns} for i in range(table.Count())]
    result = {"nativeId": adapter.native_id(obj.Ref), "dataVersion": serialize(obj.DataVersion), "values": values, "tables": tables, "movements": {}}
    for register in ["AccumulationRegister.АР_ВзаиморасчетыПоАренде", "AccountingRegister.Хозрасчетный"]:
        query = app.NewObject("Query"); query.Text = "SELECT * FROM " + register + " WHERE Регистратор = &Recorder AND Активность ORDER BY НомерСтроки"
        query.SetParameter("Recorder", obj.Ref); actual = query.Execute(); rows = actual.Select()
        columns = [str(actual.Columns.Get(i).Name) for i in range(actual.Columns.Count())]
        records = []
        while rows.Next(): records.append({name: serialize(getattr(rows, name)) for name in columns})
        result["movements"][register] = records
    return result


def probe(app, command):
    """Prepare a separately archived immutable before-version, without Write."""
    adapter, row, obj, bindings = context(app, command)
    before = snapshot(adapter, obj, row)
    if command.get("verifyRollbackOnly"):
        approved = load(command["repairPlanPath"])
        return {"nativeBusinessWrites": 0, "httpCalls": 0, "actualHash": base.digest(before), "approvedBeforeHash": approved["beforeHash"],
                "rollbackSnapshotMatches": base.digest(before) == approved["beforeHash"],
                "contractAccountingEnabled": bool(app.GetFunctionalOption("ВестиУчетПоДоговорам")),
                "contractAccountingConstant": bool(app.Constants.ВестиУчетПоДоговорам.Get())}
    output = path(command["repairPlanPath"], exists=False)
    repair = {"schemaVersion": 1, "key": row["key"], "nativeId": row["logicalId"], "definitionHash": base.digest(row), **bindings,
              "before": before, "beforeHash": base.digest(before), "normalRepostingOnly": True,
              "nativeBusinessWrites": 0, "httpCalls": 0, "originalCheckpointsChanged": False}
    if output.exists() and load(output) != repair:
        raise base.SeedError("IMMUTABLE_REPAIR_PLAN_DIFFERS")
    base.save_json(output, repair)
    return {key: value for key, value in repair.items() if key != "before"}


def execute(app, command):
    """One reviewed owned GUID; normal posting and verification before commit."""
    adapter, row, obj, bindings = context(app, command)
    approved = load(command["repairPlanPath"])
    if any(approved.get(key) != value for key, value in bindings.items()) or approved.get("key") != row["key"] or approved.get("nativeId") != row["logicalId"] or approved.get("definitionHash") != base.digest(row) or approved.get("beforeHash") != base.digest(approved.get("before")):
        raise base.SeedError("REPAIR_APPROVAL_BINDING_MISMATCH")
    journal_path = path(command["repairCheckpointPath"], exists=False)
    journal = load(journal_path) if journal_path.exists() else {"repairPlanHash": base.digest(approved), "status": "prepared"}
    if journal.get("repairPlanHash") != base.digest(approved): raise base.SeedError("IMMUTABLE_REPAIR_JOURNAL_DIFFERS")
    current = snapshot(adapter, obj, row)
    if journal["status"] in {"confirmed", "repair_outcome_unknown", "repair_write_intent"}:
        if journal["status"] == "confirmed" and base.digest(current) != journal.get("afterHash"):
            raise base.SeedError("CONFIRMED_REPAIR_CONTENT_CHANGED")
        proof = adapter.readback(obj, row)  # Recovery is read-only; never repost.
        journal.update(status="confirmed", recovered=True, after=current, afterHash=base.digest(current), proof=proof)
        base.save_json(journal_path, journal)
        return {"complete": True, "nativeBusinessWrites": 0, "recoveredReadOnly": True, "proof": proof}
    if base.digest(current) != approved["beforeHash"] or current["dataVersion"] != approved["before"]["dataVersion"]:
        raise base.SeedError("NATIVE_REPAIR_BEFORE_CHANGED")
    # Create an unpublished standard vendor-filled payment solely as a value
    # source. Its UUID equals the owned existing document but it is never saved.
    prepared = adapter.create(row)
    journal.update(status="repair_write_intent", beforeHash=approved["beforeHash"]); base.save_json(journal_path, journal)
    app.BeginTransaction()
    try:
        obj = adapter.find(row)
        if obj is None or base.digest(snapshot(adapter, obj, row)) != approved["beforeHash"]:
            raise base.SeedError("NATIVE_REPAIR_BEFORE_CHANGED")
        meta = getattr(app.Metadata.Documents, row["metadata"].split(".", 1)[1])
        original_number, original_id = str(obj.Number), adapter.native_id(obj.Ref)
        for index in range(meta.Attributes.Count()):
            name = str(meta.Attributes.Get(index).Name); setattr(obj, name, getattr(prepared, name))
        for index in range(meta.TabularSections.Count()):
            name = str(meta.TabularSections.Get(index).Name); getattr(obj, name).Load(getattr(prepared, name).Unload())
        obj.Date = prepared.Date
        adapter.validate_payment_scope(obj, row)
        if not obj.CheckFilling(): raise base.SeedError("NATIVE_REPAIR_CHECK_FILLING_REJECTED")
        adapter.write(obj, row)
        actual = adapter.find(row)
        proof = adapter.readback(actual, row)
        if adapter.native_id(actual.Ref) != original_id or str(actual.Number) != original_number:
            raise base.SeedError("NATIVE_REPAIR_IDENTITY_CHANGED")
        after = snapshot(adapter, actual, row)
        app.CommitTransaction()
    except Exception as error:
        details = adapter.write_diagnostics()
        try:
            inside = adapter.find(row)
            details["insideTransactionSnapshot"] = snapshot(adapter, inside, row) if inside is not None else None
            details["insideTransactionSnapshotHash"] = base.digest(details["insideTransactionSnapshot"])
        except Exception as diagnostic_error:
            details["insideTransactionDiagnosticFailure"] = type(diagnostic_error).__name__
        try:
            app.RollbackTransaction()
            details["rollbackReturned"] = True
        except Exception:
            details["rollbackReturned"] = False
        try:
            after_failure = adapter.find(row)
            current_snapshot = snapshot(adapter, after_failure, row) if after_failure is not None else None
            details["afterRollbackSnapshotHash"] = base.digest(current_snapshot)
            details["afterRollbackMatchesApprovedBefore"] = base.digest(current_snapshot) == approved["beforeHash"]
        except Exception as diagnostic_error:
            details["afterRollbackDiagnosticFailure"] = type(diagnostic_error).__name__
        journal.update(status="repair_outcome_unknown", diagnostic=base.native_diagnostic(error), **details); base.save_json(journal_path, journal)
        raise
    journal.update(status="confirmed", after=after, afterHash=base.digest(after), proof=proof); base.save_json(journal_path, journal)
    return {"complete": True, "nativeBusinessWrites": 1, "normalRepostingOnly": True, "proof": proof, "beforeHash": approved["beforeHash"], "afterHash": base.digest(after), "httpCalls": 0, "originalCheckpointsChanged": False}
