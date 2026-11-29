"""Native-owner-only, create-only seed of the copied ЭЛИАС rental infobase.

Dry-run is the default. No Eval, DataExchange.Load, accounting/accumulation
register writes, HTTP, notifications, shell invocation or connection fallback.
The sole independent configuration register is the normal rentable-object flag.
"""
import argparse
import copy
import datetime as dt
from decimal import Decimal
import hashlib
import importlib.util
import json
import ntpath
import os
from pathlib import Path
import re
import sys
import uuid

ROOT = Path(__file__).resolve().parents[2]
FAILURE_DIRECTORY = None
FAILURE_CONTEXT = {}
AVAILABILITY = "InformationRegister.АР_ОбъектыПодлежащиеСдачеВАренду"
ALLOWED = {"Catalog." + name for name in ["Организации", "Контрагенты", "СтраныМира", "КлассификаторЕдиницИзмерения", "ВидыНоменклатуры", "АР_ТипыОбъектовАренды", "АР_СпособыНачисленияАренднойПлаты", "АР_ЗданияИЭтажи", "АР_ОбъектыАренды", "ДоговорыКонтрагентов", "Номенклатура", "АР_Счетчики"]} | {"Document.АР_ЗаключениеДоговораАренды", "Document.АР_АктСнятияПоказанийСчетчика", AVAILABILITY}


class SeedError(RuntimeError):
    pass


def native_diagnostic(error):
    return re.sub(r'(?i)\b(Pwd|Password|Token|Secret|Usr)\s*=\s*("(?:[^"]|"")*"|[^;\s]+)', r'\1=<redacted>', str(error))[:5000]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def save_json(filename, value):
    target = Path(filename)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".pending")
    with temporary.open("w", encoding="utf-8") as output:
        json.dump(value, output, ensure_ascii=False, indent=2)
        output.write("\n")
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, target)


def reference(metadata, logical_id):
    return {"kind": "reference", "metadata": metadata, "logicalId": logical_id}


def enumeration(metadata, name):
    return {"kind": "enumeration", "metadata": "Enum." + metadata, "name": name}


def decimal(value, scale=0):
    return {"kind": "decimal", "integer": value, "scale": scale}


def com_date(iso, factory=None):
    date = dt.date.fromisoformat(iso[:10])
    if factory is None:
        from pywintypes import Time
        factory = Time
    # pywin32 converts naive values through the Windows timezone before VT_DATE.
    # Transport calendar dates as UTC midnight so the native day stays exact.
    return factory(dt.datetime(date.year, date.month, date.day, tzinfo=dt.timezone.utc))


def com_number(integer, scale, factory=None):
    value = Decimal(integer).scaleb(-scale)
    if factory is None:
        import pythoncom
        from win32com.client import VARIANT
        return VARIANT(pythoncom.VT_DECIMAL, value)
    return factory(value)


def decimal_matches(actual, typed_value):
    return Decimal(str(actual)) == Decimal(typed_value["integer"]).scaleb(-typed_value["scale"])


def com_undefined(factory=None):
    if factory is not None: return factory(None)
    import pythoncom
    from win32com.client import VARIANT
    return VARIANT(pythoncom.VT_EMPTY, None)


def fill_reading_rows(document, phase, undefined_factory=com_undefined):
    phase("fill_native_reading_rows")
    # Both optional arguments must be native Undefined over COM. The vendor's
    # row generator only supplies tariffs; its separate history method reloads
    # the whole table, so never retain a row reference before that call.
    document.ЗаполнитьСтрокиПоказания(undefined_factory(), undefined_factory())
    phase("fill_native_previous_readings")
    document.ЗаполнитьНачальныеПоказания()
    phase("verify_native_previous_reading")
    return document.Показания


