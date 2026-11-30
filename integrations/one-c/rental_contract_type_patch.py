"""Opt-in rental0.4.6 source contract type. File-only; no native processes."""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET

VERSION = "0.4.6"
CATALOG = "ДоговорыКонтрагентов"
ENUM = "ВидыДоговоровКонтрагентов"
ATTRIBUTE_UUID = "c4d6d450-2488-4143-ae8f-1c6749c25d22"
CATALOG_SHA256 = "e519109053a9aaf90239bb7a2a7256318e9fa027083915801b9eef87bbfcc8f3"
ENUM_SHA256 = "22e2cc3036b5f1b96e0d7e8b81239896a848f1098067fee7327546e6baf5bf49"
LEASE_SHA256 = "df2d06cd90a90369d713e59832e0bf82599485f946df572c3fb0200664cf88fa"
PATCH_SHA256 = "b9afa16f82b30148d174eda91dfb185e90a9af228fce5bbed8a2036747e2895d"
ADAPTER045 = 'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.5", 1, True)'
NS = {"m": "http://v8.1c.ru/8.3/MDClasses", "v8": "http://v8.1c.ru/8.1/data/core"}


def require(value, code):
    if not value:
        raise ValueError(code)


def digest(value):
    return hashlib.sha256(value).hexdigest()


@dataclass(frozen=True)
class ContractTypePatch:
    patch: str

    def common_module(self, source):
        functions = re.findall(r"(?ms)^Function RentalLeaseData\([^\n]*\)\n.*?^EndFunction", source)
        require(len(functions) == 1 and digest(functions[0].encode()) == LEASE_SHA256,
                "EXACT_REVIEWED_RENTAL_LEASE_FUNCTION_REQUIRED")
        require(source.count(ADAPTER045) == 1 and "Function RentalContractType(" not in source,
                "UNPATCHED_REVIEWED_045_PROFILE_REQUIRED")
        old = functions[0]
        require(old.count("    Return New Structure(") == 1, "EXACT_LEASE_RETURN_REQUIRED")
        changed = old.replace("    Return New Structure(", "    Data = New Structure(", 1)
        changed = changed.replace("\nEndFunction", '\n    Data.Insert("contractType", RentalContractType(Contract));\n    Return Data;\nEndFunction', 1)
        return source.replace(old, changed, 1).replace(ADAPTER045, ADAPTER045.replace("0.4.5", VERSION), 1) + "\n" + self.patch.rstrip("\n") + "\n"

    def proof(self):
        return {"adapterVersion": VERSION, "feature": "native_contract_type", "catalogSha256": CATALOG_SHA256,
                "enumSha256": ENUM_SHA256, "patchSha256": PATCH_SHA256, "nativeField": "ВидДоговора",
                "refType": "EnumRef." + ENUM, "nameInference": False, "nativeProcessesStarted": 0,
                "nativeBusinessWrites": 0}


def prepare(metadata_root, patch_file=None):
    root = Path(metadata_root)
    catalog_raw = (root / "Catalogs" / (CATALOG + ".xml")).read_bytes()
    enum_raw = (root / "Enums" / (ENUM + ".xml")).read_bytes()
    require(digest(catalog_raw) == CATALOG_SHA256 and digest(enum_raw) == ENUM_SHA256,
            "EXACT_NATIVE_CONTRACT_TYPE_METADATA_REQUIRED")
    catalog = ET.fromstring(catalog_raw).find("m:Catalog", NS)
    enum = ET.fromstring(enum_raw).find("m:Enum", NS)
    attributes = catalog.findall("m:ChildObjects/m:Attribute", NS) if catalog is not None else []
    attrs = [a for a in attributes if a.findtext("m:Properties/m:Name", namespaces=NS) == "ВидДоговора"]
    require(catalog is not None and catalog.findtext("m:Properties/m:Name", namespaces=NS) == CATALOG and
            len(attrs) == 1 and attrs[0].get("uuid") == ATTRIBUTE_UUID and
            attrs[0].findtext("m:Properties/m:Type/v8:Type", namespaces=NS) == "cfg:EnumRef." + ENUM and
            enum is not None and enum.findtext("m:Properties/m:Name", namespaces=NS) == ENUM,
            "EXACT_NATIVE_CONTRACT_TYPE_ENUM_ABI_REQUIRED")
    file = Path(patch_file) if patch_file is not None else Path(__file__).with_name("src") / "RentalContractType.patch.bsl"
    patch = file.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
    require(digest(patch.encode()) == PATCH_SHA256, "REVIEWED_CONTRACT_TYPE_PATCH_CHANGED")
    return ContractTypePatch(patch)
