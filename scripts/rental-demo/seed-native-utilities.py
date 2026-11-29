"""Append ordinary utility agreements and posted observations to the copied base.

The existing rental documents and confirmed seed receipts are never rewritten.
Only the native owner may run --apply. No HTTP, bridge queue or register edits.
"""
import argparse
import copy
import datetime as dt
from decimal import Decimal, ROUND_HALF_UP
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import sys
import uuid

SPEC = importlib.util.spec_from_file_location("rental_utility_base", Path(__file__).with_name("seed-native.py"))
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
SeedError = base.SeedError
UNITS = {"electricity": ("245", "кВт·ч", "Электроснабжение"), "heating": ("233", "Гкал", "Теплоснабжение")}
UNIT_SOURCE = "https://59.rosstat.gov.ru/storage/mediabank/22-GKH%28resl%29.pdf"


def utility_prerequisites(parent):
    values = copy.deepcopy(parent["prerequisiteRefs"])
    values.setdefault("contractKind/customer", base.enumeration("ВидыДоговоровКонтрагентов", "СПокупателем"))
    return values


def build_plan(dataset, parent, receipt, *, individual_heating=False):
    if dataset["namespace"] != parent["namespace"] or receipt["namespace"] != dataset["namespace"] or not receipt.get("baseIdentityHash"):
        raise SeedError("UTILITY_PARENT_SCOPE_MISMATCH")
    r, namespace = dataset["records"], uuid.UUID(dataset["namespace"])
    identity = lambda key: str(uuid.uuid5(namespace, "native/utility/" + key))
    parent_rows = {row["key"]: row for row in parent["rows"]}
    aliases = {}
    for key, row in parent_rows.items():
        item = receipt["entries"].get(key)
        if not item or item["status"] not in {"created", "preserved"} or item["definitionHash"] != base.digest(row):
            raise SeedError("VERIFIED_COMPLETE_NATIVE_PARENT_REQUIRED:" + key)
        if not row.get("configurationRecord"): aliases[row["logicalId"]] = item["nativeId"]
    rows, mappings, extra_meters = [], [], []
    def ref(key):
        if key not in parent_rows: raise SeedError("UTILITY_PARENT_REFERENCE_REQUIRED:" + key)
        row = parent_rows[key]
        return base.reference(row["metadata"], row["logicalId"])
    def add(metadata, key, description, fields, **options):
        row = {"metadata": metadata, "key": "utility/" + key, "logicalId": identity(key), "description": description, "fields": fields, "method": "CreateItem", "initializeWithFill": True, **options}
        rows.append(row)
        return base.reference(metadata, row["logicalId"])
    units, methods, services = {}, {}, {}
    resources = ["electricity"] + (["heating"] if individual_heating else [])
    for resource in resources:
        code, symbol, title = UNITS[resource]
        units[resource] = add("Catalog.КлассификаторЕдиницИзмерения", "unit/" + code, symbol, {"Код": code}, reuseByCode=code)
        methods[resource] = add("Catalog.АР_СпособыНачисленияАренднойПлаты", "method/" + resource, "По показаниям: " + title.lower(), {"Валюта": {"kind": "resolved_prerequisite", "key": "currency/RUB"}, "ПериодНачисления": base.enumeration("Периодичность", "Месяц"), "ВариантРасчета": base.enumeration("АР_ВариантыРасчета", "РасчетПоПроизвольнойФормуле"), "Формула": "[Ставка] * [Показатель]", "ЕдиницаИзмерения": units[resource]})
        services[resource] = add("Catalog.Номенклатура", "service/" + resource, title, {"ВидНоменклатуры": ref("nomenclature-kind/service"), "ЕдиницаИзмерения": units[resource], "Услуга": True, "АР_ПостояннаяЧастьОплаты": False, "АР_УслугаАренды": False})
    meters = [copy.deepcopy(meter) for meter in r["meters"] if meter["resource"] == "electricity" and meter["scope"] == "individual" and meter["accountId"] and meter["active"]]
    if individual_heating:
        lease = r["leases"][0]
        account = next(account for account in r["accounts"] if account["leaseId"] == lease["id"])
        meter = {"id": str(uuid.uuid5(namespace, "meters/direct-heating-1")), "key": "direct-heating-1", "name": "Теплосчётчик Т-101", "serialNumber": "ТУ-2026-2001", "resource": "heating", "scope": "individual", "propertyId": lease["propertyId"], "unitId": lease["unitId"], "accountId": account["id"], "active": True, "tariffMinor": 280000, "initialValueMilli": 50000}
        extra_meters.append(meter); meters.append(meter)
    for meter in meters:
        account = next(account for account in r["accounts"] if account["id"] == meter["accountId"])
        lease = next(lease for lease in r["leases"] if lease["id"] == account["leaseId"])
        if lease["accountingMaster"] != "one_c" or meter["scope"] != "individual" or meter["unitId"] != lease["unitId"] or meter["propertyId"] != lease["propertyId"]:
            raise SeedError("DIRECT_NATIVE_UTILITY_CONTEXT_REQUIRED")
        primary = parent_rows["rental-document/" + lease["key"]]
        if meter["resource"] == "heating":
            meter_ref = add("Catalog.АР_Счетчики", "meter/" + meter["key"], meter["name"], {"НомерСчетчика": meter["serialNumber"], "МаркаСчетчика": "Вычислитель тепловой энергии"})
            accepted = [{"key": "2026-09", "startsOn": "2026-09-01", "endsOn": "2026-09-30", "previousMilli": 50000, "valueMilli": 51000}, {"key": "2026-10", "startsOn": "2026-10-01", "endsOn": "2026-10-31", "previousMilli": 51000, "valueMilli": 52000}]
        else:
            meter_ref = ref("meter/" + meter["key"])
            accepted = []
            for observation in r["readings"]:
                if observation["meterId"] != meter["id"] or observation["status"] != "accepted": continue
                period = next(period for period in r["readingPeriods"] if period["id"] == observation["periodId"])
                accepted.append({**observation, "startsOn": period["startsOn"], "endsOn": period["endsOn"]})
            accepted.sort(key=lambda item: item["startsOn"])
        if not accepted: raise SeedError("DIRECT_UTILITY_HISTORY_REQUIRED")
        end = dt.date.fromisoformat(accepted[0]["startsOn"]) - dt.timedelta(days=1)
        effective = end.replace(day=1).isoformat()
        if effective < lease["startDate"] or effective > dataset["asOf"]: raise SeedError("UTILITY_EFFECTIVE_DATE_OUTSIDE_LEASE")
        for observation in accepted:
            if observation["startsOn"] > dataset["asOf"] or observation["endsOn"] > lease["endDate"]: raise SeedError("UTILITY_HISTORY_OUTSIDE_LEASE_OR_FUTURE")
        fields = {"ОбъектАренды": primary["tabularSections"]["ПостояннаяЧастьАренднойПлаты"][0]["ОбъектАренды"], "Услуга": services[meter["resource"]], "Количество": base.decimal(1), "СпособНачисления": methods[meter["resource"]], "Ставка": base.decimal(meter["tariffMinor"], 2), "ДатаНачалаСрокаАренды": {"kind": "date", "iso": effective}, "ДатаОкончанияСрокаАренды": {"kind": "date", "iso": lease["endDate"]}, "СтавкаНДС": {"kind": "resolved_prerequisite", "key": "taxRate/" + lease["organizationId"]}, "ЕдиницаИзмерения": units[meter["resource"]], "Счетчик": meter_ref, "КоэффициентОтнесенияСчетчика": base.decimal(1)}
        add("Document.АР_ДополнительноеСоглашение", "agreement/" + lease["key"] + "/" + meter["resource"], "Коммунальные услуги: " + lease["contractNumber"], {}, method="CreateDocument", initializeWithFill=False, writeMode="Posting", nativeUtilityAgreement={"basis": base.reference(primary["metadata"], primary["logicalId"]), "date": effective, "variableRow": fields})
        observations = [{"key": "opening", "startsOn": effective, "endsOn": end.isoformat(), "previousMilli": 0, "valueMilli": meter["initialValueMilli"]}] + accepted
        previous = 0
        for observation in observations:
            if observation["previousMilli"] != previous or observation["valueMilli"] < previous: raise SeedError("UTILITY_HISTORY_NOT_CONTIGUOUS")
            previous = observation["valueMilli"]
            data = {"rentalDocument": base.reference(primary["metadata"], primary["logicalId"]), "meter": meter_ref, "service": services[meter["resource"]], "contract": primary["fields"]["ДоговорКонтрагента"], "unit": fields["ОбъектАренды"], "organization": primary["fields"]["Организация"], "counterparty": primary["fields"]["Контрагент"], "previous": base.decimal(observation["previousMilli"], 3), "value": base.decimal(observation["valueMilli"], 3), "startsOn": observation["startsOn"], "endsOn": observation["endsOn"]}
            if observation["endsOn"] > dataset["asOf"]: data["postedOn"] = dataset["asOf"]
            add("Document.АР_АктСнятияПоказанийСчетчика", "reading/" + meter["key"] + "/" + observation["key"], "Показания " + meter["name"], {}, method="CreateDocument", writeMode="Posting", nativeReading=data, expectedTariffMinor=meter["tariffMinor"])
        source = next(source for source in r["accountingSources"] if source["organizationId"] == lease["organizationId"])
        mappings.append({"sourceLogicalId": source["id"], "meter": meter, "nativeReference": meter_ref, "serviceReference": services[meter["resource"]], "propertyReference": ref("property/" + next(property["key"] for property in r["properties"] if property["id"] == meter["propertyId"])), "unitReference": fields["ОбъектАренды"], "accountExternalId": account["externalId"], "lastAcceptedMilli": previous})
    return {"schemaVersion": 1, "namespace": dataset["namespace"], "baseIdentityHash": receipt["baseIdentityHash"], "parentPlanHash": base.digest(parent), "parentReceiptHash": base.digest(receipt), "rows": rows, "parentAliases": aliases, "meterMappings": mappings, "additionalFictionalMeters": extra_meters, "unitEvidence": {"codes": {key: UNITS[key][0] for key in resources}, "source": UNIT_SOURCE}, "sharedAllocationProven": False, "productionWrites": False, "externalDelivery": False}