def build_seed(dataset, native_plan, *, tranche="minimal", external_prerequisites=None):
    if dataset["namespace"] != native_plan["namespace"] or dataset["schemaVersion"] != 1:
        raise SeedError("DATASET_PLAN_NAMESPACE_MISMATCH")
    if tranche not in {"minimal", "medium"}:
        raise SeedError("UNKNOWN_TRANCHE")
    records = dataset["records"]
    namespace = uuid.UUID(dataset["namespace"])
    identity = lambda key: str(uuid.uuid5(namespace, "native/" + key))
    rows = copy.deepcopy(native_plan["rows"])
    # Vendor metadata marks these AR structure attributes ForItem. The actual
    # rental root remains an AR_ОбъектыАренды item, with its own real area.
    for item in rows:
        if item["metadata"] == "Catalog.АР_ЗданияИЭтажи" and item["method"] == "CreateFolder":
            for name in ["ПолноеНаименование", "ОбщаяПлощадь", "ПолезнаяПлощадь"]:
                item["fields"].pop(name, None)
    additions, prerequisite_refs = [], {}

    def add(metadata, key, description, fields, **options):
        item = {"metadata": metadata, "key": key, "logicalId": identity(key), "description": description, "fields": fields, "method": "CreateItem", "initializeWithFill": True, **options}
        additions.append(item)
        return reference(metadata, item["logicalId"])

    country = add("Catalog.СтраныМира", "country/643", "РОССИЯ", {"Код": "643"}, reuseByCode="643")
    area_unit = add("Catalog.КлассификаторЕдиницИзмерения", "unit/055", "м²", {"Код": "055"}, reuseByCode="055")
    volume_unit = add("Catalog.КлассификаторЕдиницИзмерения", "unit/113", "м³", {"Код": "113"}, reuseByCode="113")
    prerequisite_refs["unit/055"], prerequisite_refs["unit/113"] = area_unit, volume_unit
    explicit_kind = (external_prerequisites or {}).get("nomenclatureKind/service")
    if explicit_kind:
        if explicit_kind.get("kind") != "reference" or explicit_kind.get("metadata") != "Catalog.ВидыНоменклатуры":
            raise SeedError("INVALID_SERVICE_KIND_REFERENCE")
        uuid.UUID(explicit_kind["logicalId"])
        prerequisite_refs["nomenclatureKind/service"] = explicit_kind
    else:
        prerequisite_refs["nomenclatureKind/service"] = add("Catalog.ВидыНоменклатуры", "nomenclature-kind/service", "Услуги", {"Услуга": True, "НаПродажу": True})
    for organization in records["organizations"]:
        prerequisite_refs["organization/" + organization["id"]] = add("Catalog.Организации", "organization/" + organization["key"], organization["name"], {"ИНН": organization["inn"], "КПП": organization["inn"][:4] + "01001", "НаименованиеПолное": organization["name"], "НаименованиеСокращенное": organization["name"], "ЮридическоеФизическоеЛицо": enumeration("ЮридическоеФизическоеЛицо", "ЮридическоеЛицо")})
    for tenant in records["tenants"]:
        prerequisite_refs["counterparty/" + tenant["id"]] = add("Catalog.Контрагенты", "counterparty/" + tenant["key"], tenant["name"], {"ИНН": tenant["inn"], "КПП": tenant["inn"][:4] + "01001", "НаименованиеПолное": tenant["name"], "ЮридическоеФизическоеЛицо": enumeration("ЮридическоеФизическоеЛицо", "ЮридическоеЛицо"), "СтранаРегистрации": country})
    utility_method = add("Catalog.АР_СпособыНачисленияАренднойПлаты", "method/water-meter", "По показаниям водомера", {"Валюта": {"kind": "resolved_prerequisite", "key": "currency/RUB"}, "ПериодНачисления": enumeration("Периодичность", "Месяц"), "ВариантРасчета": enumeration("АР_ВариантыРасчета", "РасчетПоПроизвольнойФормуле"), "Формула": "[Ставка] * [Показатель]", "ЕдиницаИзмерения": volume_unit})
    utility_service = add("Catalog.Номенклатура", "service/water-meter", "Холодное водоснабжение", {"ВидНоменклатуры": {"kind": "resolved_prerequisite", "key": "nomenclatureKind/service"}, "ЕдиницаИзмерения": volume_unit, "Услуга": True, "АР_ПостояннаяЧастьОплаты": False, "АР_УслугаАренды": False})
    candidate_meters = [m for m in records["meters"] if m["accountId"] and m["resource"] == "water" and m["active"]]
    if tranche == "minimal":
        candidate_meters = [records["meters"][0]]
    by_key = {row["key"]: row for row in rows}
    for document in [row for row in rows if row["metadata"] == "Document.АР_ЗаключениеДоговораАренды"]:
        lease = next(l for l in records["leases"] if "rental-document/" + l["key"] == document["key"])
        unit_ref = document["tabularSections"]["ПостояннаяЧастьАренднойПлаты"][0]["ОбъектАренды"]
        availability = add(AVAILABILITY, "availability/" + lease["key"], "Помещение подлежит сдаче в аренду", {"Период": {"kind": "date", "iso": lease["startDate"]}, "ОбъектАренды": unit_ref, "ПодлежитСдачеВАренду": True}, method="CreateRecordManager", configurationRecord=True)
        document["dependencies"] = [availability]
    native_readings = []
    meter_rows = []
    for meter in candidate_meters:
        account = next(a for a in records["accounts"] if a["id"] == meter["accountId"])
        lease = next(l for l in records["leases"] if l["id"] == account["leaseId"])
        meter_ref = add("Catalog.АР_Счетчики", "meter/" + meter["key"], meter["name"], {"НомерСчетчика": meter["serialNumber"], "МаркаСчетчика": "Крыльчатый водосчётчик"})
        rental_document = by_key["rental-document/" + lease["key"]]
        rental_document.setdefault("tabularSections", {}).setdefault("ПеременнаяЧастьАренднойПлаты", []).append({"ОбъектАренды": reference("Catalog.АР_ОбъектыАренды", identity("unit/" + next(u["key"] for u in records["units"] if u["id"] == lease["unitId"]))), "Услуга": utility_service, "Количество": decimal(1), "СпособНачисления": utility_method, "Ставка": decimal(meter["tariffMinor"], 2), "ДатаНачалаСрокаАренды": {"kind": "date", "iso": lease["startDate"]}, "ДатаОкончанияСрокаАренды": {"kind": "date", "iso": lease["endDate"]}, "СтавкаНДС": {"kind": "resolved_prerequisite", "key": "taxRate/" + lease["organizationId"]}, "ЕдиницаИзмерения": volume_unit, "Счетчик": meter_ref, "КоэффициентОтнесенияСчетчика": decimal(1)})
        accepted = sorted([x for x in records["readings"] if x["meterId"] == meter["id"] and x["status"] == "accepted"], key=lambda x: next(p["startsOn"] for p in records["readingPeriods"] if p["id"] == x["periodId"]))
        if not accepted:
            raise SeedError("NATIVE_METER_HISTORY_REQUIRED:" + meter["key"])
        # The native catalog has no opening-value field. A real posted opening
        # act is required before the two ordinary historical observations.
        first_month = next(p["startsOn"] for p in records["readingPeriods"] if p["id"] == accepted[0]["periodId"])
        opening_end = dt.date.fromisoformat(first_month) - dt.timedelta(days=1)
        opening_start = opening_end.replace(day=1)
        if opening_start.isoformat() < lease["startDate"]:
            raise SeedError("READING_HISTORY_OUTSIDE_NATIVE_LEASE:" + meter["key"])
        observations = [{"key": "opening", "previousMilli": 0, "valueMilli": meter["initialValueMilli"], "startsOn": opening_start.isoformat(), "endsOn": opening_end.isoformat()}]
        previous = meter["initialValueMilli"]
        for observation in accepted:
            period = next(p for p in records["readingPeriods"] if p["id"] == observation["periodId"])
            if period["startsOn"] > dataset["asOf"]:
                raise SeedError("FUTURE_NATIVE_READING_NOT_ALLOWED:" + meter["key"])
            if period["startsOn"] < lease["startDate"] or period["endsOn"] > lease["endDate"]:
                raise SeedError("READING_HISTORY_OUTSIDE_NATIVE_LEASE:" + meter["key"])
            if observation["previousMilli"] != previous or observation["valueMilli"] < previous:
                raise SeedError("NATIVE_READING_HISTORY_NOT_CONTIGUOUS:" + meter["key"])
            observations.append({**observation, "startsOn": period["startsOn"], "endsOn": period["endsOn"]})
            previous = observation["valueMilli"]
        for observation in observations:
            key = "reading/" + meter["key"] + "/" + observation["key"]
            item = {"metadata": "Document.АР_АктСнятияПоказанийСчетчика", "key": key, "logicalId": identity(key), "description": "Показания " + meter["name"], "method": "CreateDocument", "initializeWithFill": True, "writeMode": "Posting", "nativeReading": {"rentalDocument": reference("Document.АР_ЗаключениеДоговораАренды", rental_document["logicalId"]), "meter": meter_ref, "service": utility_service, "contract": rental_document["fields"]["ДоговорКонтрагента"], "unit": rental_document["tabularSections"]["ПостояннаяЧастьАренднойПлаты"][0]["ОбъектАренды"], "organization": rental_document["fields"]["Организация"], "counterparty": rental_document["fields"]["Контрагент"], "previous": decimal(observation["previousMilli"], 3), "value": decimal(observation["valueMilli"], 3), "startsOn": observation["startsOn"], "endsOn": observation["endsOn"]}, "fields": {}}
            # A current month's period may end tomorrow; the actual document
            # must still be dated no later than the explicit presentation day.
            if observation["endsOn"] > dataset["asOf"]:
                item["nativeReading"]["postedOn"] = dataset["asOf"]
            native_readings.append(item)
        meter_rows.append({"meter": meter, "account": account, "lease": lease, "reference": meter_ref, "service": utility_service, "lastAcceptedMilli": accepted[-1]["valueMilli"]})
    unconnected_meters = []
    if tranche == "medium":
        mapped = {item["meter"]["id"] for item in meter_rows}
        for meter in records["meters"]:
            if meter["id"] in mapped: continue
            brand = {"water": "Крыльчатый водосчётчик", "electricity": "Электронный электросчётчик", "heating": "Вычислитель тепловой энергии"}[meter["resource"]]
            meter_ref = add("Catalog.АР_Счетчики", "meter/" + meter["key"], meter["name"], {"НомерСчетчика": meter["serialNumber"], "МаркаСчетчика": brand})
            unconnected_meters.append({"logicalId": meter["id"], "nativeLogicalId": meter_ref["logicalId"], "resource": meter["resource"], "reason": "native_utility_binding_not_yet_configured", "postedReadings": False})
    rows = additions + rows + native_readings
    if tranche == "minimal":
        selected = {"rental-document/" + records["leases"][0]["key"]} | {row["key"] for row in native_readings}
    else:
        selected = {row["key"] for row in rows}
    by_id = {row["logicalId"]: row for row in rows}
    wanted, visiting = set(), set()

    def collect(value):
        if isinstance(value, list):
            for item in value:
                collect(item)
        elif isinstance(value, dict):
            if value.get("kind") == "reference" and value["logicalId"] in by_id:
                include(by_id[value["logicalId"]])
            elif value.get("kind") == "resolved_prerequisite" and value["key"] in prerequisite_refs:
                collect(prerequisite_refs[value["key"]])
            for item in value.values():
                collect(item)

    ordered = []
    def include(row):
        if row["logicalId"] in wanted:
            return
        if row["logicalId"] in visiting:
            raise SeedError("CYCLIC_NATIVE_DEPENDENCY")
        visiting.add(row["logicalId"])
        collect(row)
        visiting.remove(row["logicalId"])
        wanted.add(row["logicalId"])
        ordered.append(row)
    for row in rows:
        if row["key"] in selected:
            include(row)
    for row in ordered:
        if row["metadata"] not in ALLOWED or row["method"] not in {"CreateItem", "CreateFolder", "CreateDocument", "CreateRecordManager"}:
            raise SeedError("UNSUPPORTED_NATIVE_OPERATION")
        if row["metadata"] == "Catalog.ДоговорыКонтрагентов":
            lease = next(l for l in records["leases"] if "contract/" + l["key"] == row["key"])
            row["fields"].update({"Номер": lease["contractNumber"], "Дата": {"kind": "date", "iso": lease["startDate"]}})
    result = {"namespace": dataset["namespace"], "schemaVersion": 1, "tranche": tranche, "rows": ordered, "prerequisiteRefs": prerequisite_refs, "meterMappings": meter_rows, "taxScenario": "explicit_no_vat_fiction_only_not_org_tax_policy", "pendingScenarios": ["native termination documents", "deposit receipts", "native rent accrual and bank payment postings", "electricity/heating and shared-meter allocation", "actual configured organization tax policy"], "productionWrites": False, "externalDelivery": False}
    if tranche == "medium": result["unconnectedMeters"] = unconnected_meters
    return result


