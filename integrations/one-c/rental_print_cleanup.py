"""Opt-in rental 0.4.3: use the inspected BSP print cleanup before PDF export.

Only this generator reads the local vendor export. No vendor module/layout is
copied into the extension, and no native process, database or network is used.
"""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET

VERSION = "0.4.3"
MODULE = "УправлениеПечатью"
MODULE_UUID = "9c267aa6-5f23-49f6-868a-3324ef2845ff"
MODULE_SHA256 = "fd512456e78659e74e4dbd63c36f0002ce32a82c5c5c0bbce6d155379bc1d6d4"
XML_SHA256 = "514fe3825e3a34f8519b9e3f0c6380b664e372b894b216aec0549848521cc20c"
PROCEDURE = "УбратьПодписьИПечать"
SIGNATURE = "Процедура УбратьПодписьИПечать(ТабличныйДокумент, СкрыватьПодписиИПечати = Ложь) Экспорт"
PROCEDURE_SHA256 = "aa0d019c8daebd1610325888af43c3ab3beb596a2ffc8f22359e859a23b1bb96"
PRINT_BINARY_SHA256 = "bc7a2d42d1dab86cd273e9da3196f523c6b76572fd9910e2d9ef12233c5d0013"
FINGERPRINT_SHA256 = "82d66e14fa7bb53e3aa239415e8c6be26b62d2a34aadb8e406357c8f66f09ae9"
TYPECHECK = '    If TypeOf(Spreadsheet) <> Type("SpreadsheetDocument") Then Raise "NATIVE_PRINT_SPREADSHEET_REQUIRED"; EndIf;'
CLEANUP = "    УправлениеПечатью.УбратьПодписьИПечать(Spreadsheet);"
CONTRACT = '    Data = New Structure("kind,nativeId,layout,configuration,printContract", Kind, DocumentId, Scope.spec.layout, Metadata.Version, 1);'
ADAPTER = 'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.2", 1, True)'
NS = "{http://v8.1c.ru/8.3/MDClasses}"


def require(value, code):
    if not value:
        raise ValueError(code)


def normalized(text):
    return text.removeprefix("\ufeff").replace("\r\n", "\n")


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def vendor_procedure(source):
    matches = list(re.finditer(r"(?m)^" + re.escape(SIGNATURE) + r"\n.*?^КонецПроцедуры", normalized(source), re.S))
    require(len(matches) == 1, "EXACT_BSP_PRINT_CLEANUP_ABI_REQUIRED")
    result = matches[0].group()
    require(digest(result) == PROCEDURE_SHA256, "BSP_PRINT_CLEANUP_PROCEDURE_CHANGED")
    return result


def function(source, name, expected_hash):
    matches = list(re.finditer(r"(?m)^Function " + name + r"\([^\n]*\)\n.*?^EndFunction", source, re.S))
    require(len(matches) == 1 and digest(matches[0].group()) == expected_hash, "EXACT_REVIEWED_NATIVE_PRINT_FUNCTION_REQUIRED")
    return matches[0]


@dataclass(frozen=True)
class PrintCleanup:
    module_sha256: str
    xml_sha256: str
    procedure_sha256: str

    def common_module(self, source):
        binary = function(source, "NativePrintBinary", PRINT_BINARY_SHA256)
        fingerprint = function(source, "NativePrintFingerprint", FINGERPRINT_SHA256)
        require(source.count(TYPECHECK) == 1 and source.count(CONTRACT) == 1 and source.count(ADAPTER) == 1 and CLEANUP not in source, "EXACT_042_PRINT_SOURCE_REQUIRED")
        # Default False clears image/line while preserving vendor geometry.
        # Vendor rendering, PDF conversion, hashes, ACL and cache remain intact.
        changed_binary = binary.group().replace(TYPECHECK, TYPECHECK + "\n" + CLEANUP)
        changed_fingerprint = fingerprint.group().replace(CONTRACT, CONTRACT[:-3] + "2);")
        result = source.replace(binary.group(), changed_binary, 1).replace(fingerprint.group(), changed_fingerprint, 1)
        return result.replace(ADAPTER, ADAPTER.replace('"0.4.2"', '"0.4.3"'), 1)

    def proof(self):
        return {"profile": "rentestate30", "adapterVersion": VERSION,
                "requiredReadingBoundaryVersion": "0.4.2", "printContract": 2,
                "bspModule": MODULE, "bspModuleUuid": MODULE_UUID,
                "bspModuleSha256": self.module_sha256, "bspXmlSha256": self.xml_sha256,
                "bspProcedure": PROCEDURE, "bspProcedureSha256": self.procedure_sha256,
                "hideDrawings": False, "vendorObjectsModified": 0,
                "nativeProcessesStarted": 0}


def prepare(metadata_root):
    root = Path(metadata_root) / "CommonModules"
    xml_bytes = (root / (MODULE + ".xml")).read_bytes()
    module_bytes = (root / MODULE / "Ext/Module.bsl").read_bytes()
    xml_hash, module_hash = hashlib.sha256(xml_bytes).hexdigest(), hashlib.sha256(module_bytes).hexdigest()
    require(xml_hash == XML_SHA256, "EXACT_BSP_PRINT_MODULE_XML_REQUIRED")
    require(module_hash == MODULE_SHA256, "EXACT_BSP_PRINT_MODULE_SOURCE_REQUIRED")
    module = ET.fromstring(xml_bytes.decode("utf-8-sig")).find(NS + "CommonModule")
    require(module is not None and module.get("uuid") == MODULE_UUID and module.findtext(NS + "Properties/" + NS + "Name") == MODULE, "EXACT_BSP_PRINT_MODULE_REQUIRED")
    for flag in ["Server", "ExternalConnection"]:
        require(module.findtext(NS + "Properties/" + NS + flag) == "true", "BSP_PRINT_CLEANUP_CONTEXT_REQUIRED")
    procedure = vendor_procedure(module_bytes.decode("utf-8-sig"))
    return PrintCleanup(module_hash, xml_hash, digest(procedure))
