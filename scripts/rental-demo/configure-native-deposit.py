"""One explicit COPY-only deposit constant change, separate from fixture creation.

The root supplies an existing native handle. Prepare is read-only; apply needs
the exact archived plan, and adoption is permitted only after verified Set.
Neither service, historical document, original base nor creation plan is edited.
"""
import importlib.util
import json
import ntpath
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location("deposit_finance", Path(__file__).with_name("seed-native-finance.py"))
finance = importlib.util.module_from_spec(spec); spec.loader.exec_module(finance)
base = finance.base
ALLOWED = Path("D:/Users/User/Desktop/whirehouse/repo/.local/rental-exchange-20261129/one-c").resolve()


def path(value, *, exists=True):
    result = Path(value).resolve(strict=exists)
    if not result.is_relative_to(ALLOWED) or result.suffix.lower() != ".json":
        raise base.SeedError("EXACT_CANONICAL_NATIVE_PROOF_PATH_REQUIRED")
    return result


def load(value): return json.loads(path(value).read_text("utf-8-sig"))


def context(app, command):
    if (str(app.Metadata.Name), str(app.Metadata.Vendor), str(app.Metadata.Version)) != ("АрендаИУправлениеНедвижимостью", 'Фирма "ЭЛИАС"', "3.0.211.21/3.3.3.354"):
        raise base.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    plan, checkpoint, parent = (load(command[name]) for name in ["planPath", "checkpointPath", "parentCheckpointPath"])
    sys.path.insert(0, str(base.ROOT / "integrations/one-c"))
    from native_connection import normalize_infobase_identity
    identity = normalize_infobase_identity(str(app.InfoBaseConnectionString()))
    if identity != ("file", ntpath.normcase(ntpath.normpath(str(ALLOWED / "rental-copy")))) or parent.get("baseIdentityHash") != base.digest(identity):
        raise base.SeedError("ONLY_EXACT_CONFIRMED_RENTAL_COPY_ALLOWED")
    if checkpoint.get("namespace") != plan["namespace"] or parent.get("namespace") != plan["namespace"] or checkpoint.get("baseIdentityHash") != parent.get("baseIdentityHash"):
        raise base.SeedError("NATIVE_CONFIGURATION_SCOPE_MISMATCH")
    rows = [row for row in plan["rows"] if row["operation"] == "deposit_constant"]
    if len(rows) != 1: raise base.SeedError("EXACT_DEPOSIT_CONSTANT_PLAN_REQUIRED")
    row = rows[0]
    services = [item for item in plan["rows"] if item["operation"] == "deposit_service" and item["logicalId"] == row["serviceId"]]
    if len(services) != 1: raise base.SeedError("EXACT_DEPOSIT_SERVICE_PLAN_REQUIRED")
    service = services[0]; saved = checkpoint["entries"].get(service["key"], {})
    if saved.get("definitionHash") != base.digest(service) or saved.get("nativeId") != service["logicalId"] or saved.get("status") not in {"created", "preserved"} or saved.get("snapshotHash") != base.digest(saved.get("snapshot")):
        raise base.SeedError("CONFIRMED_MANIFEST_DEPOSIT_SERVICE_REQUIRED")
    aliases = {entry["nativeId"]: entry["nativeId"] for source in [checkpoint, parent] for entry in source.get("entries", {}).values() if entry.get("nativeId")}
    adapter = finance.FinanceAdapter(app, {}, aliases)
    expected = adapter.ref("Catalog.Номенклатура", service["logicalId"])
    if base.digest(adapter.readback(expected.GetObject(), service)) != saved["snapshotHash"]:
        raise base.SeedError("CONFIRMED_DEPOSIT_SERVICE_CHANGED")
    bindings = {"planHash": base.digest(plan), "parentCheckpointHash": base.digest(parent), "baseIdentityHash": parent["baseIdentityHash"], "namespace": plan["namespace"], "definitionHash": base.digest(row)}
    return adapter, row, expected, checkpoint, bindings