class Journal:
    def __init__(self, filename, namespace, base_identity):
        self.filename = Path(filename)
        self.data = json.loads(self.filename.read_text(encoding="utf-8")) if self.filename.exists() else {"schemaVersion": 1, "namespace": namespace, "baseIdentityHash": digest(base_identity), "entries": {}}
        if self.data["namespace"] != namespace or self.data["baseIdentityHash"] != digest(base_identity):
            raise SeedError("CHECKPOINT_SCOPE_MISMATCH")
    def update(self, key, **values):
        self.data["entries"][key] = {**self.data["entries"].get(key, {}), **values}
        save_json(self.filename, self.data)


def carry_checkpoint(seed, adapter, journal, previous):
    if previous["namespace"] != journal.data["namespace"] or previous["baseIdentityHash"] != journal.data["baseIdentityHash"]:
        raise SeedError("CARRY_CHECKPOINT_SCOPE_MISMATCH")
    rows = {r["key"]: r for r in seed["rows"]}
    carried, omitted = {}, []
    for key, entry in previous["entries"].items():
        row = rows.get(key)
        if row is None: raise SeedError("CARRY_UNEXPECTED_RECORD:" + key)
        if entry["definitionHash"] == digest(row):
            if entry.get("status") not in {"created", "preserved"}: raise SeedError("CARRY_UNCONFIRMED_RECORD:" + key)
            carried[key] = copy.deepcopy(entry)
            adapter.aliases[row["logicalId"]] = entry["nativeId"]
        else:
            if entry.get("status") != "intent": raise SeedError("CARRY_CHANGED_CREATED_RECORD:" + key)
            if adapter.find(row) is not None: raise SeedError("CARRY_CHANGED_RECORD_EXISTS:" + key)
            omitted.append({"key": key, "previousDefinitionHash": entry["definitionHash"], "newDefinitionHash": digest(row), "reason": "changed_unwritten_intent_exact_guid_absence_verified"})
    if journal.data["entries"] and journal.data["entries"] != carried:
        raise SeedError("CARRY_DESTINATION_NOT_EMPTY")
    journal.data["entries"] = carried
    journal.data["carry"] = {"previousCheckpointHash": digest(previous), "preservedEntries": len(carried), "omittedUnwrittenIntents": omitted}
    save_json(journal.filename, journal.data)
    return journal.data["carry"]


