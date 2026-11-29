import importlib.util
from pathlib import Path
import unittest

path=Path(__file__).resolve().parents[1]/'scripts/rental-demo/accept-native-tombstone.py'
spec=importlib.util.spec_from_file_location('tombstone_acceptance',path)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class TombstoneTests(unittest.TestCase):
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


if __name__=='__main__':unittest.main()