def snapshot(adapter, expected, parent):
    app = adapter.app
    current = getattr(app.Constants, finance.DEPOSIT_CONSTANT).Get()
    if current.IsEmpty(): raise base.SeedError("EXACT_NONEMPTY_VENDOR_DEPOSIT_DEFAULT_REQUIRED")
    def service(ref):
        obj = ref.GetObject()
        if obj is None or obj.DeletionMark or not obj.Услуга: raise base.SeedError("LIVE_DEPOSIT_SERVICE_REQUIRED")
        meta = app.Metadata.Catalogs.Номенклатура
        fields = {str(meta.Attributes.Get(i).Name): str(app.ValueToStringInternal(getattr(obj, str(meta.Attributes.Get(i).Name)))) for i in range(meta.Attributes.Count())}
        return {"nativeId": adapter.native_id(ref), "dataVersion": str(app.ValueToStringInternal(obj.DataVersion)), "code": str(obj.Code), "description": str(obj.Description), "values": fields}
    query = app.NewObject("Query"); query.Text = "SELECT Ref AS ObjectRef FROM Catalog.Организации WHERE NOT DeletionMark"
    rows = query.Execute().Select(); organizations = []
    while rows.Next(): organizations.append(adapter.native_id(rows.ObjectRef))
    owned = {entry["nativeId"] for entry in parent.get("entries", {}).values() if entry.get("metadata") == "Catalog.Организации" and entry.get("status") in {"created", "preserved"}}
    if not owned or not organizations or not set(organizations).issubset(owned): raise base.SeedError("ALL_ORGANIZATIONS_MUST_BE_MANIFEST_OWNED")
    query.Text = "SELECT COUNT(*) AS Quantity FROM Document.АР_СчетНаАренду WHERE Posted AND NOT DeletionMark AND ВидОперации = &Operation"
    query.SetParameter("Operation", app.Enums.АР_ВидыОперацийСчетНаАренду.ОплатаДепозита)
    rows = query.Execute().Select(); rows.Next()
    if int(rows.Quantity): raise base.SeedError("POSTED_DEPOSIT_INVOICE_PREVENTS_DEFAULT_CHANGE")
    return {"constant": finance.DEPOSIT_CONSTANT, "value": str(app.ValueToStringInternal(current)), "actual": service(current), "expected": service(expected), "organizations": sorted(organizations), "postedDepositInvoices": 0}


def probe(app, command):
    adapter, row, expected, checkpoint, bindings = context(app, command)
    before = snapshot(adapter, expected, load(command["parentCheckpointPath"]))
    if before["actual"]["nativeId"] == before["expected"]["nativeId"]: raise base.SeedError("DEPOSIT_CONSTANT_ALREADY_CONFIGURED")
    obj = getattr(app.Constants, finance.DEPOSIT_CONSTANT).Get().GetObject()
    if str(obj.Description) != "Депозит (обеспечительный платеж)" or not obj.ЕдиницаИзмерения.IsEmpty() or not obj.ВидСтавкиНДС.IsEmpty() or obj.АР_УслугаАренды or obj.АР_ПостояннаяЧастьОплаты:
        raise base.SeedError("EXACT_UNCONFIGURED_VENDOR_DEPOSIT_DEFAULT_REQUIRED")
    approved = {"schemaVersion": 1, **bindings, "before": before, "beforeHash": base.digest(before), "sourceProofHash": checkpoint["entries"]["deposit/service"]["snapshotHash"], "nativeBusinessWrites": 0, "nativeConfigurationWrites": 0, "originalUntouched": True}
    output = path(command["configurationPlanPath"], exists=False)
    if output.exists() and load(output) != approved: raise base.SeedError("IMMUTABLE_CONFIGURATION_PLAN_DIFFERS")
    base.save_json(output, approved)
    return {key: value for key, value in approved.items() if key != "before"}


