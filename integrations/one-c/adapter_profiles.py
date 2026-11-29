"""Inspect exported 1C metadata without opening an infobase or COM session.

Profiles are explicitly selected. An unknown configuration must never inherit
the BP adapter merely because some similarly named metadata happens to exist.
This proves structural compatibility only, not native accounting acceptance.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET


class ProfileError(ValueError):
    """A safe, stable diagnostic code; no connection strings or data values."""


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def children(element: ET.Element | None, name: str) -> list[ET.Element]:
    return [] if element is None else [e for e in element if local_name(e.tag) == name]


def first(element: ET.Element | None, name: str) -> ET.Element | None:
    return next(iter(children(element, name)), None)


def text(element: ET.Element | None, name: str) -> str:
    child = first(element, name)
    return "" if child is None else (child.text or "").strip()


def digest(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class Profile:
    key: str
    configuration_name: str
    vendor: str
    required_objects: tuple[str, ...]
    reviewed_versions: tuple[str, ...] = ()


BP_OBJECTS = (
    "Catalog.Контрагенты", "Catalog.ДоговорыКонтрагентов", "Catalog.Организации",
    "Catalog.Номенклатура", "ChartOfAccounts.Хозрасчетный",
    "AccountingRegister.Хозрасчетный", "Document.РеализацияТоваровУслуг",
)
PROFILES = {
    "bp30": Profile("bp30", "БухгалтерияПредприятия", 'Фирма "1С"', BP_OBJECTS),
    "rentestate30": Profile(
        "rentestate30", "АрендаИУправлениеНедвижимостью", 'Фирма "ЭЛИАС"',
        BP_OBJECTS + (
            "Catalog.АР_ОбъектыАренды", "Catalog.АР_ЗданияИЭтажи",
            "Catalog.АР_Счетчики", "Catalog.АР_СпискиСчетчиков",
            "Catalog.АР_СпособыНачисленияАренднойПлаты", "Catalog.АР_ГрафикиИзмененияСтавокНаУслуги",
            "Document.АР_ЗаключениеДоговораАренды",
            "Document.АР_АктСнятияПоказанийСчетчика",
            "Document.АР_ДополнительноеСоглашение",
            "Document.АР_НачислениеАренднойПлаты",
            "InformationRegister.АР_Ставки",
            "AccumulationRegister.АР_ВзаиморасчетыПоАренде",
            "AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам",
        ),
        ("3.0.211.21/3.3.3.354",),
    ),
}
FOLDERS = {
    "Catalog": "Catalogs", "Document": "Documents", "Enum": "Enums",
    "InformationRegister": "InformationRegisters",
    "AccumulationRegister": "AccumulationRegisters",
    "AccountingRegister": "AccountingRegisters", "ChartOfAccounts": "ChartsOfAccounts",
    "ChartOfCharacteristicTypes": "ChartsOfCharacteristicTypes",
    "DefinedType": "DefinedTypes",
}


def configuration_metadata(path: Path) -> dict:
    root = ET.parse(path).getroot()
    config = first(root, "Configuration")
    if config is None:
        raise ProfileError("CONFIGURATION_METADATA_REQUIRED")
    properties, objects = first(config, "Properties"), first(config, "ChildObjects")
    identity = {name: text(properties, name) for name in ("Name", "Vendor", "Version", "CompatibilityMode")}
    if not all(identity.values()):
        raise ProfileError("CONFIGURATION_IDENTITY_INCOMPLETE")
    return {
        "configuration": identity,
        "configurationUuid": config.attrib.get("uuid", ""),
        "configurationSha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "objects": sorted(f"{local_name(item.tag)}.{item.text.strip()}" for item in (objects if objects is not None else []) if item.text and item.text.strip()),
    }


def type_description(properties: ET.Element | None) -> dict:
    result: dict[str, object] = {"types": []}
    type_node = first(properties, "Type")
    if type_node is None:
        return result
    for element in type_node:
        name = local_name(element.tag)
        if name == "Type" and element.text and element.text.strip():
            result["types"].append(element.text.strip())
        elif name.endswith("Qualifiers"):
            result[name] = {local_name(item.tag): (item.text or "").strip() for item in element}
    result["types"].sort()
    return result


def object_metadata(path: Path) -> dict:
    root = ET.parse(path).getroot()
    obj = next((e for e in root if local_name(e.tag) in FOLDERS), None)
    if obj is None:
        raise ProfileError("NATIVE_OBJECT_METADATA_REQUIRED")
    properties = first(obj, "Properties")
    name, kind = text(properties, "Name"), local_name(obj.tag)
    if not name:
        raise ProfileError("NATIVE_OBJECT_NAME_REQUIRED")
    fields, sections, values = [], [], []

    def scan(parent: ET.Element | None, section: str | None = None) -> None:
        for item in parent if parent is not None else []:
            item_kind, props = local_name(item.tag), first(item, "Properties")
            item_name = text(props, "Name")
            if item_kind == "TabularSection":
                sections.append(item_name)
                scan(first(item, "ChildObjects"), item_name)
            elif item_kind in {"Attribute", "Dimension", "Resource"}:
                fields.append({
                    "kind": item_kind, "name": item_name, "section": section,
                    "path": f"{section}.{item_name}" if section else item_name,
                    "fillChecking": text(props, "FillChecking"),
                    "use": text(props, "Use"),
                    "choiceFoldersAndItems": text(props, "ChoiceFoldersAndItems"),
                    **type_description(props),
                })
            elif item_kind == "EnumValue":
                values.append(item_name)

    scan(first(obj, "ChildObjects"))
    owners = first(properties, "Owners")
    recorders = first(properties, "Recorders")
    register_records = first(properties, "RegisterRecords")
    return {
        "object": f"{kind}.{name}", "uuid": obj.attrib.get("uuid", ""),
        "hierarchical": text(properties, "Hierarchical"),
        "hierarchyType": text(properties, "HierarchyType"),
        "periodicity": text(properties, "InformationRegisterPeriodicity"),
        "writeMode": text(properties, "WriteMode"),
        "registerType": text(properties, "RegisterType"),
        "owners": sorted((e.text or "").strip() for e in owners.iter() if e is not owners and e.text and e.text.strip()) if owners is not None else [],
        "recorders": sorted((e.text or "").strip() for e in recorders.iter() if e is not recorders and e.text and e.text.strip()) if recorders is not None else [],
        "registerRecords": sorted((e.text or "").strip() for e in register_records.iter() if e is not register_records and e.text and e.text.strip()) if register_records is not None else [],
        "fields": sorted(fields, key=lambda x: (x["path"], x["kind"])),
        "tabularSections": sorted(sections), "enumValues": sorted(values),
    }


def inspect_profile(configuration: Path, profile_key: str, details: Path | None = None) -> dict:
    profile = PROFILES.get(profile_key)
    if profile is None:
        raise ProfileError("UNSUPPORTED_ADAPTER_PROFILE")
    inventory = configuration_metadata(configuration)
    identity = inventory["configuration"]
    if identity["Name"] != profile.configuration_name or identity["Vendor"] != profile.vendor:
        raise ProfileError("ADAPTER_CONFIGURATION_MISMATCH")
    if not identity["Version"].startswith("3.0.") or identity["CompatibilityMode"] != "Version8_3_27":
        raise ProfileError("ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED")
    if profile.reviewed_versions and identity["Version"] not in profile.reviewed_versions:
        raise ProfileError("ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED")
    missing = sorted(set(profile.required_objects) - set(inventory["objects"]))
    if missing:
        raise ProfileError("ADAPTER_REQUIRED_OBJECT_MISSING")
    objects = []
    if details is not None:
        for qualified in profile.required_objects:
            kind, name = qualified.split(".", 1)
            path = details / FOLDERS[kind] / (name + ".xml")
            if not path.is_file():
                raise ProfileError("ADAPTER_DETAILS_INCOMPLETE")
            actual = object_metadata(path)
            if actual["object"] != qualified:
                raise ProfileError("ADAPTER_DETAILS_IDENTITY_MISMATCH")
            objects.append(actual)
    documents = []
    if details is not None:
        # Current XML stores the recorder links on Document.RegisterRecords,
        # rather than on register metadata. Inspect only exported XML files.
        documents = [object_metadata(path) for path in sorted((details / "Documents").glob("*.xml"))]
        for obj in objects:
            if obj["object"].split(".", 1)[0].endswith("Register"):
                obj["recorders"] = sorted(set(obj["recorders"]) | {
                    doc["object"] for doc in documents if obj["object"] in doc["registerRecords"]})
                obj["recorderEvidence"] = "exportedDocumentRegisterRecords"
                obj["recorderExportComplete"] = {d["object"] for d in documents} >= {
                    qualified for qualified in inventory["objects"] if qualified.startswith("Document.")}
    structure = {"profile": profile.key, "configurationName": identity["Name"], "vendor": identity["Vendor"], "objects": sorted(objects, key=lambda x: x["object"])}
    return {
        "profile": profile.key, **inventory,
        "requiredObjects": list(profile.required_objects),
        "nativeObjects": structure["objects"], "detailsVerified": details is not None,
        "structuralFingerprint": digest(structure),
        "nativeAccountingAccepted": False,
        "boundary": "Exported metadata only. No 1C session, business write, license, posting, exchange or native acceptance is implied.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--configuration", type=Path, required=True)
    parser.add_argument("--profile", choices=PROFILES, required=True)
    parser.add_argument("--details", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        report = inspect_profile(args.configuration, args.profile, args.details)
    except ProfileError as error:
        print(json.dumps({"compatible": False, "code": str(error)}))
        return 1
    if args.output.exists():
        raise FileExistsError("Preserve the existing metadata report")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"compatible": True, "profile": report["profile"], "detailsVerified": report["detailsVerified"], "nativeAccountingAccepted": False, "structuralFingerprint": report["structuralFingerprint"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
