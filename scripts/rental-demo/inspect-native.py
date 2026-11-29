"""Read selected metadata XML only. This module never imports or launches COM/1C."""
import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

NS = {"m": "http://v8.1c.ru/8.3/MDClasses"}
STANDARD = {"Родитель", "Владелец", "Дата", "Номер", "Наименование"}


def inspect(metadata_root, plan):
    root = Path(metadata_root).resolve()
    facts, problems, unresolved_enums = {}, [], set()
    for row in plan["rows"]:
        kind, name = row["metadata"].split(".", 1)
        relative = Path({"Catalog": "Catalogs", "Document": "Documents"}[kind]) / (name + ".xml")
        source = root / relative
        if not source.is_file():
            problems.append("MISSING_METADATA:" + row["metadata"])
            continue
        xml = ET.parse(source)
        obj = xml.getroot().find("m:" + kind, NS)
        attribute_uses = {a.findtext("m:Properties/m:Name", namespaces=NS): a.findtext("m:Properties/m:Use", default="", namespaces=NS) for a in obj.findall("m:ChildObjects/m:Attribute", NS)}
        attributes = set(attribute_uses)
        sections = {t.findtext("m:Properties/m:Name", namespaces=NS): {a.findtext("m:Properties/m:Name", namespaces=NS) for a in t.findall("m:ChildObjects/m:Attribute", NS)} for t in obj.findall("m:ChildObjects/m:TabularSection", NS)}
        for field in row["fields"]:
            if field not in attributes | STANDARD:
                problems.append("UNKNOWN_FIELD:" + row["metadata"] + "." + field)
            if row.get("method") == "CreateFolder" and attribute_uses.get(field) == "ForItem":
                problems.append("FOLDER_ITEM_ONLY_FIELD:" + row["metadata"] + "." + field)
            if row.get("method") == "CreateItem" and attribute_uses.get(field) == "ForFolder":
                problems.append("ITEM_FOLDER_ONLY_FIELD:" + row["metadata"] + "." + field)
        for section, items in row.get("tabularSections", {}).items():
            for item in items:
                for field in item:
                    if field not in sections.get(section, set()):
                        problems.append("UNKNOWN_TABLE_FIELD:" + row["metadata"] + "." + section + "." + field)
        facts[str(relative).replace("\\", "/")] = {"sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "attributes": sorted(attributes), "attributeUses": attribute_uses, "sections": {k: sorted(v) for k, v in sections.items()}}

    def check_enum(value):
        if isinstance(value, list):
            for item in value:
                check_enum(item)
        elif isinstance(value, dict):
            if value.get("kind") == "enumeration":
                name = value["metadata"].split(".", 1)[1]
                source = root / "Enums" / (name + ".xml")
                if not source.is_file():
                    unresolved_enums.add(value["metadata"] + "." + value["name"])
                elif value["name"] not in [n.text for n in ET.parse(source).findall(".//m:EnumValue/m:Properties/m:Name", NS)]:
                    problems.append("UNKNOWN_ENUM:" + value["metadata"] + "." + value["name"])
            for item in value.values():
                check_enum(item)

    check_enum(plan["rows"])
    return {"schemaVersion": 1, "fieldNamesVerified": not problems, "problems": sorted(set(problems)), "unresolvedEnums": sorted(unresolved_enums), "sourceFiles": facts, "nativeRuntimePassClaimed": False, "executionAllowed": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", required=True)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    result = inspect(args.metadata, json.loads(Path(args.plan).read_text(encoding="utf-8")))
    destination = Path(args.output)
    body = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if destination.exists():
        if destination.read_text(encoding="utf-8") != body:
            raise RuntimeError("Immutable metadata receipt differs; select a new output file")
    else:
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(body, encoding="utf-8")
    print(json.dumps({"fieldNamesVerified": result["fieldNamesVerified"], "problems": result["problems"], "unresolvedEnums": result["unresolvedEnums"], "files": len(result["sourceFiles"])}, ensure_ascii=False))
    raise SystemExit(0 if result["fieldNamesVerified"] else 1)
