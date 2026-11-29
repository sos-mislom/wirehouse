"""Read-only existing-handle diagnosis of a journal-owned payment intent."""
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location("finance_scope_probe", Path(__file__).with_name("seed-native-finance.py"))
finance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(finance)


def probe(app, plan, checkpoint=None, parent_checkpoint=None):
    operation = plan.get("operation") if isinstance(plan, dict) else None
    if checkpoint is None:
        command = plan
        if "planPath" in command:
            allowed = Path("D:/Users/User/Desktop/whirehouse/repo/.local/rental-exchange-20261129/one-c").resolve()
            def load(path):
                path = Path(path).resolve(strict=True)
                if not path.is_relative_to(allowed) or path.suffix.lower() != ".json" or not path.is_file():
                    raise finance.SeedError("EXACT_CANONICAL_NATIVE_PROOF_PATH_REQUIRED")
                return json.loads(path.read_text("utf-8-sig"))
            plan, checkpoint = load(command["planPath"]), load(command["checkpointPath"])
            parent_checkpoint = load(command["parentCheckpointPath"]) if command.get("parentCheckpointPath") else None
        else:
            plan, checkpoint = command["plan"], command["checkpoint"]
            parent_checkpoint = command.get("parentCheckpoint", command.get("parent"))
    aliases = {}
    for source in [parent_checkpoint or {}, checkpoint]:
        for entry in source.get("entries", {}).values():
            if entry.get("nativeId"):
                aliases[entry["nativeId"]] = entry["nativeId"]
    adapter = finance.FinanceAdapter(app, {}, aliases)
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
        raise finance.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    result = {"nativeBusinessWrites": 0, "httpCalls": 0, "payments": []}
    def reference(value):
        return None if value is None or value.IsEmpty() else adapter.native_id(value)
    if operation == "deposit_constant":
        selected = [row for row in plan["rows"] if row["operation"] == "deposit_constant"]
        if len(selected) != 1:
            raise finance.SeedError("EXACT_DEPOSIT_CONSTANT_PLAN_REQUIRED")
        row = selected[0]
        expected = adapter.ref("Catalog.Номенклатура", row["serviceId"])
        current = getattr(app.Constants, finance.DEPOSIT_CONSTANT).Get()
        def service(value):
            identifier = reference(value)
            if identifier is None: return {"empty": True, "nativeId": None}
            obj = value.GetObject()
            if obj is None: return {"empty": False, "nativeId": identifier, "missing": True}
            return {"empty": False, "nativeId": identifier, "deleted": bool(obj.DeletionMark), "description": str(obj.Description),
                    "service": bool(obj.Услуга), "unitId": reference(obj.ЕдиницаИзмерения), "unitCode": str(obj.ЕдиницаИзмерения.Code),
                    "vatKind": str(app.XMLString(obj.ВидСтавкиНДС)), "rentService": bool(obj.АР_УслугаАренды), "constantRent": bool(obj.АР_ПостояннаяЧастьОплаты)}
        result["depositConstant"] = {"definitionHash": finance.digest(row), "expected": service(expected), "actual": service(current), "sameReference": reference(expected) == reference(current)}
        query = app.NewObject("Query"); query.Text = "SELECT Ref AS ObjectRef FROM Catalog.Организации WHERE NOT DeletionMark"
        rows = query.Execute().Select(); organizations = []
        while rows.Next(): organizations.append(reference(rows.ObjectRef))
        owned = {entry["nativeId"] for entry in (parent_checkpoint or {}).get("entries", {}).values() if entry.get("metadata") == "Catalog.Организации" and entry.get("status") in {"created", "preserved"}}
        result["organizations"] = organizations; result["allOrganizationsManifestOwned"] = bool(owned) and set(organizations).issubset(owned)
        query.Text = "SELECT COUNT(*) AS Quantity FROM Document.АР_СчетНаАренду WHERE Posted AND NOT DeletionMark AND ВидОперации = &Operation"
        query.SetParameter("Operation", app.Enums.АР_ВидыОперацийСчетНаАренду.ОплатаДепозита)
        rows = query.Execute().Select(); rows.Next(); result["postedDepositInvoices"] = int(rows.Quantity)
        return result
    for row in plan["rows"]:
        entry = checkpoint.get("entries", {}).get(row["key"], {})
        if row["operation"] != "payment" or entry.get("status") not in {"write_intent", "write_outcome_unknown"}:
            continue
        if entry.get("definitionHash") != finance.digest(row) or entry.get("nativeId") != row["logicalId"]:
            raise finance.SeedError("EXACT_OWNED_PAYMENT_INTENT_REQUIRED")
        item = {"key": row["key"], "nativeId": row["logicalId"]}
        basis = adapter.scope(row)
        item["expected"] = {field: reference(getattr(basis, field)) for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]}
        obj = adapter.find(row)
        item["exists"] = obj is not None
        if obj is None:
            result["payments"].append(item)
            continue
        item.update(posted=bool(obj.Posted), deleted=bool(obj.DeletionMark), date=str(obj.Date), number=str(obj.Number), comment=str(obj.Комментарий))
        item["header"] = {field: reference(getattr(obj, field)) for field in ["Организация", "Контрагент", "ДоговорКонтрагента", "СчетОрганизации"]}
        item["lines"] = []
        for index in range(obj.РасшифровкаПлатежа.Count()):
            line = obj.РасшифровкаПлатежа.Get(index)
            values = {field: reference(getattr(line, field)) for field in ["ДоговорКонтрагента", "АР_ОбъектАренды", "АР_УслугаАренды"]}
            values.update(amount=finance.money(line.СуммаПлатежа), deposit=bool(line.АР_Депозит))
            item["lines"].append(values)
        query = app.NewObject("Query")
        query.Text = "SELECT Организация AS Organization, ДоговорКонтрагента AS Contract, Сумма AS Amount, Депозит AS Deposit FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Регистратор = &Recorder AND Активность"
        query.SetParameter("Recorder", obj.Ref)
        rows = query.Execute().Select(); item["nativeMovements"] = []
        while rows.Next():
            item["nativeMovements"].append({"organizationId": reference(rows.Organization), "contractId": reference(rows.Contract), "amount": finance.money(rows.Amount), "deposit": bool(rows.Deposit)})
        result["payments"].append(item)
    return result