class UtilityAdapter(base.NativeAdapter):
    def create(self, row):
        data = row.get("nativeUtilityAgreement")
        if not data: return super().create(row)
        base.FAILURE_CONTEXT.clear()
        base.FAILURE_CONTEXT.update({"key": row["key"], "metadata": row["metadata"], "phase": "fill_utility_agreement_preserving_native_terms"})
        basis = self.resolve(data["basis"]).GetObject()
        if not basis.Posted or basis.DeletionMark: raise SeedError("POSTED_NATIVE_LEASE_BASIS_REQUIRED")
        obj = self.manager(row["metadata"]).CreateDocument()
        obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
        context = self.app.NewObject("Structure")
        context.Insert("ДоговорКонтрагента", basis.ДоговорКонтрагента)
        context.Insert("Период", base.com_date(data["date"]))
        obj.Fill(context)
        obj.Date = base.com_date(data["date"])
        obj.ДокументОснование = basis.Ref
        obj.Организация, obj.Контрагент, obj.ДоговорКонтрагента = basis.Организация, basis.Контрагент, basis.ДоговорКонтрагента
        obj.ЗаполнитьТекущимиДанными(False)
        if obj.ПостояннаяЧастьАренднойПлаты.Count() < 1: raise SeedError("NATIVE_EXISTING_RENT_TERMS_REQUIRED")
        table = obj.ПеременнаяЧастьАренднойПлаты
        for index in range(table.Count()):
            if self.native_id(table.Get(index).Счетчик) == self.native_id(self.resolve(data["variableRow"]["Счетчик"])):
                raise SeedError("UTILITY_ALREADY_PRESENT_IN_NATIVE_TERMS")
        line = table.Add()
        for name, value in data["variableRow"].items(): setattr(line, name, self.resolve(value))
        if not obj.CheckFilling(): raise SeedError("NATIVE_UTILITY_AGREEMENT_FILLING_REJECTED")
        return obj

    def verify(self, obj, row):
        data = row.get("nativeUtilityAgreement")
        if data:
            if obj.DeletionMark or not obj.Posted or (obj.Date.year, obj.Date.month, obj.Date.day) != tuple(map(int, data["date"].split("-"))): return False
            basis = self.resolve(data["basis"])
            if self.native_id(obj.ДокументОснование) != self.native_id(basis) or self.native_id(obj.ДоговорКонтрагента) != self.native_id(basis.ДоговорКонтрагента): return False
            matches = [obj.ПеременнаяЧастьАренднойПлаты.Get(index) for index in range(obj.ПеременнаяЧастьАренднойПлаты.Count()) if self.native_id(obj.ПеременнаяЧастьАренднойПлаты.Get(index).Счетчик) == self.native_id(self.resolve(data["variableRow"]["Счетчик"]))]
            if len(matches) != 1: return False
            for name, value in data["variableRow"].items():
                actual, expected = getattr(matches[0], name), self.resolve(value)
                if value["kind"] == "reference" and self.native_id(actual) != self.native_id(expected): return False
                if value["kind"] == "decimal" and not base.decimal_matches(actual, value): return False
                if value["kind"] == "date" and (actual.year, actual.month, actual.day) != (expected.year, expected.month, expected.day): return False
                if value["kind"] == "resolved_prerequisite" and self.app.XMLString(actual) != self.app.XMLString(expected): return False
            return obj.ПостояннаяЧастьАренднойПлаты.Count() >= 1
        if not super().verify(obj, row): return False
        if row.get("reuseByCode") and str(obj.Code).strip() != row["reuseByCode"]: return False
        if row.get("nativeReading"):
            value = row["nativeReading"]
            delta = Decimal(value["value"]["integer"] - value["previous"]["integer"]).scaleb(-3)
            expected = (delta * Decimal(row["expectedTariffMinor"]).scaleb(-2)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if Decimal(str(obj.Показания.Get(0).Сумма)) != expected: return False
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["package", "master-plan", "master-checkpoint", "output"]: parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--individual-heating", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--connection", default=os.environ.get("ONE_C_CONNECTION_STRING", ""))
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach")
    parser.add_argument("--max-new", type=int)
    parser.add_argument("--retry-absent-unknown", action="append", default=[])
    args = parser.parse_args()
    dataset = json.loads((args.package / "dataset.json").read_text(encoding="utf-8"))
    manifest = json.loads((args.package / "manifest.json").read_text(encoding="utf-8"))
    if base.digest(dataset) != manifest["datasetSha256"]: raise SeedError("UTILITY_DATASET_HASH_MISMATCH")
    parent = json.loads(args.master_plan.read_text(encoding="utf-8"))
    receipt = json.loads(args.master_checkpoint.read_text(encoding="utf-8"))
    plan = build_plan(dataset, parent, receipt, individual_heating=args.individual_heating)
    target = args.output / "execution-plan.json"
    if target.exists() and base.digest(json.loads(target.read_text(encoding="utf-8"))) != base.digest(plan): raise SeedError("IMMUTABLE_UTILITY_PLAN_DIFFERS")
    base.save_json(target, plan)
    if not args.apply:
        print(json.dumps({"status": "dry_run", "rows": len(plan["rows"]), "planHash": base.digest(plan), "nativeCalls": 0})); return
    spec = importlib.util.spec_from_file_location("native_utility_connection", base.ROOT / "integrations/one-c/native_connection.py")
    connection = importlib.util.module_from_spec(spec); sys.modules[spec.name] = connection; spec.loader.exec_module(connection)
    identity = connection.normalize_infobase_identity(args.connection)
    if not args.copy_root or identity != ("file", ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve())))) or ntpath.basename(identity[1]).casefold() != "rental-copy" or base.digest(identity) != receipt["baseIdentityHash"]: raise SeedError("UTILITY_ONLY_EXPLICIT_PARENT_COPY_ALLOWED")
    journal = base.Journal(args.output / "checkpoint.json", dataset["namespace"], identity)
    aliases = {**plan["parentAliases"], **{item["logicalId"]: journal.data["entries"][item["key"]]["nativeId"] for item in plan["rows"] if item["key"] in journal.data["entries"]}}
    handle = connection.connect_native(args.connection, args.mode)
    try:
        rub = handle.application.Catalogs.Валюты.FindByCode("643")
        if rub.IsEmpty(): raise SeedError("EXISTING_NATIVE_RUB_REQUIRED")
        adapter = UtilityAdapter(handle.application, utility_prerequisites(parent), aliases)
        adapter.prerequisites["currency/RUB"] = base.reference("Catalog.Валюты", adapter.native_id(rub))
        for organization in dataset["records"]["organizations"]: adapter.prerequisites["taxRate/" + organization["id"]] = base.enumeration("СтавкиНДС", "БезНДС")
        result = base.execute(plan, adapter, journal, max_new=args.max_new, retry_absent_unknown=args.retry_absent_unknown)
        result["sharedAllocationProven"] = False
        base.save_json(args.output / "result.json", result)
        if result["completedSelectedRows"]:
            mappings = [{"sourceLogicalId": item["sourceLogicalId"], "logicalId": item["meter"]["id"], "externalId": adapter.native_id(adapter.resolve(item["nativeReference"])), "propertyExternalId": adapter.native_id(adapter.resolve(item["propertyReference"])), "unitExternalId": adapter.native_id(adapter.resolve(item["unitReference"])), "accountExternalId": item["accountExternalId"], "serviceId": adapter.native_id(adapter.resolve(item["serviceReference"])), "resource": item["meter"]["resource"], "scope": "individual", "initialValue": float(Decimal(item["lastAcceptedMilli"]).scaleb(-3)), "active": True} for item in plan["meterMappings"]]
            base.save_json(args.output / "verified-profile-additions.json", {"meters": mappings, "configured": False, "queueStarted": False, "additionalFictionalMeters": plan["additionalFictionalMeters"], "sharedAllocationProven": False})
        print(json.dumps(result))
    finally: handle.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        target = next((sys.argv[index + 1] for index, name in enumerate(sys.argv[:-1]) if name == "--output"), None)
        if target: base.save_json(Path(target) / "failure.private.json", {"code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativeDiagnostic": base.native_diagnostic(error), "phase": dict(base.FAILURE_CONTEXT), "nativePassClaimed": False})
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
