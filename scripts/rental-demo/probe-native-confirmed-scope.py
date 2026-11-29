"""Read-only actual posted-document header/line scope, on a root-owned handle."""
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location("confirmed_scope_seed", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(spec); sys.modules[spec.name] = base; spec.loader.exec_module(base)


def probe(app, command):
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
        raise base.SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")
    sources = command["sourceIds"]
    if not isinstance(sources, list) or not 1 <= len(sources) <= 10:
        raise base.SeedError("BOUNDED_EXPLICIT_SOURCE_IDS_REQUIRED")
    ids = base.NativeAdapter(app, {}, {})
    def reference(value):
        return None if value is None or value.IsEmpty() else ids.native_id(value)
    def query(text, **parameters):
        q = app.NewObject("Query"); q.Text = text
        for key, value in parameters.items(): q.SetParameter(key, value)
        return q.Execute().Select()
    def contract(value):
        identifier = reference(value)
        return {"id": identifier, "owner": reference(value.Owner), "organization": reference(value.Организация)} if identifier else {"id": None, "owner": None, "organization": None}
    result = {"nativeBusinessWrites": 0, "httpCalls": 0, "sources": []}
    for source in sources:
        rows = query("SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source", Source=source)
        if not rows.Next(): raise base.SeedError("EXACT_NATIVE_PROFILE_REQUIRED")
        profile = json.loads(str(rows.Payload)); output = {"sourceId": source, "organizationId": profile["organizationId"], "meters": []}
        if len(profile["meters"]) > 100: raise base.SeedError("BOUNDED_NATIVE_METER_SCOPE_REQUIRED")
        for meter in profile["meters"]:
            item = {"meterId": meter["externalId"], "scope": meter["scope"], "unitId": meter["unitExternalId"], "serviceId": meter["serviceId"]}
            native_meter = ids.ref("Catalog.АР_Счетчики", meter["externalId"])
            parameters = {"Meter": native_meter}
            predicate = ""
            if meter["scope"] == "individual":
                account = query("SELECT LeaseExternalId FROM InformationRegister.WH_Accounts WHERE SourceId = &Source AND ExternalId = &Account", Source=source, Account=meter["accountExternalId"])
                if not account.Next(): raise base.SeedError("EXACT_NATIVE_ACCOUNT_REQUIRED")
                item["expectedContractId"] = str(account.LeaseExternalId)
                parameters["Contract"] = ids.ref("Catalog.ДоговорыКонтрагентов", item["expectedContractId"])
                predicate = " AND (D.ДоговорКонтрагента = &Contract OR T.ДоговорКонтрагента = &Contract)"
            latest = query("SELECT TOP 1 D.Ref AS Document FROM Document.АР_АктСнятияПоказанийСчетчика.Показания AS T INNER JOIN Document.АР_АктСнятияПоказанийСчетчика AS D ON T.Ref = D.Ref WHERE D.Posted AND NOT D.DeletionMark AND T.Счетчик = &Meter" + predicate + " ORDER BY D.ОкончаниеПериода DESC,D.Date DESC,D.Ref DESC", **parameters)
            if not latest.Next(): item["latest"] = None; output["meters"].append(item); continue
            doc = latest.Document.GetObject()
            item["latest"] = {"documentId": reference(doc.Ref), "posted": bool(doc.Posted), "deleted": bool(doc.DeletionMark), "mode": int(doc.СпособЗаполнения),
                              "organizationId": reference(doc.Организация), "counterpartyId": reference(doc.Контрагент), "contract": contract(doc.ДоговорКонтрагента), "periodEnd": str(doc.ОкончаниеПериода), "lines": []}
            if doc.Показания.Count() > 250: raise base.SeedError("BOUNDED_NATIVE_READING_LINES_REQUIRED")
            for index in range(doc.Показания.Count()):
                line = doc.Показания.Get(index)
                item["latest"]["lines"].append({"meterId": reference(line.Счетчик), "unitId": reference(line.ОбъектАренды), "serviceId": reference(line.Услуга),
                                               "counterpartyId": reference(line.Контрагент), "contract": contract(line.ДоговорКонтрагента), "previous": str(line.ПоказаниеНаНачалоПериода), "value": str(line.ПоказаниеНаКонецПериода)})
            output["meters"].append(item)
        result["sources"].append(output)
    return result
