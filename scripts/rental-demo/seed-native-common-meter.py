"""Prepare two ordinary shared-water agreements in the owned rental copy.

Dry-run makes no native calls. --apply is for the sole native owner. Only a
dedicated service/method and two normal posted addenda are created; the existing
physical meter, original contracts, rent terms and reading history are retained.
The actual shared reading/allocation acceptance is a separate guarded harness.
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
import re
import sys
import uuid

SPEC = importlib.util.spec_from_file_location("common_fixture_utility", Path(__file__).with_name("seed-native-utilities.py"))
utility = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(utility)
base, SeedError = utility.base, utility.SeedError


def require_rental_configuration(app):
    if str(app.Metadata.Name) != "АрендаИУправлениеНедвижимостью" or str(app.Metadata.Vendor) != 'Фирма "ЭЛИАС"' or str(app.Metadata.Version) != "3.0.211.21/3.3.3.354":
        raise SeedError("EXACT_RENTAL_CONFIGURATION_REQUIRED")


def build_plan(dataset, parent, receipt, *, meter_key=None, lease_keys=None, period=None):
    if dataset["namespace"] != parent["namespace"] or receipt["namespace"] != dataset["namespace"] or not receipt.get("baseIdentityHash"):
        raise SeedError("COMMON_PARENT_SCOPE_MISMATCH")
    aliases, parent_rows = {}, {row["key"]: row for row in parent["rows"]}
    for key, row in parent_rows.items():
        entry = receipt["entries"].get(key)
        if not entry or entry["status"] not in {"created", "preserved"} or entry["definitionHash"] != base.digest(row):
            raise SeedError("VERIFIED_COMPLETE_NATIVE_PARENT_REQUIRED:" + key)
        if not row.get("configurationRecord"): aliases[row["logicalId"]] = entry["nativeId"]
    r = dataset["records"]
    period = period or dataset["asOf"][:7]
    if not re.fullmatch(r"20\d{2}-(0[1-9]|1[0-2])", period): raise SeedError("INVALID_COMMON_PERIOD")
    year, month = map(int, period.split("-"))
    starts_on = period + "-01"
    ends_on = period + "-" + str(calendar.monthrange(year, month)[1])
    if starts_on > dataset["asOf"]: raise SeedError("FUTURE_COMMON_AGREEMENT_FORBIDDEN")
    meters = [m for m in r["meters"] if m["scope"] == "common" and m["resource"] == "water" and m["active"] and not m["accountId"] and not m["unitId"] and (meter_key is None or m["key"] == meter_key)]
    if not meters: raise SeedError("EXISTING_PROPERTY_COMMON_WATER_METER_REQUIRED")
    meter = sorted(meters, key=lambda item: item["key"])[0]
    if not any(item["logicalId"] == meter["id"] and not item["postedReadings"] for item in parent.get("unconnectedMeters", [])):
        raise SeedError("UNCONNECTED_NATIVE_COMMON_METER_REQUIRED")
    property_item = next(item for item in r["properties"] if item["id"] == meter["propertyId"])
    sources = [item for item in r["accountingSources"] if item["organizationId"] == property_item["organizationId"]]
    if len(sources) != 1: raise SeedError("ONE_EXPLICIT_NATIVE_ORGANIZATION_SOURCE_REQUIRED")
    candidates = [item for item in r["leases"] if item["accountingMaster"] == "one_c" and item["propertyId"] == property_item["id"] and item["organizationId"] == property_item["organizationId"] and item["startDate"] <= starts_on and item["endDate"] >= ends_on and item["stage"] in {"active", "signed", "prolongation"}]
    if lease_keys is not None:
        if len(lease_keys) != 2 or len(set(lease_keys)) != 2: raise SeedError("TWO_DISTINCT_COMMON_LEASES_REQUIRED")
        selected = [next((item for item in candidates if item["key"] == key), None) for key in lease_keys]
        if any(item is None for item in selected): raise SeedError("COMMON_LEASE_OUTSIDE_PROPERTY_SOURCE_OR_FULL_PERIOD")
    else: selected = sorted(candidates, key=lambda item: item["key"])[:2]
    if len(selected) != 2 or len({item["unitId"] for item in selected}) != 2:
        raise SeedError("TWO_DISTINCT_COMMON_UNITS_REQUIRED")
    namespace = uuid.UUID(dataset["namespace"])
    identity = lambda key: str(uuid.uuid5(namespace, "native/common-utility/v1/" + meter["key"] + "/" + period + "/" + key))
    def ref(key):
        row = parent_rows.get(key)
        if row is None: raise SeedError("COMMON_NATIVE_PARENT_REFERENCE_REQUIRED:" + key)
        return base.reference(row["metadata"], row["logicalId"])
    rows = []
    def add(metadata, key, description, fields, **options):
        row = {"metadata": metadata, "key": "common-utility/" + meter["key"] + "/" + period + "/" + key, "logicalId": identity(key), "description": description, "fields": fields, "method": "CreateItem", "initializeWithFill": True, **options}
        rows.append(row)
        return base.reference(metadata, row["logicalId"])
    unit = ref("unit/113")
    method = add("Catalog.АР_СпособыНачисленияАренднойПлаты", "method", "Водоснабжение общего ввода по показаниям", {"Валюта": {"kind": "resolved_prerequisite", "key": "currency/RUB"}, "ПериодНачисления": base.enumeration("Периодичность", "Месяц"), "ВариантРасчета": base.enumeration("АР_ВариантыРасчета", "РасчетПоПроизвольнойФормуле"), "Формула": "[Ставка] * [Показатель]", "ЕдиницаИзмерения": unit})
    service = add("Catalog.Номенклатура", "service", "Водоснабжение общего ввода", {"ВидНоменклатуры": ref("nomenclature-kind/service"), "ЕдиницаИзмерения": unit, "Услуга": True, "АР_ПостояннаяЧастьОплаты": False, "АР_УслугаАренды": False})
    allocations = []
    for lease, coefficient in zip(selected, [6, 4]):
        primary = parent_rows["rental-document/" + lease["key"]]
        native_unit = primary["tabularSections"]["ПостояннаяЧастьАренднойПлаты"][0]["ОбъектАренды"]
        fields = {"ОбъектАренды": native_unit, "Услуга": service, "Количество": base.decimal(1), "СпособНачисления": method, "Ставка": base.decimal(625, 1), "ДатаНачалаСрокаАренды": {"kind": "date", "iso": starts_on}, "ДатаОкончанияСрокаАренды": {"kind": "date", "iso": ends_on}, "СтавкаНДС": {"kind": "resolved_prerequisite", "key": "taxRate/" + lease["organizationId"]}, "ЕдиницаИзмерения": unit, "Счетчик": ref("meter/" + meter["key"]), "КоэффициентОтнесенияСчетчика": base.decimal(coefficient, 1)}
        add("Document.АР_ДополнительноеСоглашение", "agreement/" + lease["key"], "Водоснабжение: " + lease["contractNumber"], {}, method="CreateDocument", initializeWithFill=False, writeMode="Posting", nativeUtilityAgreement={"basis": base.reference(primary["metadata"], primary["logicalId"]), "date": starts_on, "variableRow": fields})
        allocations.append({"leaseKey": lease["key"], "contractReference": primary["fields"]["ДоговорКонтрагента"], "unitReference": native_unit, "coefficient": coefficient / 10})
    return {"schemaVersion": 1, "namespace": dataset["namespace"], "baseIdentityHash": receipt["baseIdentityHash"], "parentPlanHash": base.digest(parent), "parentReceiptHash": base.digest(receipt), "rows": rows, "parentAliases": aliases, "sourceLogicalId": sources[0]["id"], "period": period, "meterMapping": {"logicalId": meter["id"], "nativeReference": ref("meter/" + meter["key"]), "propertyReference": ref("property/" + property_item["key"]), "serviceReference": service, "resource": "water", "scope": "common", "active": True, "initialValue": 0, "accountExternalId": None, "unitExternalId": None}, "expectedAllocations": allocations, "sharedAllocationProven": False, "nativeReadingWrites": 0, "productionWrites": False, "externalDelivery": False}


def resolved_fixture(plan, adapter):
    mapping = plan["meterMapping"]
    native_id = lambda reference: adapter.native_id(adapter.resolve(reference))
    return {"schemaVersion": 1, "sourceLogicalId": plan["sourceLogicalId"], "period": plan["period"], "meter": {"externalId": native_id(mapping["nativeReference"]), "propertyExternalId": native_id(mapping["propertyReference"]), "serviceId": native_id(mapping["serviceReference"]), **{key: mapping[key] for key in ["resource", "scope", "active", "initialValue", "accountExternalId", "unitExternalId"]}}, "expectedAllocations": [{"contractId": native_id(item["contractReference"]), "unitId": native_id(item["unitReference"]), "coefficient": item["coefficient"]} for item in plan["expectedAllocations"]], "configured": False, "sharedAllocationProven": False, "nativeReadingWrites": 0, "productionWrites": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["package", "master-plan", "master-checkpoint", "output"]: parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--meter-key"); parser.add_argument("--lease-key", action="append"); parser.add_argument("--period")
    parser.add_argument("--apply", action="store_true"); parser.add_argument("--copy-root", type=Path)
    parser.add_argument("--connection", default=os.environ.get("ONE_C_CONNECTION_STRING", ""))
    parser.add_argument("--mode", choices=["attach", "batch"], default="attach"); parser.add_argument("--max-new", type=int)
    parser.add_argument("--retry-absent-unknown", action="append", default=[])
    args = parser.parse_args()
    dataset = json.loads((args.package / "dataset.json").read_text(encoding="utf-8"))
    manifest = json.loads((args.package / "manifest.json").read_text(encoding="utf-8"))
    if base.digest(dataset) != manifest["datasetSha256"]: raise SeedError("COMMON_DATASET_HASH_MISMATCH")
    parent = json.loads(args.master_plan.read_text(encoding="utf-8")); receipt = json.loads(args.master_checkpoint.read_text(encoding="utf-8"))
    plan = build_plan(dataset, parent, receipt, meter_key=args.meter_key, lease_keys=args.lease_key, period=args.period)
    target = args.output / "execution-plan.json"
    if target.exists() and base.digest(json.loads(target.read_text(encoding="utf-8"))) != base.digest(plan): raise SeedError("IMMUTABLE_COMMON_FIXTURE_PLAN_DIFFERS")
    base.save_json(target, plan)
    if not args.apply:
        print(json.dumps({"status": "planned", "rows": len(plan["rows"]), "planHash": base.digest(plan), "nativeCalls": 0, "sharedAllocationProven": False})); return
    sys.path.insert(0, str(base.ROOT / "integrations/one-c"))
    spec = importlib.util.spec_from_file_location("native_common_fixture_connection", base.ROOT / "integrations/one-c/native_connection.py")
    connection = importlib.util.module_from_spec(spec); sys.modules[spec.name] = connection; spec.loader.exec_module(connection)
    identity = connection.normalize_infobase_identity(args.connection)
    expected = ntpath.normcase(ntpath.normpath(str(args.copy_root.resolve()))) if args.copy_root else ""
    if identity != ("file", expected) or ntpath.basename(expected) != "rental-copy" or base.digest(identity) != receipt["baseIdentityHash"]:
        raise SeedError("COMMON_FIXTURE_ONLY_EXPLICIT_PARENT_COPY_ALLOWED")
    journal = base.Journal(args.output / "checkpoint.json", dataset["namespace"], identity)
    aliases = {**plan["parentAliases"], **{row["logicalId"]: journal.data["entries"][row["key"]]["nativeId"] for row in plan["rows"] if row["key"] in journal.data["entries"]}}
    handle = connection.connect_native(args.connection, args.mode)
    try:
        require_rental_configuration(handle.application)
        adapter = utility.UtilityAdapter(handle.application, utility.utility_prerequisites(parent), aliases)
        rub = handle.application.Catalogs.Валюты.FindByCode("643")
        if rub.IsEmpty(): raise SeedError("EXISTING_NATIVE_RUB_REQUIRED")
        adapter.prerequisites["currency/RUB"] = base.reference("Catalog.Валюты", adapter.native_id(rub))
        for organization in dataset["records"]["organizations"]: adapter.prerequisites["taxRate/" + organization["id"]] = base.enumeration("СтавкиНДС", "БезНДС")
        if not journal.data.get("preconditions"):
            meter = adapter.resolve(plan["meterMapping"]["nativeReference"])
            if meter.GetObject().DeletionMark: raise SeedError("COMMON_NATIVE_METER_DELETED")
            query = handle.application.NewObject("Query")
            query.Text = "SELECT COUNT(*) AS Quantity FROM Document.АР_АктСнятияПоказанийСчетчика.Показания WHERE Счетчик = &Meter AND Ref.Posted AND NOT Ref.DeletionMark"
            query.SetParameter("Meter", meter); selected = query.Execute().Select(); selected.Next()
            if int(selected.Quantity) != 0: raise SeedError("COMMON_NATIVE_ZERO_HISTORY_REQUIRED_BEFORE_FIRST_SETUP")
            journal.data["preconditions"] = {"meterId": adapter.native_id(meter), "postedReadingRowsBeforeSetup": 0, "planHash": base.digest(plan)}
            base.save_json(journal.filename, journal.data)
        result = base.execute(plan, adapter, journal, max_new=args.max_new, retry_absent_unknown=args.retry_absent_unknown)
        result.update({"sharedAllocationProven": False, "nativeReadingWrites": 0})
        base.save_json(args.output / "result.json", result)
        if result["completedSelectedRows"]: base.save_json(args.output / "verified-common-fixture.json", resolved_fixture(plan, adapter))
        print(json.dumps(result))
    finally: handle.close()


if __name__ == "__main__":
    try: main()
    except Exception as error:
        output = next((sys.argv[index + 1] for index, name in enumerate(sys.argv[:-1]) if name == "--output"), None)
        if output: base.save_json(Path(output) / ("failure-" + str(uuid.uuid4()) + ".private.json"), {"code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativeDiagnostic": base.native_diagnostic(error), "phase": dict(base.FAILURE_CONTEXT), "nativePassClaimed": False})
        print(json.dumps({"status": "failed", "code": str(error) if isinstance(error, SeedError) else type(error).__name__, "nativePassClaimed": False})); raise SystemExit(1)
