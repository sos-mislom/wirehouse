"""Pure metadata compatibility checks. These tests never load COM or an infobase."""
from pathlib import Path
import sys
import tempfile
import unittest
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
from adapter_profiles import FOLDERS, PROFILES, ProfileError, inspect_profile, object_metadata


class MetadataProfileTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def configuration(self, key="rentestate30", *, omit=None, vendor=None, mode="Version8_3_27"):
        profile = PROFILES[key]
        objects = "".join(f"<{kind}>{escape(name)}</{kind}>" for kind, name in
                          (item.split(".", 1) for item in profile.required_objects if item != omit))
        path = self.root / "Configuration.xml"
        path.write_text(f'''<MetaDataObject xmlns="urn:metadata"><Configuration uuid="native-config">
          <Properties><Name>{profile.configuration_name}</Name><Vendor>{escape(vendor or profile.vendor)}</Vendor>
          <Version>3.0.211.21/3.3.3.354</Version><CompatibilityMode>{mode}</CompatibilityMode></Properties>
          <ChildObjects>{objects}</ChildObjects></Configuration></MetaDataObject>''', encoding="utf-8")
        return path

    def details(self):
        for qualified in PROFILES["rentestate30"].required_objects:
            kind, name = qualified.split(".", 1)
            path = self.root / FOLDERS[kind] / (name + ".xml")
            path.parent.mkdir(exist_ok=True)
            path.write_text(f'''<MetaDataObject xmlns="urn:metadata"><{kind} uuid="stable-{name}">
              <Properties><Name>{name}</Name></Properties><ChildObjects/></{kind}></MetaDataObject>''', encoding="utf-8")

    def test_explicit_rental_profile_preserves_actual_identity_and_acceptance_boundary(self):
        report = inspect_profile(self.configuration(), "rentestate30")
        self.assertEqual(report["configuration"]["Name"], "АрендаИУправлениеНедвижимостью")
        self.assertFalse(report["detailsVerified"])
        self.assertFalse(report["nativeAccountingAccepted"])

    def test_bp_is_not_silently_selected_for_rental(self):
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_CONFIGURATION_MISMATCH$"):
            inspect_profile(self.configuration(), "bp30")

    def test_unknown_profile_and_vendor_fail_closed(self):
        with self.assertRaisesRegex(ProfileError, "^UNSUPPORTED_ADAPTER_PROFILE$"):
            inspect_profile(self.configuration(), "guess")
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_CONFIGURATION_MISMATCH$"):
            inspect_profile(self.configuration(vendor="Unverified fork"), "rentestate30")

    def test_missing_native_meter_object_does_not_fall_back_to_bp_or_shadow_catalog(self):
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_REQUIRED_OBJECT_MISSING$"):
            inspect_profile(self.configuration(omit="Catalog.АР_Счетчики"), "rentestate30")

    def test_unsupported_compatibility_and_incomplete_detail_export_are_rejected(self):
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED$"):
            inspect_profile(self.configuration(mode="Version8_3_10"), "rentestate30")
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_DETAILS_INCOMPLETE$"):
            inspect_profile(self.configuration(), "rentestate30", self.root)

    def test_new_vendor_release_requires_review_and_is_not_implicitly_supported(self):
        path = self.configuration()
        path.write_text(path.read_text(encoding="utf-8").replace("3.0.211.21/3.3.3.354", "3.0.999.1/3.3.999.1"), encoding="utf-8")
        with self.assertRaisesRegex(ProfileError, "^ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED$"):
            inspect_profile(path, "rentestate30")

    def test_current_document_registerrecords_are_resolved_in_reverse(self):
        config = self.configuration()
        self.details()
        document = next(q for q in PROFILES["rentestate30"].required_objects if q.startswith("Document."))
        register = next(q for q in PROFILES["rentestate30"].required_objects if q.startswith("AccumulationRegister."))
        target = self.root / "Documents" / (document.split(".", 1)[1] + ".xml")
        target.write_text(target.read_text(encoding="utf-8").replace("</Properties>", f"<RegisterRecords><Item>{register}</Item></RegisterRecords></Properties>"), encoding="utf-8")
        report = inspect_profile(config, "rentestate30", self.root)
        observed = next(obj for obj in report["nativeObjects"] if obj["object"] == register)
        self.assertEqual(observed["recorders"], [document])
        self.assertTrue(observed["recorderExportComplete"])

    def test_nested_section_fields_and_reference_types_keep_their_ownership(self):
        path = self.root / "native.xml"
        path.write_text('''<MetaDataObject xmlns="urn:metadata" xmlns:xr="urn:refs" xmlns:v8="urn:types">
          <Catalog uuid="actual-meter"><Properties><Name>АР_Счетчики</Name><Hierarchical>true</Hierarchical>
            <HierarchyType>HierarchyFoldersAndItems</HierarchyType><Owners><xr:Item>Catalog.АР_ОбъектыАренды</xr:Item></Owners>
          </Properties><ChildObjects>
            <Attribute><Properties><Name>Количество</Name><Type><v8:Type>xs:decimal</v8:Type>
              <v8:NumberQualifiers><v8:Digits>15</v8:Digits><v8:FractionDigits>3</v8:FractionDigits></v8:NumberQualifiers></Type></Properties></Attribute>
            <TabularSection><Properties><Name>Показания</Name></Properties><ChildObjects>
              <Attribute><Properties><Name>Количество</Name><Type><v8:Type>xs:decimal</v8:Type></Type></Properties></Attribute>
              <Attribute><Properties><Name>Объект</Name><Type><v8:Type>cfg:CatalogRef.АР_ОбъектыАренды</v8:Type></Type></Properties></Attribute>
            </ChildObjects></TabularSection>
          </ChildObjects></Catalog></MetaDataObject>''', encoding="utf-8")
        report = object_metadata(path)
        self.assertEqual(report["owners"], ["Catalog.АР_ОбъектыАренды"])
        self.assertEqual({field["path"] for field in report["fields"]}, {"Количество", "Показания.Количество", "Показания.Объект"})
        fields = {field["path"]: field for field in report["fields"]}
        self.assertEqual(fields["Количество"]["NumberQualifiers"], {"Digits": "15", "FractionDigits": "3"})
        self.assertEqual(fields["Показания.Объект"]["types"], ["cfg:CatalogRef.АР_ОбъектыАренды"])

    def test_accumulation_dimensions_resources_and_recorders_are_not_omitted(self):
        path = self.root / "register.xml"
        path.write_text('''<MetaDataObject xmlns="urn:metadata" xmlns:xr="urn:refs"><AccumulationRegister uuid="r">
          <Properties><Name>АР_ВзаиморасчетыПоАренде</Name><RegisterType>Balance</RegisterType>
            <Recorders><xr:Item>Document.АР_НачислениеАренднойПлаты</xr:Item></Recorders></Properties>
          <ChildObjects><Dimension><Properties><Name>Договор</Name></Properties></Dimension>
            <Resource><Properties><Name>Сумма</Name></Properties></Resource></ChildObjects>
          </AccumulationRegister></MetaDataObject>''', encoding="utf-8")
        report = object_metadata(path)
        self.assertEqual(report["registerType"], "Balance")
        self.assertEqual(report["recorders"], ["Document.АР_НачислениеАренднойПлаты"])
        self.assertEqual({field["kind"] for field in report["fields"]}, {"Dimension", "Resource"})

    def test_structural_fingerprint_changes_when_native_shape_changes(self):
        config = self.configuration()
        self.details()
        first = inspect_profile(config, "rentestate30", self.root)
        repeated = inspect_profile(config, "rentestate30", self.root)
        self.assertEqual(first["structuralFingerprint"], repeated["structuralFingerprint"])
        target = self.root / "Catalogs/АР_Счетчики.xml"
        target.write_text(target.read_text(encoding="utf-8").replace("<ChildObjects/>", "<ChildObjects><Attribute><Properties><Name>НовыйРеквизит</Name></Properties></Attribute></ChildObjects>"), encoding="utf-8")
        changed = inspect_profile(config, "rentestate30", self.root)
        self.assertNotEqual(first["structuralFingerprint"], changed["structuralFingerprint"])
        self.assertFalse(changed["nativeAccountingAccepted"])


if __name__ == "__main__":
    unittest.main()