class NativeAdapter:
    def __init__(self, app, prerequisites, aliases):
        self.app, self.prerequisites, self.aliases = app, prerequisites, aliases
    def manager(self, metadata):
        kind, name = metadata.split(".", 1)
        return getattr(self.app.Catalogs if kind == "Catalog" else self.app.Documents, name)
    def native_id(self, ref):
        result = str(self.app.String(ref.UUID()))
        if not re.fullmatch(r"[a-fA-F0-9-]{36}", result):
            raise SeedError("NATIVE_GUID_CONVERSION_FAILED")
        return str(uuid.UUID(result))
    def ref(self, metadata, value):
        return self.manager(metadata).GetRef(self.app.NewObject("UUID", value))
    def find(self, row):
        if row["metadata"] == AVAILABILITY:
            obj = getattr(self.app.InformationRegisters, "АР_ОбъектыПодлежащиеСдачеВАренду").CreateRecordManager()
            obj.Period = self.resolve(row["fields"]["Период"])
            obj.ОбъектАренды = self.resolve(row["fields"]["ОбъектАренды"])
            obj.Read()
            return obj if obj.Selected() else None
        manager = self.manager(row["metadata"])
        if row.get("reuseByCode"):
            found = manager.FindByCode(row["reuseByCode"])
            if not found.IsEmpty():
                obj = found.GetObject()
                if obj.DeletionMark: raise SeedError("NATIVE_PREREQUISITE_DELETED")
                return obj
        ref = self.ref(row["metadata"], row["logicalId"])
        query = self.app.NewObject("Query")
        query.Text = "SELECT Ref AS ObjectRef FROM " + row["metadata"] + " WHERE Ref = &Ref"
        query.SetParameter("Ref", ref)
        selected = query.Execute().Select()
        return selected.ObjectRef.GetObject() if selected.Next() else None
    def resolve(self, value):
        if not isinstance(value, dict):
            return value
        kind = value.get("kind")
        if kind == "reference":
            return self.ref(value["metadata"], self.aliases.get(value["logicalId"], value["logicalId"]))
        if kind == "enumeration":
            return getattr(getattr(self.app.Enums, value["metadata"].split(".", 1)[1]), value["name"])
        if kind == "decimal":
            return com_number(value["integer"], value["scale"])
        if kind == "date":
            return com_date(value["iso"])
        if kind == "resolved_prerequisite":
            if value["key"] not in self.prerequisites:
                raise SeedError("PREREQUISITE_REQUIRED:" + value["key"])
            return self.resolve(self.prerequisites[value["key"]])
        raise SeedError("UNKNOWN_TYPED_VALUE")
    def create(self, row):
        def phase(name, field=None):
            FAILURE_CONTEXT.clear()
            FAILURE_CONTEXT.update({"key": row["key"], "metadata": row["metadata"], "phase": name})
            if field is not None: FAILURE_CONTEXT["field"] = field
        phase("create")
        if row["metadata"] == AVAILABILITY:
            obj = getattr(self.app.InformationRegisters, "АР_ОбъектыПодлежащиеСдачеВАренду").CreateRecordManager()
            obj.Period = self.resolve(row["fields"]["Период"])
            obj.ОбъектАренды = self.resolve(row["fields"]["ОбъектАренды"])
            obj.ПодлежитСдачеВАренду = True
            return obj
        obj = getattr(self.manager(row["metadata"]), row["method"])()
        phase("set_new_reference")
        obj.SetNewObjectRef(self.ref(row["metadata"], row["logicalId"]))
        if row.get("initializeWithFill"):
            if row["metadata"].startswith("Document."):
                phase("prepare_document_fill_context")
                context = self.app.NewObject("Structure")
                header = row["fields"]
                if row.get("nativeReading"):
                    data = row["nativeReading"]
                    header = {"Организация": data["organization"], "Контрагент": data["counterparty"], "ДоговорКонтрагента": data["contract"]}
                for field in ["Организация", "Контрагент", "ДоговорКонтрагента"]:
                    if field in header: context.Insert(field, self.resolve(header[field]))
                phase("fill_document")
                obj.Fill(context)
            else:
                phase("fill_catalog")
                obj.Fill()
        if row["metadata"].startswith("Catalog."):
            obj.Description = row["description"]
        for name, value in row["fields"].items():
            phase("assign_header_field", name)
            setattr(obj, "Code" if name == "Код" else name, self.resolve(value))
        for name, items in row.get("tabularSections", {}).items():
            table = getattr(obj, name)
            table.Clear()
            for item in items:
                record = table.Add()
                for field, value in item.items():
                    phase("assign_table_field", name + "." + field)
                    setattr(record, field, self.resolve(value))
        if row.get("nativeReading"):
            data = row["nativeReading"]
            phase("assign_reading_header")
            obj.Date = self.resolve({"kind": "date", "iso": data.get("postedOn", data["endsOn"])})
            for field, key in [("Организация", "organization"), ("Контрагент", "counterparty"), ("ДоговорКонтрагента", "contract"), ("ДокументОснование", "rentalDocument")]:
                setattr(obj, field, self.resolve(data[key]))
            obj.НачалоПериода = self.resolve({"kind": "date", "iso": data["startsOn"]})
            obj.ОкончаниеПериода = self.resolve({"kind": "date", "iso": data["endsOn"]})
            obj.СпособЗаполнения = 1
            obj.ВидПериода = getattr(self.app.Enums.ДоступныеПериодыОтчета, "ПроизвольныйПериод")
            table = fill_reading_rows(obj, phase)
            matches = []
            for index in range(table.Count()):
                item = table.Get(index)
                if self.native_id(item.Счетчик) == self.native_id(self.resolve(data["meter"])) and self.native_id(item.Услуга) == self.native_id(self.resolve(data["service"])) and self.native_id(item.ОбъектАренды) == self.native_id(self.resolve(data["unit"])):
                    matches.append(item)
            if len(matches) != 1:
                raise SeedError("NATIVE_GENERATED_READING_ROW_NOT_UNIQUE")
            line = matches[0]
            if not decimal_matches(line.ПоказаниеНаНачалоПериода, data["previous"]):
                FAILURE_CONTEXT["fictionalPreviousReading"] = {
                    "actual": str(line.ПоказаниеНаНачалоПериода),
                    "expected": str(Decimal(data["previous"]["integer"]).scaleb(-data["previous"]["scale"])),
                }
                raise SeedError("NATIVE_GENERATED_PREVIOUS_MISMATCH")
            # Remove unrelated auto-filled rows without synthesizing our row.
            for index in reversed(range(table.Count())):
                item = table.Get(index)
                if self.native_id(item.Счетчик) != self.native_id(self.resolve(data["meter"])) or self.native_id(item.Услуга) != self.native_id(self.resolve(data["service"])):
                    table.Delete(index)
            line.ПоказаниеНаКонецПериода = self.resolve(data["value"])
            phase("calculate_native_reading_formula")
            obj.РассчитатьСтрокуПоФормуле(line)
        phase("check_filling")
        if not obj.CheckFilling():
            raise SeedError("NATIVE_CHECK_FILLING_REJECTED")
        return obj
    def write(self, obj, row):
        if row.get("writeMode") == "Posting":
            obj.Write(self.app.DocumentWriteMode.Posting)
        else:
            obj.Write()
    def write_diagnostics(self):
        # A native Write exception can be deliberately generic. Read only the
        # current session's standard cancellation messages before closing it.
        try:
            messages = self.app.GetUserMessages(True)
            result = []
            for index in range(min(messages.Count(), 20)):
                message = messages.Get(index)
                try: text = message.Text
                except AttributeError: text = message.Текст
                result.append(native_diagnostic(text)[:2000])
            return {"userMessages": result}
        except Exception as error:
            return {"messageReadUnavailable": type(error).__name__}
    def verify(self, obj, row):
        if row["metadata"] == AVAILABILITY:
            expected = row["fields"]
            date = self.resolve(expected["Период"])
            return bool(obj.ПодлежитСдачеВАренду and self.native_id(obj.ОбъектАренды) == self.native_id(self.resolve(expected["ОбъектАренды"])) and (obj.Period.year, obj.Period.month, obj.Period.day) == (date.year, date.month, date.day))
        if row.get("writeMode") == "Posting" and not obj.Posted:
            return False
        if row["metadata"].startswith("Catalog.") and not row.get("reuseByCode") and obj.Description != row["description"]:
            return False
        if not row.get("reuseByCode"):
            for field, value in row["fields"].items():
                actual, expected = getattr(obj, "Code" if field == "Код" else field), self.resolve(value)
                while isinstance(value, dict) and value.get("kind") == "resolved_prerequisite":
                    value = self.prerequisites[value["key"]]
                if isinstance(value, dict) and value.get("kind") == "reference":
                    if self.native_id(actual) != self.native_id(expected): return False
                elif isinstance(value, dict) and value.get("kind") == "date":
                    if (actual.year, actual.month, actual.day) != (expected.year, expected.month, expected.day): return False
                elif isinstance(value, dict) and value.get("kind") == "enumeration":
                    if self.app.XMLString(actual) != self.app.XMLString(expected): return False
                elif isinstance(value, dict) and value.get("kind") == "decimal":
                    if not decimal_matches(actual, value): return False
                elif actual != expected:
                    return False
        if row.get("nativeReading"):
            table, data = obj.Показания, row["nativeReading"]
            if table.Count() != 1: return False
            line = table.Get(0)
            if self.native_id(line.Счетчик) != self.native_id(self.resolve(data["meter"])) or not decimal_matches(line.ПоказаниеНаНачалоПериода, data["previous"]) or not decimal_matches(line.ПоказаниеНаКонецПериода, data["value"]): return False
        return True
    def identity(self, obj, row):
        if row["metadata"] == AVAILABILITY:
            return AVAILABILITY + "/" + row["fields"]["Период"]["iso"] + "/" + self.native_id(obj.ОбъектАренды)
        return self.native_id(obj.Ref)
    def can_repair_contract_date(self, obj, row):
        if row["metadata"] != "Catalog.ДоговорыКонтрагентов" or "Дата" not in row["fields"]: return False
        comparison = copy.deepcopy(row)
        comparison["fields"].pop("Дата")
        if not self.verify(obj, comparison): return False
        query = self.app.NewObject("Query")
        query.Text = "SELECT COUNT(*) AS Quantity FROM Document.АР_ЗаключениеДоговораАренды WHERE ДоговорКонтрагента = &Contract AND Posted"
        query.SetParameter("Contract", obj.Ref)
        selected = query.Execute().Select()
        return selected.Next() and selected.Quantity == 0
    def contract_date_before(self, obj):
        return self.app.XMLString(obj.Дата)
    def repair_contract_date(self, obj, row):
        obj.Дата = self.resolve(row["fields"]["Дата"])
        if not obj.CheckFilling(): raise SeedError("NATIVE_DATE_REPAIR_REJECTED")
        obj.Write()


