"""Opt-in rental0.4.5: copy the measured service's physical unit, no inference.

File-only generator. Frozen041--044 profiles and base BSL remain unchanged.
"""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET

VERSION = "0.4.5"
CATALOG = "Номенклатура"
ATTRIBUTE = "ЕдиницаИзмерения"
ATTRIBUTE_UUID = "e78d9154-2725-4305-80f5-f51e13ac3c5a"
CATALOG_SHA256 = "11f9504e53460475db730f8daa890cc4775166752391beb6e219110a48b7fc24"
METER_FUNCTION_SHA256 = "2ac5f07d05dc376486e859e600d5685eeef9cb84b25186bff82c1a6fe827493c"
PATCH_SHA256 = "0b8ebb45357bbbd63c80c96fe6861972c4b13bb0e59738ceecfa5261e37ab60a"
ADAPTER044 = 'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.4", 1, True)'
PRECISION = '    Data.Insert("decimalPlaces", RentalReadingDecimalPlaces());'
INSERT_COMMON = '        Data.Insert("measurementUnit", RentalMeterMeasurementUnit(NativeReference("Номенклатура", Item.serviceId, True)));'
INSERT_INDIVIDUAL = '    Data.Insert("measurementUnit", RentalMeterMeasurementUnit(Service));'
NS = {"m": "http://v8.1c.ru/8.3/MDClasses", "v8": "http://v8.1c.ru/8.1/data/core"}


def require(value, code):
    if not value:
        raise ValueError(code)


def normalized(text):
    return text.removeprefix("\ufeff").replace("\r\n", "\n")


def digest(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class MeterUnitPatch:
    patch: str

    def common_module(self, source):
        functions = re.findall(r"(?ms)^Function RentalMeterData\([^\n]*\)\n.*?^EndFunction", source)
        require(len(functions) == 1 and digest(functions[0].encode()) == METER_FUNCTION_SHA256,
                "EXACT_REVIEWED_RENTAL_METER_FUNCTION_REQUIRED")
        require(source.count(ADAPTER044) == 1 and "Function RentalMeterMeasurementUnit(" not in source,
                "UNPATCHED_REVIEWED_044_PROFILE_REQUIRED")
        old = functions[0]
        require(old.count(PRECISION) == 2, "EXACT_TWO_RENTAL_METER_BRANCHES_REQUIRED")
        changed = old.replace("    " + PRECISION, "    " + PRECISION + "\n" + INSERT_COMMON, 1)
        # The individual branch already resolved the exact native service.
        changed = changed.replace("\n" + PRECISION + "\n", "\n" + PRECISION + "\n" + INSERT_INDIVIDUAL + "\n", 1)
        require(changed.replace("\n" + INSERT_COMMON, "", 1).replace("\n" + INSERT_INDIVIDUAL, "", 1) == old,
                "ONLY_PHYSICAL_UNIT_PROJECTION_MAY_CHANGE")
        result = source.replace(old, changed, 1).replace(ADAPTER044, ADAPTER044.replace("0.4.4", VERSION), 1)
        return result + "\n" + self.patch.rstrip("\n") + "\n"

    def proof(self):
        return {"profile": "rentestate30", "adapterVersion": VERSION,
                "feature": "native_service_measurement_unit", "catalogSha256": CATALOG_SHA256,
                "nativeAttribute": ATTRIBUTE, "nativeAttributeUuid": ATTRIBUTE_UUID,
                "patchSha256": PATCH_SHA256, "nativeProcessesStarted": 0,
                "unitInference": False, "unitConversion": False, "nativeBusinessWrites": 0}


def prepare(metadata_root, patch_file=None):
    file = Path(metadata_root) / "Catalogs" / (CATALOG + ".xml")
    raw = file.read_bytes()
    require(digest(raw) == CATALOG_SHA256, "EXACT_NATIVE_MEASUREMENT_UNIT_METADATA_REQUIRED")
    catalog = ET.fromstring(raw.decode("utf-8-sig")).find("m:Catalog", NS)
    require(catalog is not None and catalog.findtext("m:Properties/m:Name", namespaces=NS) == CATALOG,
            "EXACT_NATIVE_SERVICE_CATALOG_REQUIRED")
    attributes = [a for a in catalog.findall("m:ChildObjects/m:Attribute", NS)
                  if a.findtext("m:Properties/m:Name", namespaces=NS) == ATTRIBUTE]
    require(len(attributes) == 1 and attributes[0].get("uuid") == ATTRIBUTE_UUID and
            attributes[0].findtext("m:Properties/m:Type/v8:Type", namespaces=NS) == "cfg:CatalogRef.КлассификаторЕдиницИзмерения",
            "EXACT_NATIVE_MEASUREMENT_UNIT_REFERENCE_ABI_REQUIRED")
    source = Path(patch_file) if patch_file is not None else Path(__file__).with_name("src") / "RentalMeterUnit.patch.bsl"
    patch = normalized(source.read_text(encoding="utf-8-sig"))
    require(digest(patch.encode()) == PATCH_SHA256, "REVIEWED_METER_UNIT_PATCH_CHANGED")
    return MeterUnitPatch(patch)
