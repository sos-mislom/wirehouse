"""Source retirement is an authority change, never deletion/history transfer."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "integrations/one-c/src"


class RetirementTests(unittest.TestCase):
    def test_retirement_is_admin_hash_bound_and_preserves_all_history(self):
        text = (SRC / "RentalSourceLifecycle.bsl").read_text("utf-8")
        body = text.split("Function RetireRentalSource(", 1)[1].split("EndFunction", 1)[0]
        self.assertLess(body.index("RentalLifecycleRequireOperator(True)"), body.index("BeginTransaction()"))
        self.assertIn("Digest(Before) <> Request.expectedStateHash", body)
        self.assertIn("Lease.Selected() And Lease.ExpiresAt > CurrentDate()", body)
        self.assertIn("LeaseLock.Mode = DataLockMode.Exclusive", body)
        self.assertIn('Connection.Enabled = False; Connection.Write()', body)
        self.assertIn('Existing.Kind = "source_retirement"', body)
        self.assertIn("Existing.PayloadHash <> RequestHash", body)
        self.assertNotIn(".Delete", text)
        self.assertNotIn(".Clear()", text)
        self.assertNotIn('Record("WH_RentalProfiles", SourceId).Write', text)
        self.assertIn("pendingOutgoing", text); self.assertIn("pendingNativeDocuments", text)

    def test_every_mutation_checks_retirement_after_acquiring_shared_source_lock(self):
        text = (SRC / "Exchange.bsl").read_text("utf-8")
        source = text.split("Function SourceRecord(", 1)[1].split("EndFunction", 1)[0]
        locked = source.split("If Lock Then", 1)[1]
        self.assertLess(locked.index("Result.Write()"), locked.index("RentalSourceIsRetired(SourceId)"))
        self.assertNotIn("RentalSourceIsRetired", source.split("If Lock Then", 1)[0])
        profiles = (SRC / "RentEstate.bsl").read_text("utf-8")
        self.assertIn('SELECT SourceId, Payload FROM InformationRegister.WH_RentalProfiles', profiles)
        self.assertIn("If RentalSourceIsRetired(OtherSources.SourceId) Then Continue", profiles)

    def test_historical_journal_stays_readable_and_financial_setup_is_failclosed(self):
        ui = (SRC / "TransportUI.bsl").read_text("utf-8")
        self.assertEqual(ui.count('GetRentalSourceRetirement(SourceId, Found.Environment) = "null"'), 2)
        self.assertIn("ORDER BY Enabled DESC, SourceId", ui)
        profiles = (SRC / "NativeProfiles.bsl").read_text("utf-8")
        self.assertIn('RentalSourceIsRetired(SourceId) Then Raise "SOURCE_RETIRED"', profiles)
        self.assertIn('GetFunctionalOption("ВестиУчетПоДоговорам") Then Raise "NATIVE_CONTRACT_ANALYTICS_REQUIRED"', profiles)
        configure = (SRC / "RentEstate.bsl").read_text("utf-8").split("Procedure ConfigureRentalSource(", 1)[1].split("EndProcedure", 1)[0]
        self.assertIn("RequireRentalContractAnalytics()", configure)


if __name__ == "__main__": unittest.main()