def execute(seed, adapter, journal, *, max_new=None, repair_owned_contract_date=False, retry_absent_unknown=()):
    created = preserved = 0
    for row in seed["rows"]:
        key, sha = row["key"], digest(row)
        saved = journal.data["entries"].get(key)
        if saved and saved["definitionHash"] != sha:
            raise SeedError("CHECKPOINT_CONTENT_CONFLICT:" + key)
        existing = adapter.find(row)
        if existing is not None:
            if not saved and not row.get("reuseByCode"):
                raise SeedError("UNOWNED_NATIVE_GUID_EXISTS:" + key)
            matches = adapter.verify(existing, row)
            already_confirmed = saved and saved.get("status") in {"created", "preserved"}
            if not matches and repair_owned_contract_date and saved and not already_confirmed and hasattr(adapter, "can_repair_contract_date") and adapter.can_repair_contract_date(existing, row):
                repair = {"field": "Дата", "before": adapter.contract_date_before(existing), "expectedCalendarDate": row["fields"]["Дата"]["iso"], "status": "authorized_repair_intent"}
                journal.update(key, repair=repair)
                try:
                    adapter.repair_contract_date(existing, row)
                except Exception:
                    journal.update(key, repair={**repair, "status": "outcome_unknown"})
                    raise SeedError("NATIVE_DATE_REPAIR_OUTCOME_UNKNOWN:" + key) from None
                existing = adapter.find(row)
                matches = existing is not None and adapter.verify(existing, row)
                if not matches: raise SeedError("NATIVE_DATE_REPAIR_VERIFICATION_FAILED:" + key)
                journal.update(key, repair={**repair, "status": "verified"})
            if not matches and not already_confirmed:
                raise SeedError("NATIVE_CONTENT_CONFLICT:" + key)
            native_id = adapter.identity(existing, row) if hasattr(adapter, "identity") else adapter.native_id(existing.Ref)
            adapter.aliases[row["logicalId"]] = native_id
            journal.update(key, definitionHash=sha, status="preserved", nativeId=native_id, metadata=row["metadata"], identityKind="compound_configuration_record" if row.get("configurationRecord") else "native_uuid", existingProgressPreserved=not matches)
            preserved += 1
            continue
        if saved and saved.get("status") in {"created", "preserved"}:
            raise SeedError("CREATED_NATIVE_OBJECT_MISSING:" + key)
        if saved and saved.get("status") == "write_outcome_unknown" and key not in retry_absent_unknown:
            raise SeedError("UNKNOWN_NATIVE_WRITE_REQUIRES_REVIEW:" + key)
        if max_new is not None and created >= max_new:
            break
        journal.update(key, definitionHash=sha, status="intent", nativeId=row["logicalId"], metadata=row["metadata"])
        obj = adapter.create(row)
        FAILURE_CONTEXT.clear()
        FAILURE_CONTEXT.update({"key": key, "metadata": row["metadata"], "phase": "write_native_object"})
        try:
            adapter.write(obj, row)
        except Exception as error:
            # The durable intent survives an unknown outcome. The next run
            # reads this exact GUID and validates it; it never blindly reposts.
            failures = list(journal.data["entries"][key].get("writeFailures", []))
            details = adapter.write_diagnostics() if hasattr(adapter, "write_diagnostics") else {}
            failures.append({"exceptionType": type(error).__name__, "nativeDiagnostic": native_diagnostic(error), "phase": dict(FAILURE_CONTEXT), **details})
            journal.update(key, status="write_outcome_unknown", writeFailures=failures)
            raise SeedError("NATIVE_WRITE_OUTCOME_UNKNOWN:" + key) from None
        actual = adapter.find(row)
        if actual is None or not adapter.verify(actual, row):
            raise SeedError("NATIVE_POST_WRITE_VERIFICATION_FAILED:" + key)
        native_id = adapter.identity(actual, row) if hasattr(adapter, "identity") else adapter.native_id(actual.Ref)
        adapter.aliases[row["logicalId"]] = native_id
        journal.update(key, definitionHash=sha, status="created", nativeId=native_id, metadata=row["metadata"], identityKind="compound_configuration_record" if row.get("configurationRecord") else "native_uuid")
        created += 1
    return {"created": created, "preserved": preserved, "completedSelectedRows": created + preserved == len(seed["rows"]), "allRequirementsPassed": False, "pendingScenarios": seed.get("pendingScenarios", []), "externalDelivery": False, "productionWrites": False}


