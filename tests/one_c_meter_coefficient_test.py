"""Contract coverage of the inspected native coefficient projection; no COM."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations/one-c"))
from wirehouse_bridge import Native, BridgeError


class CoefficientTests(unittest.TestCase):
    def test_native_projection_reads_effective_physical_membership_not_a_supplemental_default(self):
        text = (ROOT / "integrations/one-c/src/RentalMeters.bsl").read_text("utf8")
        method = text.split("Function RentalMeterCoefficient(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn(".SliceLast(&At, Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service)", method)
        self.assertIn("L.КоэффициентОтнесенияСчетчика, S.КоэффициентОтнесенияСчетчика", method)
        self.assertIn("S.Счетчик = &Meter OR L.Счетчик = &Meter", method)
        self.assertIn('If Rows.Next() Then Raise "NATIVE_METER_MEMBERSHIP_AMBIGUOUS"', method)
        self.assertIn("If Coefficient = 0 Then Coefficient = 1", method)
        self.assertIn("Coefficient <= 0 Or Coefficient > 1000000", method)
        projection = (ROOT / "integrations/one-c/src/RentEstate.bsl").read_text("utf8").split("Function RentalMeterData(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn("RentalMeterCoefficient(Contract.Ref, Unit.Ref, Service.Ref, Native.Ref, CurrentDate())", projection)
        self.assertIn('If Item.scope = "individual" Then Data.Insert("coefficient",', projection)
        for unavailable in ["digits", "commissionedOn", "maxConsumption"]:
            self.assertNotIn(unavailable, projection)
        self.assertIn('Data.Insert("decimalPlaces", RentalReadingDecimalPlaces())', projection)
        readback = (ROOT / "integrations/one-c/src/RentEstate.bsl").read_text("utf8").split("Function GetNativeReading(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('Line["КоэффициентОтнесенияСчетчика"] = 0, 1,', readback)
        self.assertIn('Movements.registerRows, Coefficient, Movements.consumption, Movements.amount, RentalQuantityDecimalPlaces()', readback)

    def test_exact_native_error_codes_surface_without_exposing_raw_com_details(self):
        class Module:
            def __init__(self, code): self.code = code
            def Read(self): raise RuntimeError("private COM detail; " + self.code)
        native = object.__new__(Native)
        for code in ["NATIVE_METER_MEMBERSHIP_AMBIGUOUS", "NATIVE_METER_COEFFICIENT_UNSUPPORTED"]:
            native.module = Module(code)
            with self.assertRaisesRegex(BridgeError, "^" + code + "$"):
                native.call("Read")


if __name__ == "__main__": unittest.main()
