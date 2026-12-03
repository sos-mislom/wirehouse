"""Compare an authorized website sample with one room in a configured 1C rental base."""
import argparse
import json
import sys
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations/one-c"))
from native_connection import connect_native


def query(app, text, fields, **parameters):
    statement = app.NewObject("Query")
    statement.Text = text
    for name, value in parameters.items():
        statement.SetParameter(name, value)
    rows = statement.Execute().Select()
    result = []
    while rows.Next():
        result.append({name: getattr(rows, name) for name in fields})
    return result


def read_room(app, source, external):
    profiles = query(app, "SELECT TOP 2 Environment, Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId = &Source", ["Environment", "Payload"], Source=source)
    if len(profiles) != 1:
        raise ValueError("Expected one configured rental profile")
    settings = json.loads(profiles[0]["Payload"])
    def catalog(name, uid):
        obj = getattr(app.Catalogs, name).GetRef(app.NewObject("UUID", uid)).GetObject()
        if obj is None or str(app.String(obj.Ref.UUID())).lower() != uid:
            raise ValueError("Native catalog reference did not resolve")
        return obj

    unit = next(row for row in settings["units"] if row["externalId"] == external)
    prop = next(row for row in settings["properties"] if row["externalId"] == unit["propertyExternalId"])
    native = catalog("АР_ОбъектыАренды", external)
    floor = getattr(native, "ЗданиеИЭтаж")
    building = "" if floor.IsEmpty() else str((floor if floor.Parent.IsEmpty() else floor.Parent).Description).strip()
    leases, accounts = {}, {}
    for lease in settings["leases"]:
        if lease["unitExternalId"] != external:
            continue
        contract = catalog("ДоговорыКонтрагентов", lease["externalId"])
        leases[lease["externalId"]] = str(getattr(contract, "Номер")).strip()
        rows = query(app, "SELECT ExternalId, Number FROM InformationRegister.WH_Accounts WHERE SourceId = &Source AND LeaseExternalId = &Lease", ["ExternalId", "Number"], Source=source, Lease=lease["externalId"])
        for record in rows:
            accounts[str(record["ExternalId"])] = [lease["externalId"], str(record["Number"])]
    return {"source": source, "environment": profiles[0]["Environment"], "external": external, "propertyExternal": prop["externalId"],
            "property": str(catalog("АР_ОбъектыАренды", prop["externalId"]).Description).strip(),
            "address": prop["address"], "number": str(getattr(native, "НомерОбъекта")).strip(),
            "nativeName": str(native.Description).strip(), "building": building, "type": unit["type"],
            "nativeObjectCategory": str(getattr(native, "ТипОбъекта").Description),
            "leases": leases, "accounts": accounts}


def compare(native, overview, accounting):
    links = {(r["entityType"], r["externalId"]): r["localId"] for r in accounting["links"]
             if r["sourceId"] == native["source"] and not r.get("sourceDeleted")}
    unit = next(r for r in overview["units"] if r["id"] == links["units", native["external"]])
    prop = next(r for r in overview["properties"] if r["id"] == unit["propertyId"])
    leases = [r for r in overview["leases"] if r["unitId"] == unit["id"]]
    accounts = [r for r in accounting["accounts"] if r["leaseId"] in {lease["id"] for lease in leases}]
    expected = {"propertyId": links["properties", native["propertyExternal"]], "property": native["property"],
                "address": native["address"], "number": native["number"], "building": native["building"], "type": native["type"],
                "leases": {links["leases", key]: value for key, value in native["leases"].items()},
                "accounts": {key: [links["leases", lease], number, native["source"]] for key, (lease, number) in native["accounts"].items()}}
    actual = {"propertyId": prop["id"], "property": prop["name"], "address": prop["address"],
              "number": unit["number"], "building": unit["building"], "type": unit["type"],
              "leases": {r["id"]: r["contractNumber"] for r in leases},
              "accounts": {r["externalId"]: [r["leaseId"], r["number"], r["sourceId"]] for r in accounts}}
    differences = [key for key in expected if expected[key] != actual[key]]
    if differences:
        raise ValueError("Website differs from 1C: " + ", ".join(differences))
    return {"unit": unit, "property": prop, "leases": leases, "accounts": accounts, "matched": list(expected),
            "nativeName": native["nativeName"], "nativeObjectCategory": native["nativeObjectCategory"]}


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--base", type=Path, required=True)
    p.add_argument("--mode", choices=("attach", "batch"), default="attach")
    p.add_argument("--source", type=UUID, required=True)
    p.add_argument("--unit", type=UUID, required=True)
    p.add_argument("--overview", type=Path, required=True)
    p.add_argument("--accounting", type=Path, required=True)
    p.add_argument("--result", type=Path, required=True)
    args = p.parse_args()
    with connect_native(f'File="{args.base.resolve()}";', args.mode) as app:
        sample = read_room(app, str(args.source), str(args.unit))
    matched = compare(sample, load(args.overview), load(args.accounting))
    args.result.write_text(json.dumps(matched, ensure_ascii=False, indent=2), encoding="utf8")
    print("Matched", ", ".join(matched["matched"]))


if __name__ == "__main__":
    main()
