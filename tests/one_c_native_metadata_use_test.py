"""A catalog field's existence alone does not make it usable on a folder."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("native_xml_use", ROOT / "scripts/rental-demo/inspect-native.py")
inspector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inspector)


class NativeMetadataUseTests(unittest.TestCase):
    def test_folder_cannot_use_item_area_while_root_item_can(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "Catalogs").mkdir()
            (root / "Catalogs/Native.xml").write_text('''<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses"><Catalog><Properties><Name>Native</Name></Properties><ChildObjects><Attribute><Properties><Name>Area</Name><Use>ForItem</Use></Properties></Attribute><Attribute><Properties><Name>GroupTag</Name><Use>ForFolder</Use></Properties></Attribute></ChildObjects></Catalog></MetaDataObject>''', encoding="utf-8")
            row = {"metadata": "Catalog.Native", "method": "CreateFolder", "fields": {"Area": 20}}
            result = inspector.inspect(root, {"rows": [row]})
            self.assertEqual(result["problems"], ["FOLDER_ITEM_ONLY_FIELD:Catalog.Native.Area"])
            self.assertFalse(result["executionAllowed"])
            row["method"] = "CreateItem"
            self.assertTrue(inspector.inspect(root, {"rows": [row]})["fieldNamesVerified"])
            row["fields"] = {"GroupTag": "x"}
            self.assertEqual(inspector.inspect(root, {"rows": [row]})["problems"], ["ITEM_FOLDER_ONLY_FIELD:Catalog.Native.GroupTag"])


if __name__ == "__main__":
    unittest.main()
