"""Create a one-day legal term for separately approved repair work in the COPY.

Default dry-run makes no native calls. The sole native owner may --apply.
No original lease is edited, no monthly accrual/payment is saved, and no
accounting movements, validation bypasses or HTTP requests are manufactured.
"""
import argparse
import calendar
import copy
import datetime as dt
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import sys
import uuid

SPEC = importlib.util.spec_from_file_location("service_work_finance", Path(__file__).with_name("seed-native-finance.py"))
finance = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(finance)
base, SeedError = finance.base, finance.base.SeedError
VARIABLE = "ПеременнаяЧастьАренднойПлаты"


def require_rental_configuration(app):
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Vendor) != 'Фирма "ЭЛИАС"' or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
        raise SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")


def build_plan(dataset, parent, receipt, *, lease_key="lease-1", work_day=None):
    if dataset["namespace"] != parent["namespace"] or receipt["namespace"] != dataset["namespace"] or not receipt.get("baseIdentityHash"):
        raise SeedError("SERVICE_WORK_PARENT_SCOPE_MISMATCH")
    rows_by_key, aliases = {row["key"]: row for row in parent["rows"]}, {}
    for key, row in rows_by_key.items():
        saved = receipt["entries"].get(key)
        if not saved or saved["status"] not in {"created", "preserved"} or saved["definitionHash"] != base.digest(row):
            raise SeedError("VERIFIED_COMPLETE_NATIVE_PARENT_REQUIRED:" + key)
        if not row.get("configurationRecord"): aliases[row["logicalId"]] = saved["nativeId"]
    records = dataset["records"]
    selected = [item for item in records["leases"] if item["key"] == lease_key]
    if len(selected) != 1: raise SeedError("EXACT_NATIVE_WORK_LEASE_REQUIRED")
    lease = selected[0]
    work_day = work_day or dataset["asOf"]
    day = dt.date.fromisoformat(work_day)
    if day.isoformat() != work_day or not lease["startDate"] < work_day <= min(lease["endDate"], dataset["asOf"]) or lease["stage"] not in {"active", "signed", "prolongation"} or lease["accountingMaster"] != "one_c":
        raise SeedError("WORK_DAY_OUTSIDE_ACTIVE_NATIVE_LEASE")
    sources = [item for item in records["accountingSources"] if item["organizationId"] == lease["organizationId"]]
    accounts = [item for item in records["accounts"] if item["leaseId"] == lease["id"]]
    if len(sources) != 1 or len(accounts) != 1: raise SeedError("ONE_EXPLICIT_WORK_SOURCE_AND_ACCOUNT_REQUIRED")
    primary = rows_by_key.get("rental-document/" + lease_key)
    if primary is None: raise SeedError("POSTED_NATIVE_LEASE_PLAN_REQUIRED")
    unit_ref = primary["tabularSections"]["ПостояннаяЧастьАренднойПлаты"][0]["ОбъектАренды"]
    namespace, rows = uuid.UUID(dataset["namespace"]), []
    def add(metadata, key, description, fields, **options):
        row = {"metadata": metadata, "key": "service-work/" + lease_key + "/" + work_day + "/" + key, "logicalId": str(uuid.uuid5(namespace, "native/service-work/v1/" + lease_key + "/" + work_day + "/" + key)), "description": description, "fields": fields, "method": "CreateItem", "initializeWithFill": True, **options}
        rows.append(row)
        return base.reference(metadata, row["logicalId"])
    unit = add("Catalog.КлассификаторЕдиницИзмерения", "unit", "шт", {"Код": "796"}, reuseByCode="796")
    method = add("Catalog.АР_СпособыНачисленияАренднойПлаты", "method", "Разовые работы по согласованной стоимости", {"Валюта": {"kind": "resolved_prerequisite", "key": "currency/RUB"}, "ПериодНачисления": base.enumeration("Периодичность", "Месяц"), "ВариантРасчета": base.enumeration("АР_ВариантыРасчета", "РасчетПоПроизвольнойФормуле"), "Формула": "0", "ЕдиницаИзмерения": unit}, zeroFormula=True)
    kind = rows_by_key["nomenclature-kind/service"]
    service = add("Catalog.Номенклатура", "service", "Ремонт и обслуживание", {"ВидНоменклатуры": base.reference(kind["metadata"], kind["logicalId"]), "ЕдиницаИзмерения": unit, "Услуга": True, "АР_ПостояннаяЧастьОплаты": False, "АР_УслугаАренды": False, "АР_ОплачиваетсяАвансом": False}, currentNoVat=True)
    variable = {"ОбъектАренды": unit_ref, "Услуга": service, "Количество": base.decimal(1), "СпособНачисления": method, "Ставка": base.decimal(0), "ДатаНачалаСрокаАренды": {"kind": "date", "iso": work_day}, "ДатаОкончанияСрокаАренды": {"kind": "date", "iso": work_day}, "СтавкаНДС": base.enumeration("СтавкиНДС", "БезНДС"), "ЕдиницаИзмерения": unit}
    add("Document.АР_ДополнительноеСоглашение", "agreement", "Разовые ремонтные работы: " + lease["contractNumber"], {}, method="CreateDocument", initializeWithFill=False, writeMode="Posting", nativeServiceAgreement={"basis": base.reference(primary["metadata"], primary["logicalId"]), "date": work_day, "variableRow": variable})
    period = {"startsOn": day.replace(day=1).isoformat(), "endsOn": day.replace(day=calendar.monthrange(day.year, day.month)[1]).isoformat()}
    return {"schemaVersion": 1, "namespace": dataset["namespace"], "baseIdentityHash": receipt["baseIdentityHash"], "parentPlanHash": base.digest(parent), "parentReceiptHash": base.digest(receipt), "rows": rows, "parentAliases": aliases, "sourceLogicalId": sources[0]["id"], "leaseLogicalId": lease["id"], "accountExternalId": accounts[0]["externalId"], "organizationReference": primary["fields"]["Организация"], "contractReference": primary["fields"]["ДоговорКонтрагента"], "unitReference": unit_ref, "serviceReference": service, "workDay": work_day, "monthlyProbePeriod": period, "nativeServiceActCreated": False, "configured": False, "productionWrites": False, "externalDelivery": False}


