"""Generate the one-line vendor query-boundary interception from local exports.

No vendor method body is stored in Git. The exact method hash is checked before
generation, and &ChangeAndValidate independently checks it when 1C applies the
extension. No native process, connector, database or network is used here.
"""
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

DOCUMENT = "АР_АктСнятияПоказанийСчетчика"
DOCUMENT_UUID = "11221a3a-4f4b-4fe6-af09-794d331eb9df"
FUNCTION = "ПолучитьДанныеПоказаний"
FUNCTION_SHA256 = "bcd017b0d373fe6fc496516d76a86bc712ceaec3bb414191f0212af5007a9c9f"
VERSION = "0.4.2"
MARKER = "WH_RentalReadingEndOfDay"
NS = "{http://v8.1c.ru/8.3/MDClasses}"
V8 = "{http://v8.1c.ru/8.1/data/core}"
OLD_LINE = '\tЗапрос.УстановитьПараметр("КонецПериода", ОкончаниеПериода);'


def require(value, code):
    if not value:
        raise ValueError(code)


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def original_method(source):
    source = source.removeprefix("\ufeff").replace("\r\n", "\n")
    matches = list(re.finditer(r"(?m)^Функция " + FUNCTION + r"\([^\n]*\)\n.*?^КонецФункции", source, re.S))
    require(len(matches) == 1, "EXACT_VENDOR_READING_METHOD_REQUIRED")
    method = matches[0].group()
    require(digest(method) == FUNCTION_SHA256, "VENDOR_READING_METHOD_CHANGED")
    require(method.count(OLD_LINE) == 1, "ONE_VENDOR_PERIOD_PARAMETER_REQUIRED")
    return method


def controlled_original(patched):
    """Recover the platform-controlled body, excluding only our inserted code."""
    result, state = [], None
    for line in patched.splitlines():
        token = line.strip()
        if token in {"#Удаление", "#Вставка"}:
            require(state is None, "NO_NESTED_VENDOR_PATCH_DIRECTIVES")
            state = token
        elif token in {"#КонецУдаления", "#КонецВставки"}:
            require(state == {"#КонецУдаления": "#Удаление", "#КонецВставки": "#Вставка"}[token], "BALANCED_VENDOR_PATCH_DIRECTIVES_REQUIRED")
            state = None
        elif state != "#Вставка":
            result.append(line)
    require(state is None, "BALANCED_VENDOR_PATCH_DIRECTIVES_REQUIRED")
    return "\n".join(result)


@dataclass(frozen=True)
class BoundaryPatch:
    method: str
    delta: str
    xml_sha256: str

    def object_module(self):
        patched = self.method.replace(OLD_LINE, self.delta.rstrip("\n"))
        require(controlled_original(patched) == self.method, "VENDOR_UNCHANGED_BODY_REQUIRED")
        patched = patched.replace("Функция " + FUNCTION + "(", "Функция WH_" + FUNCTION + "(", 1)
        return '#Если Сервер Или ВнешнееСоединение Тогда\n&ИзменениеИКонтроль("' + FUNCTION + '")\n' + patched + '\n#КонецЕсли\n'

    def common_module(self, source):
        # Change only this constructor. Common meters and ordinary UI do not
        # acquire the opt-in marker. No native dates/rows/records are changed.
        start = source.index("Procedure StoreRentalReading(")
        end = source.index("EndProcedure", start)
        body = source[start:end]
        old = "    Doc.ЗаполнитьСтрокиПоказания();"
        require(body.count(old) == 1 and MARKER not in source, "EXACT_INDIVIDUAL_VENDOR_FILL_REQUIRED")
        replacement = '\n'.join([
            '    Doc["ДополнительныеСвойства"].Insert("' + MARKER + '", True);',
            "    Try", "    " + old, "    Except",
            '        Doc["ДополнительныеСвойства"].Delete("' + MARKER + '");',
            "        Raise;", "    EndTry;",
            '    Doc["ДополнительныеСвойства"].Delete("' + MARKER + '");',
        ])
        result = source[:start] + body.replace(old, replacement) + source[end:]
        version = 'New Structure("adapterVersion,schemaVersion,autoExport", "0.4.1", 1, True)'
        require(result.count(version) == 1, "EXACT_041_ADAPTER_VERSION_REQUIRED")
        return result.replace(version, version.replace('"0.4.1"', '"0.4.2"'), 1)

    def document_xml(self, header, uid):
        # Adopt the object/module only: no attributes, types, tables, rights,
        # forms, sequences or accounting registers are added or modified.
        generated = ''.join(
            '<xr:GeneratedType name="Document' + kind + '.' + DOCUMENT + '" category="' + category + '">'
            '<xr:TypeId>' + uid('RentalBoundary.' + kind + '.type') + '</xr:TypeId>'
            '<xr:ValueId>' + uid('RentalBoundary.' + kind + '.value') + '</xr:ValueId></xr:GeneratedType>'
            for kind, category in [('Object', 'Object'), ('Ref', 'Ref'), ('Selection', 'Selection'), ('List', 'List'), ('Manager', 'Manager')]
        )
        return (header + '<Document uuid="' + uid('RentalBoundary.Document') + '"><InternalInfo>' + generated + '</InternalInfo><Properties>'
                '<ObjectBelonging>Adopted</ObjectBelonging><Name>' + DOCUMENT + '</Name><Comment/>'
                '<ExtendedConfigurationObject>' + DOCUMENT_UUID + '</ExtendedConfigurationObject>'
                '</Properties><ChildObjects/></Document></MetaDataObject>')

    def proof(self):
        return {"profile": "rentestate30", "adapterVersion": VERSION,
                "borrowedDocument": DOCUMENT, "borrowedDocumentUuid": DOCUMENT_UUID,
                "vendorMethod": FUNCTION, "vendorMethodSha256": FUNCTION_SHA256,
                "vendorDocumentXmlSha256": self.xml_sha256, "patchSha256": digest(self.delta),
                "marker": MARKER, "adoptedAttributes": 0, "nativeProcessesStarted": 0}


def prepare(metadata_root, delta_file):
    root = Path(metadata_root)
    xml_file = root / "Documents" / (DOCUMENT + ".xml")
    module_file = root / "Documents" / DOCUMENT / "Ext/ObjectModule.bsl"
    document = ET.fromstring(xml_file.read_text(encoding="utf-8-sig")).find(NS + "Document")
    require(document is not None and document.get("uuid") == DOCUMENT_UUID, "EXACT_VENDOR_DOCUMENT_UUID_REQUIRED")
    require(document.findtext(NS + "Properties/" + NS + "Name") == DOCUMENT, "EXACT_VENDOR_DOCUMENT_NAME_REQUIRED")
    attributes = document.findall(NS + "ChildObjects/" + NS + "Attribute")
    for name in ["НачалоПериода", "ОкончаниеПериода"]:
        matches = [a for a in attributes if a.findtext(NS + "Properties/" + NS + "Name") == name]
        require(len(matches) == 1 and matches[0].findtext(NS + "Properties/" + NS + "Type/" + V8 + "DateQualifiers/" + V8 + "DateFractions") == "Date", "EXACT_VENDOR_DATE_ONLY_PERIOD_REQUIRED")
    method = original_method(module_file.read_text(encoding="utf-8-sig"))
    delta = Path(delta_file).read_text(encoding="utf-8-sig").replace("\r\n", "\n")
    patch = BoundaryPatch(method, delta, hashlib.sha256(xml_file.read_bytes()).hexdigest())
    patch.object_module()  # reject malformed deltas before any files are generated
    return patch