def execute(app, command):
    adapter, row, expected, checkpoint, bindings = context(app, command)
    approved = load(command["configurationPlanPath"])
    if any(approved.get(key) != value for key, value in bindings.items()) or approved.get("beforeHash") != base.digest(approved.get("before")):
        raise base.SeedError("CONFIGURATION_APPROVAL_BINDING_MISMATCH")
    journal_path = path(command["configurationCheckpointPath"], exists=False)
    journal = load(journal_path) if journal_path.exists() else {"configurationPlanHash": base.digest(approved), "status": "prepared"}
    if journal.get("configurationPlanHash") != base.digest(approved): raise base.SeedError("IMMUTABLE_CONFIGURATION_JOURNAL_DIFFERS")
    parent = load(command["parentCheckpointPath"])
    actual = snapshot(adapter, expected, parent)
    expected_after = {**approved["before"], "actual": approved["before"]["expected"], "value": str(app.ValueToStringInternal(expected))}
    if journal["status"] != "prepared":
        if actual != expected_after: raise base.SeedError("CONFIGURATION_OUTCOME_UNRESOLVED_NO_RETRY")
        journal.update(status="confirmed", afterHash=base.digest(actual), recoveredReadOnly=True); base.save_json(journal_path, journal)
        return {"complete": True, "nativeConfigurationWrites": 0, "recoveredReadOnly": True, "receiptHash": base.digest(journal)}
    if base.digest(actual) != approved["beforeHash"]: raise base.SeedError("NATIVE_CONFIGURATION_BEFORE_CHANGED")
    journal.update(status="configuration_write_intent", beforeHash=approved["beforeHash"]); base.save_json(journal_path, journal)
    app.BeginTransaction()
    try:
        if base.digest(snapshot(adapter, expected, parent)) != approved["beforeHash"]: raise base.SeedError("NATIVE_CONFIGURATION_BEFORE_CHANGED")
        getattr(app.Constants, finance.DEPOSIT_CONSTANT).Set(expected)
        after = snapshot(adapter, expected, parent)
        if after != expected_after: raise base.SeedError("NATIVE_CONFIGURATION_READBACK_MISMATCH")
        app.CommitTransaction()
    except Exception:
        # Commit may have succeeded while its COM response was lost. Persist
        # uncertainty before rollback, which itself can then be unavailable.
        journal.update(status="configuration_outcome_unknown"); base.save_json(journal_path, journal)
        try: app.RollbackTransaction()
        except Exception: pass
        raise
    journal.update(status="confirmed", afterHash=base.digest(after), sourceProofHash=approved["sourceProofHash"], nativeConfigurationWrites=1, nativeBusinessWrites=0, originalUntouched=True)
    base.save_json(journal_path, journal)
    return {"complete": True, "nativeConfigurationWrites": 1, "nativeBusinessWrites": 0, "beforeHash": approved["beforeHash"], "afterHash": journal["afterHash"], "receiptHash": base.digest(journal)}


def adopt(app, command):
    adapter, row, expected, checkpoint, bindings = context(app, command)
    approved, receipt = load(command["configurationPlanPath"]), load(command["configurationCheckpointPath"])
    if receipt.get("status") != "confirmed" or receipt.get("configurationPlanHash") != base.digest(approved) or any(approved.get(key) != value for key, value in bindings.items()):
        raise base.SeedError("CONFIRMED_CONFIGURATION_RECEIPT_REQUIRED")
    after = snapshot(adapter, expected, load(command["parentCheckpointPath"]))
    if receipt.get("afterHash") != base.digest(after): raise base.SeedError("CONFIRMED_CONFIGURATION_CONTENT_CHANGED")
    prior = checkpoint["entries"].get(row["key"])
    proof = adapter.readback(adapter.find(row), row)
    entry = {"definitionHash": base.digest(row), "status": "preserved", "nativeId": proof["nativeId"], "snapshot": proof, "snapshotHash": base.digest(proof), "configurationReceiptHash": base.digest(receipt), "configurationPlanHash": base.digest(approved)}
    if prior == entry: return {"adopted": False, "nativeBusinessWrites": 0, "nativeConfigurationWrites": 0}
    if prior is not None: raise base.SeedError("EXISTING_FINANCE_CONSTANT_ENTRY_MUST_NOT_BE_REPLACED")
    archive = path(command["adoptionBeforeCheckpointPath"], exists=False)
    if archive.exists() and load(archive) != checkpoint: raise base.SeedError("IMMUTABLE_ADOPTION_BEFORE_DIFFERS")
    base.save_json(archive, checkpoint)
    checkpoint["entries"][row["key"]] = entry
    base.save_json(path(command["checkpointPath"]), checkpoint)
    return {"adopted": True, "nativeBusinessWrites": 0, "nativeConfigurationWrites": 0, "beforeCheckpointHash": base.digest(load(archive)), "afterCheckpointHash": base.digest(checkpoint), "receiptHash": base.digest(receipt)}