def resolved_mappings(seed, dataset, native_plan, journal):
    entries = journal.data["entries"]
    def completed(key):
        item = entries.get(key)
        if not item or item["status"] not in {"created", "preserved"}: return None
        return item["nativeId"]
    records, profiles = dataset["records"], []
    for source in records["accountingSources"]:
        organization = next(o for o in records["organizations"] if o["id"] == source["organizationId"])
        organization_id = completed("organization/" + organization["key"])
        if not organization_id: continue
        properties = [p for p in records["properties"] if p["organizationId"] == organization["id"] and completed("property/" + p["key"])]
        units = [u for u in records["units"] if completed("unit/" + u["key"]) and any(p["id"] == u["propertyId"] for p in properties)]
        leases = [l for l in records["leases"] if l["organizationId"] == organization["id"] and completed("contract/" + l["key"]) and completed("rental-document/" + l["key"])]
        profile = {"schemaVersion": 1, "organizationId": organization_id, "properties": [{"externalId": completed("property/" + p["key"]), "warehouseClass": p["warehouseClass"], "address": p["address"]} for p in properties], "units": [{"externalId": completed("unit/" + u["key"]), "propertyExternalId": completed("property/" + next(p["key"] for p in properties if p["id"] == u["propertyId"])), "type": u["type"], "entrance": next(e["name"] for e in records["entrances"] if e["id"] == u["entranceId"])} for u in units], "leases": [{"externalId": completed("contract/" + l["key"]), "unitExternalId": completed("unit/" + next(u["key"] for u in units if u["id"] == l["unitId"])), "rentalDocumentId": completed("rental-document/" + l["key"]), "baseRentServiceId": completed("service-rent"), "indexationPct": l["indexationPct"]} for l in leases], "meters": []}
        accounts = [{"externalId": a["externalId"], "leaseExternalId": completed("contract/" + next(l["key"] for l in leases if l["id"] == a["leaseId"])), "number": a["number"], "validFrom": a["validFrom"], "validTo": a["validTo"], "status": a["status"], "version": 1} for a in records["accounts"] if any(l["id"] == a["leaseId"] for l in leases)]
        meter_bindings = []
        for item in seed["meterMappings"]:
            if not any(l["id"] == item["lease"]["id"] for l in leases): continue
            meter, account = item["meter"], item["account"]
            native_id = completed("meter/" + meter["key"])
            if not native_id: continue
            baseline = float(Decimal(item["lastAcceptedMilli"]).scaleb(-3))
            profile["meters"].append({"externalId": native_id, "propertyExternalId": completed("property/" + next(p["key"] for p in properties if p["id"] == meter["propertyId"])), "unitExternalId": completed("unit/" + next(u["key"] for u in units if u["id"] == meter["unitId"])), "accountExternalId": account["externalId"], "serviceId": completed("service/water-meter"), "resource": meter["resource"], "scope": meter["scope"], "initialValue": baseline, "active": meter["active"]})
            meter_bindings.append({"externalId": native_id, "accountExternalId": account["externalId"], "initialValue": baseline, "active": meter["active"]})
        if accounts:
            profiles.append({"sourceLogicalId": source["id"], "mapping": {"profile": profile, "accounts": accounts, "meters": meter_bindings, "finance": []}})
    return {"schemaVersion": 1, "profiles": profiles, "configured": False, "queueStarted": False, "httpWrites": 0}


