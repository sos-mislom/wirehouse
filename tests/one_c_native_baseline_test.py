"""Native catalog proof/precision boundary. Runtime acceptance is separate."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "integrations/one-c/src"
sys.path.insert(0, str(ROOT / "integrations/one-c"))
from wirehouse_bridge import Native, BridgeError


class BaselineTests(unittest.TestCase):
    def test_native_projection_only_adds_confirmed_fact_when_a_posted_document_exists(self):
        projection = (SRC / "RentEstate.bsl").read_text("utf-8").split("Function RentalMeterData(", 1)[1].split("EndFunction", 1)[0]
        self.assertEqual(projection.count('If Confirmed <> Undefined Then Data.Insert("confirmedReading", Confirmed)'), 2)
        self.assertIn("RentalConfirmedReading(Item, Settings, Contract)", projection)
        text = (SRC / "RentalConfirmedReadings.bsl").read_text("utf-8")
        self.assertIn("If Not Rows.Next() Then Return Undefined", text)
        self.assertIn("Not Doc.Posted Or Doc.DeletionMark", text)
        self.assertIn('New Structure("period,value,documentId"', text)
        self.assertNotIn("initialValue", text)
        self.assertNotIn('Record("WH_Readings"', text)
        self.assertNotIn(".Write(", text)

    def test_latest_period_scan_cannot_hide_conflicting_common_or_individual_acts(self):
        text = (SRC / "RentalConfirmedReadings.bsl").read_text("utf-8")
        self.assertIn("RentalLatestReading(Contract.Ref, MeterRef, True)", text)
        self.assertIn("SELECT DISTINCT TOP 10001", text)
        self.assertIn("If Rows.PeriodEnd <> LatestPeriodEnd Then Break", text)
        self.assertIn("CandidateCount > 10000", text)
        self.assertIn('Result.value <> Candidate.value Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"', text)
        self.assertIn('ReadingValue <> ObservedValue Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"', text)
        self.assertIn('Item.scope = "common" Or Line["Счетчик"] = MeterRef', text)
        for required in ["Settings.organizationId", "RentalReadingContract(Doc, Line)", "Lease.unitExternalId <> UnitId", "Unit.propertyExternalId <> Device.propertyExternalId", 'NativeId(Line["Услуга"]) <> Device.serviceId']:
            self.assertIn(required, text)

    def test_vendor_individual_header_and_common_row_analytics_are_distinct(self):
        text = (SRC / "RentalPrecision.bsl").read_text("utf-8")
        resolver = text.split("Function RentalReadingContract(", 1)[1].split("EndFunction", 1)[0]
        individual, common = resolver.split("ElsIf Mode = 0 Then", 1)
        self.assertIn('Contract = Doc["ДоговорКонтрагента"]', individual)
        self.assertIn('Doc["Контрагент"] <> Contract.Owner', individual)
        self.assertIn('Not Line["ДоговорКонтрагента"].IsEmpty()', individual)
        self.assertIn('Not Line["Контрагент"].IsEmpty()', individual)
        self.assertIn('Contract = Line["ДоговорКонтрагента"]', common)
        self.assertIn('Line["Контрагент"] <> Contract.Owner', common)
        self.assertIn('Contract["Организация"] <> Doc["Организация"]', resolver)
        self.assertNotIn(".Write(", resolver)
        movements = text.split("Function ValidateRentalIndividualMovements(", 1)[1]
        self.assertIn('Contract = RentalReadingContract(Doc, Line)', movements)
        self.assertIn('Query.SetParameter("Contract", Contract)', movements)
        self.assertNotIn('SetParameter("Contract", Line["ДоговорКонтрагента"])', movements)
        baseline = (SRC / "RentalConfirmedReadings.bsl").read_text("utf-8")
        self.assertIn('RentalConfirmReadingRowScope(Doc, Line, Settings)', baseline)
        self.assertIn('RentalReadingContract(Doc, Line) <> Contract.Ref', baseline)

    def test_native_metadata_precision_is_checked_before_posting_in_both_paths(self):
        text = (SRC / "RentalPrecision.bsl").read_text("utf-8")
        self.assertIn("ValueType.КвалификаторыЧисла.РазрядностьДробнойЧасти", text)
        self.assertIn('Type.AdjustValue(Previous) <> Previous', text)
        self.assertIn('Type.AdjustValue(Value) <> Value', text)
        self.assertIn('Line["ПоказаниеНаКонецПериода"] <> Value', text)
        self.assertIn("Return QuantityType.AdjustValue((Value - Previous) * Coefficient)", text)
        self.assertIn("Rows.Consumption <> ExpectedQuantity", text)
        self.assertIn('New Structure("registerRows,consumption,amount", Rows.Quantity, Rows.Consumption, Rows.Amount)', text)
        self.assertNotIn("QuantityType.AdjustValue(Quantity) <> Quantity", text)
        rental = (SRC / "RentEstate.bsl").read_text("utf-8")
        body = rental.split("Procedure StoreRentalReading(", 1)[1].split("EndProcedure", 1)[0]
        self.assertLess(body.index("ValidateRentalReadingInput(Data.previous, Data.value)"), body.index("Doc = Documents["))
        self.assertLess(body.rindex("ValidateRentalReadingLine("), body.index("Doc.Write(DocumentWriteMode.Posting)"))
        common = (SRC / "RentalCommonMeters.bsl").read_text("utf-8")
        self.assertIn("ValidateRentalReadingLine(Line, Previous, Value)", common)
        self.assertIn('Data.Insert("decimalPlaces", RentalReadingDecimalPlaces())', rental)
        self.assertIn("quantityDecimalPlaces", rental)

    def test_new_fixed_errors_surface_safely_from_native_boundary(self):
        class Module:
            def Read(self): raise RuntimeError("COM private diagnostic NATIVE_READING_PRECISION_UNSUPPORTED")
        native = object.__new__(Native); native.module = Module()
        with self.assertRaisesRegex(BridgeError, "^NATIVE_READING_PRECISION_UNSUPPORTED$"):
            native.call("Read")

    def test_rental_previous_is_verified_by_native_act_not_supplemental_initial_value(self):
        text = (SRC / "Exchange.bsl").read_text("utf-8")
        body = text.split("Function StoreReading(", 1)[1].split("EndFunction", 1)[0]
        self.assertIn('NativeProfileKey() <> "rentestate30" And Expected <> Data.previous', body)
        self.assertIn('Previous.BillingPeriod >= Data.period Then Raise "PERIOD_ALREADY_RECEIVED"', body)
        self.assertIn('MeterAccountForPeriod(SourceId, Data.meterExternalId, Data.period) <> AccountId', body)
        self.assertIn('StoreRentalReading(SourceId, Environment, Data, AllowNativeCommonCandidate)', body)


if __name__ == "__main__": unittest.main()
