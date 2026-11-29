"""Regress actual copied-base constructor findings without opening 1C."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ConstructorTests(unittest.TestCase):
    def test_required_list_document_uses_reserved_identity_before_first_write(self):
        text = (ROOT / "integrations/one-c/src/RentalMeters.bsl").read_text("utf-8")
        body = text.split("Function RegisterRentalMeter(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('AgreementReference = Documents["АР_ДополнительноеСоглашение"].GetRef(New UUID)', body)
        self.assertIn("Agreement.SetNewObjectRef(AgreementReference)", body)
        self.assertIn('List["Документ"] = AgreementReference', body)
        self.assertNotIn('List["Документ"] = Agreement.Ref', body)
        self.assertLess(body.index('List["Документ"] = AgreementReference'), body.index("List.CheckFilling()"))
        self.assertLess(body.index("List.CheckFilling()"), body.index("Agreement.Write(DocumentWriteMode.Posting)"))
        self.assertNotIn("DocumentWriteMode.Write", body)

    def test_both_native_reading_paths_apply_vendor_fill_before_explicit_fields(self):
        for filename, procedure in [("RentEstate.bsl", "StoreRentalReading"), ("RentalCommonMeters.bsl", "StoreRentalCommonReading")]:
            text = (ROOT / "integrations/one-c/src" / filename).read_text("utf-8")
            body = text.split("Procedure " + procedure + "(", 1)[1].split("EndProcedure", 1)[0]
            self.assertLess(body.index("Doc.Fill(New Structure("), body.index("Doc.Date ="))
            self.assertLess(body.index("Doc.Fill(New Structure("), body.index("Doc.CheckFilling()"))
            self.assertIn('If Not Doc.CheckFilling() Then Raise "NATIVE_READING_DOCUMENT_REJECTED"', body)
            self.assertNotRegex(body, r"(?m)^\s*[^/\n]*DataExchange\.Load\s*=")


if __name__ == "__main__":
    unittest.main()
