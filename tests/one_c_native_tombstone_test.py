import importlib.util
from pathlib import Path
import unittest

path=Path(__file__).resolve().parents[1]/'scripts/rental-demo/accept-native-tombstone.py'
spec=importlib.util.spec_from_file_location('tombstone_acceptance',path)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class TombstoneAcceptanceTests(unittest.TestCase):
    def test_only_marker_and_version_may_change(self):
        before={k:k for k in ['sourceId','meterId','mappingHash','protectedFieldsHash','historyHash','nativeReadingDocumentCount']}
        after={**before,'deleted':True,'dataVersion':'new'}
        module.verify_preserved(before,after,True)
        for key in before:
            with self.assertRaises(module.base.SeedError): module.verify_preserved(before,{**after,key:'other'},True)

    def test_no_connection_or_queue_and_unknown_outcomes_are_not_retried(self):
        source=path.read_text('utf-8')
        for forbidden in ['connect_native(','.Connect(','.QueueAll(','.ApplyMessage(','DataExchange.Load','.Delete(']:self.assertNotIn(forbidden,source)
        self.assertIn("action+'_outcome_unknown'",source)
        self.assertIn("journal['status'] != required",source)
        self.assertIn('EXPORTED_TOMBSTONE_PROOF_REQUIRED_BEFORE_RESTORE',source)
        self.assertIn('obj.SetDeletionMark(value, False)',source)
        self.assertIn("before != journal['baseline'] or catalog != journal['catalogBefore']",source)
        self.assertIn("journal.setdefault('recoveryHistory',[]).append(recovery)",source)


SRC=Path(__file__).resolve().parents[1]/'integrations/one-c/src'


class TombstoneStructuralTests(unittest.TestCase):
    def test_deleted_native_identity_needs_its_own_prior_typed_snapshot(self):
        source=(SRC/'RentalCatalogLifecycle.bsl').read_text('utf-8')
        self.assertIn('If Not Row.Selected() Then Raise "NATIVE_TOMBSTONE_SNAPSHOT_REQUIRED"',source)
        self.assertIn('Data.externalId <> ExternalId',source)
        self.assertIn('If Not Object.DeletionMark Then Return Undefined',source)
        self.assertIn('Data.Insert("deleted", True)',source)
        for forbidden in ['CreateItem','CreateDocument','SetDeletionMark','DataExchange.Load','.Write(']:self.assertNotIn(forbidden,source)

    def test_all_rental_catalog_kinds_use_monotonic_snapshot_and_account_closure_has_no_fabricated_date(self):
        source=(SRC/'RentEstate.bsl').read_text('utf-8')
        projection=source.split('Function RentalBuildItems(',1)[1].split('EndFunction',1)[0]
        self.assertIn('RentalCatalogTombstone(SourceId, Kind, Item.externalId)',projection)
        self.assertIn('RentalCatalogTombstone(SourceId, Kind, ExternalId)',projection)
        self.assertIn('NativeLease = RentalCatalogTombstone(SourceId, "leases", Lease.externalId)',projection)
        self.assertIn('If Not DeletedLease Then',projection)
        self.assertIn('Items.Add(Snapshot(SourceId, Kind, Data))',projection)

    def test_historical_contract_opt_in_retains_posted_basis_and_full_source_scope(self):
        source=(SRC/'RentEstate.bsl').read_text('utf-8')
        helper=source.split('Function RentalLeaseDocument(',1)[1].split('EndFunction',1)[0]
        self.assertTrue(helper.startswith('Lease, Settings, AllowDeleted = False)'))
        self.assertIn('NativeContract(Lease.externalId, AllowDeleted)',helper)
        for guard in ['Not Doc.Posted','Settings.organizationId','Doc["Контрагент"] <> Contract.Owner','Objects.Count() <> 1','Objects.Get(Lease.unitExternalId)']:self.assertIn(guard,helper)
        mutation=source.split('Procedure StoreRentalReading(',1)[1].split('EndProcedure',1)[0]
        self.assertIn('Basis = RentalLeaseDocument(Lease, Settings);',mutation)
        self.assertNotIn('RentalLeaseDocument(Lease, Settings, True)',mutation)
        statement=source.split('Function RentalStatementData(',1)[1].split('EndFunction',1)[0]
        self.assertIn('RentalHistoricalLeaseDocument(Lease, Settings)',statement)

    def test_common_proof_allows_only_explicit_history_read_and_default_mutations_stay_live(self):
        source=(SRC/'RentalCommonMeters.bsl').read_text('utf-8')
        self.assertIn('Value, AllowHistorical = False)',source)
        mutation=source.split('Procedure StoreRentalCommonReading(',1)[1].split('EndProcedure',1)[0]
        self.assertIn('ValidateRentalCommonAllocations(Doc, Settings, Meter, Data.previous, Data.value)',mutation)
        proof=source.split('Function RentalCommonReadingProof(',1)[1].split('EndFunction',1)[0]
        self.assertIn('Observation.Previous, Observation.Value, True)',proof)


if __name__=='__main__':unittest.main()