def main():
    global FAILURE_DIRECTORY
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True, type=Path)
    parser.add_argument("--tranche", choices=["minimal", "medium"], default="minimal")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--connection", default=os.environ.get("ONE_C_CONNECTION_STRING", ""))
    parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach")
    parser.add_argument("--prerequisites", type=Path)
    parser.add_argument("--max-new", type=int)
    parser.add_argument("--repair-owned-contract-date", action="store_true", help="Explicit one-field repair of our unposted contract's calendar date; requires an original intent and exact other fields")
    parser.add_argument("--carry-checkpoint", type=Path, help="Preserve exact confirmed definitions from a prior plan; changed unwritten intents require native GUID absence")
    parser.add_argument("--retry-absent-unknown", action="append", default=[], help="Explicit owner review of one previously unknown write after exact native GUID absence; never inferred automatically")
    args = parser.parse_args()
    FAILURE_DIRECTORY = args.output
    dataset = json.loads((args.package / "dataset.json").read_text(encoding="utf-8"))
    manifest = json.loads((args.package / "manifest.json").read_text(encoding="utf-8"))
    if digest(dataset) != manifest["datasetSha256"]:
        raise SeedError("DATASET_HASH_MISMATCH")
    native_plan = json.loads((args.package / "native-plan.json").read_text(encoding="utf-8"))
    prerequisite_envelope = json.loads(args.prerequisites.read_text(encoding="utf-8")) if args.prerequisites else {}
    seed = build_seed(dataset, native_plan, tranche=args.tranche, external_prerequisites=prerequisite_envelope.get("values", {}))
    args.output.mkdir(parents=True, exist_ok=True)
    plan_path = args.output / "execution-plan.json"
    if plan_path.exists() and digest(json.loads(plan_path.read_text(encoding="utf-8"))) != digest(seed):
        raise SeedError("IMMUTABLE_EXECUTION_PLAN_DIFFERS")
    save_json(plan_path, seed)
    if not args.apply:
        print(json.dumps({"status": "dry_run", "rows": len(seed["rows"]), "planHash": digest(seed), "nativeCalls": 0}))
        return
    if not args.copy_root:
        raise SeedError("EXPLICIT_COPY_ROOT_REQUIRED")
    spec = importlib.util.spec_from_file_location("wirehouse_native_connection", ROOT / "integrations/one-c/native_connection.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    identity = module.normalize_infobase_identity(args.connection)
    copy_root = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve())))
    if identity[0] != "file" or identity[1] != copy_root or ntpath.basename(copy_root).casefold() != "rental-copy":
        raise SeedError("ONLY_EXPLICIT_RENTAL_COPY_ALLOWED")
    prerequisites = prerequisite_envelope
    if not prerequisites.get("approvedNoVatFictionalScenario"):
        raise SeedError("EXPLICIT_FICTIONAL_TAX_SCENARIO_REQUIRED")
    prerequisites = prerequisites.get("values", {})
    prerequisites.setdefault("contractKind/customer", enumeration("ВидыДоговоровКонтрагентов", "СПокупателем"))
    for organization in dataset["records"]["organizations"]:
        prerequisites.setdefault("taxRate/" + organization["id"], enumeration("СтавкиНДС", "БезНДС"))
    prerequisites.update(seed["prerequisiteRefs"])
    journal = Journal(args.output / "checkpoint.json", seed["namespace"], identity)
    aliases = {row["logicalId"]: journal.data["entries"][row["key"]]["nativeId"] for row in seed["rows"] if row["key"] in journal.data["entries"]}
    handle = module.connect_native(args.connection, args.mode)
    try:
        adapter = NativeAdapter(handle.application, prerequisites, aliases)
        if "currency/RUB" not in prerequisites:
            rub = handle.application.Catalogs.Валюты.FindByCode("643")
            if rub.IsEmpty(): raise SeedError("NATIVE_RUB_643_REQUIRED")
            prerequisites["currency/RUB"] = reference("Catalog.Валюты", adapter.native_id(rub))
        if args.carry_checkpoint:
            previous = json.loads(args.carry_checkpoint.read_text(encoding="utf-8"))
            carry_checkpoint(seed, adapter, journal, previous)
        result = execute(seed, adapter, journal, max_new=args.max_new, repair_owned_contract_date=args.repair_owned_contract_date, retry_absent_unknown=args.retry_absent_unknown)
        save_json(args.output / "result.json", result)
        save_json(args.output / "resolved-mappings.json", resolved_mappings(seed, dataset, native_plan, journal))
        print(json.dumps(result))
    finally:
        handle.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Native validation text can contain customer data. Keep CLI output to
        # constant policy/step codes; the native owner can inspect its UI log.
        message = str(error) if isinstance(error, SeedError) else type(error).__name__
        if FAILURE_DIRECTORY is not None:
            save_json(FAILURE_DIRECTORY / "failure.private.json", {"status": "failed", "code": message, "exceptionType": type(error).__name__, "nativeDiagnostic": native_diagnostic(error), "phase": dict(FAILURE_CONTEXT), "nativeRuntimePassClaimed": False})
        print(json.dumps({"status": "failed", "code": message, "nativeRuntimePassClaimed": False}))
        raise SystemExit(1)