class ServiceWorkAdapter(base.NativeAdapter):
    def __init__(self, app, prerequisites, aliases, plan, journal=None):
        super().__init__(app, prerequisites, aliases)
        self.plan, self.preserved, self.journal = plan, {}, journal

    def xml(self, value):
        # Vendor serialization preserves exact native references/decimals/dates.
        return str(self.app.ValueToStringInternal(value))

    def empty_counter(self, value):
        return value is None or bool(value.IsEmpty())

    def tables(self, obj, *, exclude_service=None):
        meta = self.app.Metadata.Documents.АР_ДополнительноеСоглашение
        result = {}
        for index in range(meta.TabularSections.Count()):
            section = meta.TabularSections.Get(index)
            name, table = str(section.Name), getattr(obj, str(section.Name))
            columns = [str(section.Attributes.Get(i).Name) for i in range(section.Attributes.Count())]
            result[name] = []
            for i in range(table.Count()):
                line = table.Get(i)
                if name == VARIABLE and exclude_service is not None and self.native_id(line.Услуга) == exclude_service: continue
                result[name].append({column: self.xml(getattr(line, column)) for column in columns})
        return result

    def zero_formula(self, method):
        manager = self.app.Catalogs.АР_СпособыНачисленияАренднойПлаты
        if not manager.ПроверитьФормулу("0", False, False): raise SeedError("VENDOR_ZERO_FORMULA_REJECTED")
        parameters = self.app.NewObject("Structure")
        for name in ["АренднаяПлата", "ПостояннаяЧасть", "Показатель", "Ставка", "Площадь", "КоличествоДней", "КоэффициентСчетчика"]:
            parameters.Insert(name, self.resolve(base.decimal(17)))
        if not base.decimal_matches(manager.ВычислитьФормулу(str(method.Формула), parameters, False), base.decimal(0)):
            raise SeedError("VENDOR_ZERO_FORMULA_NOT_ZERO")

    def require_basis_scope(self, basis):
        expected_contract = self.resolve(self.plan["contractReference"])
        expected_organization = self.resolve(self.plan["organizationReference"])
        if self.native_id(basis.ДоговорКонтрагента) != self.native_id(expected_contract) or self.native_id(basis.Организация) != self.native_id(expected_organization) or self.native_id(basis.Контрагент) != self.native_id(expected_contract.Owner) or self.native_id(expected_contract.Организация) != self.native_id(expected_organization):
            raise SeedError("NATIVE_WORK_SOURCE_OR_CONTRACT_SCOPE_MISMATCH")

    def create(self, row):
        data = row.get("nativeServiceAgreement")
        if not data:
            obj = super().create(row)
            if row.get("currentNoVat"):
                obj.ВидСтавкиНДС = self.app.Enums.ВидыСтавокНДС.ВидСтавкиДляНоменклатуры(self.app.Enums.СтавкиНДС.БезНДС)
                if not obj.CheckFilling(): raise SeedError("NATIVE_WORK_SERVICE_FILLING_REJECTED")
            if row.get("zeroFormula"): self.zero_formula(obj)
            return obj
        base.FAILURE_CONTEXT.update({"key": row["key"], "phase": "prepare_preserving_service_agreement"})
        basis = self.resolve(data["basis"]).GetObject()
        if not basis.Posted or basis.DeletionMark or not basis.ДоговорКонтрагента.ДоговорПодписан:
            raise SeedError("POSTED_SIGNED_NATIVE_LEASE_REQUIRED")
        self.require_basis_scope(basis)
        obj = self.manager(row["metadata"]).CreateDocument()
        obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
        context = self.app.NewObject("Structure")
        context.Insert("ДоговорКонтрагента", basis.ДоговорКонтрагента)
        context.Insert("Период", base.com_date(data["date"]))
        obj.Fill(context)
        obj.Date, obj.ДокументОснование = base.com_date(data["date"]), basis.Ref
        obj.Организация, obj.Контрагент, obj.ДоговорКонтрагента = basis.Организация, basis.Контрагент, basis.ДоговорКонтрагента
        obj.ЗаполнитьТекущимиДанными(False)
        if obj.РучнаяКорректировка: raise SeedError("NATIVE_WORK_MANUAL_CORRECTION_FORBIDDEN")
        if obj.ПостояннаяЧастьАренднойПлаты.Count() < 1: raise SeedError("EXISTING_NATIVE_RENT_TERMS_REQUIRED")
        expected_unit = self.native_id(self.resolve(self.plan["unitReference"]))
        if any(self.native_id(obj.ПостояннаяЧастьАренднойПлаты.Get(i).ОбъектАренды) != expected_unit for i in range(obj.ПостояннаяЧастьАренднойПлаты.Count())):
            raise SeedError("NATIVE_WORK_SINGLE_UNIT_CONTRACT_REQUIRED")
        service = self.native_id(self.resolve(self.plan["serviceReference"]))
        if any(self.native_id(getattr(obj, VARIABLE).Get(i).Услуга) == service for i in range(getattr(obj, VARIABLE).Count())):
            raise SeedError("WORK_SERVICE_ALREADY_PRESENT_IN_CURRENT_TERMS")
        self.preserved[row["key"]] = self.tables(obj)
        if self.journal is None: raise SeedError("DURABLE_PRESERVED_TERMS_JOURNAL_REQUIRED")
        self.journal.update(row["key"], preservedTables=self.preserved[row["key"]], preservedTablesHash=base.digest(self.preserved[row["key"]]), basisVersion=self.xml(basis.DataVersion))
        line = getattr(obj, VARIABLE).Add()
        for name, value in data["variableRow"].items(): setattr(line, name, self.resolve(value))
        if not self.empty_counter(line.Счетчик): raise SeedError("WORK_SERVICE_MUST_NOT_BIND_A_METER")
        if not obj.CheckFilling(): raise SeedError("NATIVE_WORK_AGREEMENT_FILLING_REJECTED")
        return obj

    def monthly_probe(self, agreement):
        period, app = self.plan["monthlyProbePeriod"], self.app
        obj = app.Documents.АР_НачислениеАренднойПлаты.CreateDocument()
        context = app.NewObject("Structure")
        for name, value in [("Организация", agreement.Организация), ("Контрагент", agreement.Контрагент), ("ДоговорКонтрагента", agreement.ДоговорКонтрагента), ("Дата", agreement.Date)]: context.Insert(name, value)
        obj.Fill(context)
        obj.Date, obj.ДатаКурса = agreement.Date, agreement.Date
        obj.Организация, obj.Контрагент, obj.ДоговорКонтрагента = agreement.Организация, agreement.Контрагент, agreement.ДоговорКонтрагента
        obj.ВалютаДокумента = agreement.ДоговорКонтрагента.ВалютаВзаиморасчетов
        obj.НачалоПериода, obj.ОкончаниеПериода = base.com_date(period["startsOn"]), base.com_date(period["endsOn"])
        obj.ВидПериода = app.Enums.ДоступныеПериодыОтчета.ПроизвольныйПериод
        obj.РассчитатьПеременнуюЧастьОплаты(False)
        service, count = self.native_id(self.resolve(self.plan["serviceReference"])), 0
        for i in range(obj.Состав.Count()):
            line = obj.Состав.Get(i)
            if self.native_id(line.Номенклатура) == service:
                count += 1
                if not base.decimal_matches(line.Сумма, base.decimal(0)) or not base.decimal_matches(line.СуммаНДС, base.decimal(0)):
                    raise SeedError("WORK_TERM_CAUSES_AUTOMATIC_MONTHLY_CHARGE")
        return {"period": period, "workRows": count, "workAmount": "0.00", "documentSaved": False}

    def readback(self, obj, row):
        if obj.DeletionMark: raise SeedError("NATIVE_WORK_OBJECT_DELETED")
        result = {"nativeId": self.native_id(obj.Ref), "metadata": row["metadata"]}
        data = row.get("nativeServiceAgreement")
        if not data:
            if not super().verify(obj, row): raise SeedError("NATIVE_WORK_CATALOG_CONTENT_CONFLICT")
            if row.get("reuseByCode") and str(obj.Code).strip() != "796": raise SeedError("WORK_UNIT_MUST_BE_PIECE_796")
            if row.get("currentNoVat"):
                expected = self.app.Enums.ВидыСтавокНДС.ВидСтавкиДляНоменклатуры(self.app.Enums.СтавкиНДС.БезНДС)
                if self.xml(obj.ВидСтавкиНДС) != self.xml(expected): raise SeedError("NATIVE_WORK_SERVICE_VAT_MISMATCH")
            if row.get("zeroFormula"): self.zero_formula(obj)
            result["values"] = {name: self.xml(getattr(obj, "Code" if name == "Код" else name)) for name in row["fields"]}
            return result
        basis = self.resolve(data["basis"])
        self.require_basis_scope(basis.GetObject())
        if not obj.Posted or self.native_id(obj.ДокументОснование) != self.native_id(basis) or self.native_id(obj.ДоговорКонтрагента) != self.native_id(basis.ДоговорКонтрагента) or self.native_id(obj.Контрагент) != self.native_id(basis.Контрагент) or self.native_id(obj.Организация) != self.native_id(basis.Организация):
            raise SeedError("NATIVE_WORK_AGREEMENT_CONTEXT_MISMATCH")
        if (obj.Date.year, obj.Date.month, obj.Date.day) != tuple(map(int, data["date"].split("-"))): raise SeedError("NATIVE_WORK_AGREEMENT_DATE_MISMATCH")
        service = self.native_id(self.resolve(self.plan["serviceReference"]))
        lines = [getattr(obj, VARIABLE).Get(i) for i in range(getattr(obj, VARIABLE).Count()) if self.native_id(getattr(obj, VARIABLE).Get(i).Услуга) == service]
        if len(lines) != 1 or not self.empty_counter(lines[0].Счетчик): raise SeedError("ONE_METER_FREE_NATIVE_WORK_TERM_REQUIRED")
        for name, value in data["variableRow"].items():
            actual = getattr(lines[0], name)
            if value.get("kind") == "decimal":
                if not base.decimal_matches(actual, value): raise SeedError("NATIVE_WORK_TERM_VALUE_MISMATCH:" + name)
            elif self.xml(actual) != self.xml(self.resolve(value)): raise SeedError("NATIVE_WORK_TERM_VALUE_MISMATCH:" + name)
        untouched = self.tables(obj, exclude_service=service)
        saved = self.journal.data["entries"].get(row["key"], {}) if self.journal else {}
        if not saved.get("basisVersion") or self.xml(basis.GetObject().DataVersion) != saved["basisVersion"]:
            raise SeedError("NATIVE_ORIGINAL_LEASE_CHANGED")
        before = saved.get("preservedTables")
        if before is None or base.digest(before) != saved.get("preservedTablesHash"): raise SeedError("NATIVE_WORK_PRESERVED_TERMS_RECEIPT_REQUIRED")
        if untouched != before: raise SeedError("NATIVE_EXISTING_TERMS_CHANGED")
        # The zero-charge probe is a setup proof, not a claim that a later real
        # paid act must disappear from native accounting. Preserve that original
        # acknowledged probe when re-reading an unchanged, confirmed addendum.
        snapshot = saved.get("snapshot")
        confirmed = saved.get("status") in {"created", "preserved"} and snapshot and saved.get("snapshotHash") == base.digest(snapshot)
        monthly = snapshot["monthlyProbe"] if confirmed else self.monthly_probe(obj)
        result.update({"posted": True, "date": data["date"], "serviceId": service, "preservedTablesHash": base.digest(untouched), "termHash": base.digest({name: self.xml(getattr(lines[0], name)) for name in data["variableRow"]}), "monthlyProbe": monthly})
        return result

    def write_verified(self, obj, row):
        self.app.BeginTransaction()
        try:
            self.write(obj, row)
            actual = self.find(row)
            if actual is None: raise SeedError("NATIVE_WORK_READBACK_MISSING")
            proof = self.readback(actual, row)
            self.app.CommitTransaction()
            return proof
        except Exception:
            try: self.app.RollbackTransaction()
            except Exception: pass
            raise


def resolved_fixture(plan, adapter):
    native_id = lambda ref: adapter.native_id(adapter.resolve(ref))
    return {"schemaVersion": 1, "sourceLogicalId": plan["sourceLogicalId"], "leaseLogicalId": plan["leaseLogicalId"], "accountExternalId": plan["accountExternalId"], "workDay": plan["workDay"], "contractId": native_id(plan["contractReference"]), "unitId": native_id(plan["unitReference"]), "financePatch": {"organizationId": native_id(plan["organizationReference"]), "nomenclatureId": native_id(plan["serviceReference"]), "createActs": True}, "siteWorkLine": {"kind": "service", "description": "Ремонт и обслуживание", "unit": "шт", "quantity": 1, "vatRate": "0"}, "mergeExistingFinanceRequired": True, "configured": False, "nativeServiceActCreated": False, "productionWrites": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["package", "master-plan", "master-checkpoint", "output"]: parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--lease-key", default="lease-1"); parser.add_argument("--work-day")
    parser.add_argument("--apply", action="store_true"); parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--connection", default=os.environ.get("ONE_C_CONNECTION_STRING", ""))
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach"); parser.add_argument("--max-new", type=int)
    args = parser.parse_args()
    dataset = json.loads((args.package / "dataset.json").read_text("utf-8-sig"))
    manifest = json.loads((args.package / "manifest.json").read_text("utf-8-sig"))
    if base.digest(dataset) != manifest["datasetSha256"]: raise SeedError("WORK_DATASET_HASH_MISMATCH")
    parent, receipt = json.loads(args.master_plan.read_text("utf-8-sig")), json.loads(args.master_checkpoint.read_text("utf-8-sig"))
    plan = build_plan(dataset, parent, receipt, lease_key=args.lease_key, work_day=args.work_day)
    target = args.output / "execution-plan.json"
    if target.exists() and base.digest(json.loads(target.read_text("utf-8-sig"))) != base.digest(plan): raise SeedError("IMMUTABLE_SERVICE_WORK_PLAN_DIFFERS")
    base.save_json(target, plan)
    if not args.apply:
        print(json.dumps({"status": "planned", "rows": len(plan["rows"]), "planHash": base.digest(plan), "nativeCalls": 0})); return
    sys.path.insert(0, str(base.ROOT / "integrations/one-c"))
    from native_connection import connect_native, normalize_infobase_identity
    identity = normalize_infobase_identity(args.connection)
    expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or base.digest(identity) != receipt["baseIdentityHash"]: raise SeedError("WORK_ONLY_EXPLICIT_PARENT_COPY_ALLOWED")
    journal = base.Journal(args.output / "checkpoint.json", dataset["namespace"], identity)
    aliases = {**plan["parentAliases"], **{row["logicalId"]: journal.data["entries"][row["key"]]["nativeId"] for row in plan["rows"] if row["key"] in journal.data["entries"]}}
    handle = connect_native(args.connection, args.mode)
    try:
        require_rental_configuration(handle.application)
        prerequisites = copy.deepcopy(parent["prerequisiteRefs"])
        adapter = ServiceWorkAdapter(handle.application, prerequisites, aliases, plan, journal)
        rub = handle.application.Catalogs.Валюты.FindByCode("643")
        if rub.IsEmpty(): raise SeedError("EXISTING_NATIVE_RUB_REQUIRED")
        adapter.prerequisites["currency/RUB"] = base.reference("Catalog.Валюты", adapter.native_id(rub))
        result = finance.execute(plan, adapter, journal, max_new=args.max_new)
        result.update({"nativeServiceActCreated": False, "configured": False})
        base.save_json(args.output / "result.json", result)
        if result["complete"]: base.save_json(args.output / "verified-service-work-fixture.json", resolved_fixture(plan, adapter))
        print(json.dumps(result))
    finally: handle.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        output = next((sys.argv[index + 1] for index, name in enumerate(sys.argv[:-1]) if name == "--output"), None)
        if output: base.save_json(Path(output) / ("failure-" + str(uuid.uuid4()) + ".private.json"), {"code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativeDiagnostic": base.native_diagnostic(error), "phase": dict(base.FAILURE_CONTEXT), "nativePassClaimed": False})
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
