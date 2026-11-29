"""Root-owned COPY meter mark/restore proof; reuses an existing native handle.

No Connect, HTTP, deletion, register mutation, scheduler change or queue call.
Use prepare -> mark -> ordinary Enterprise exchange -> capture -> restore ->
ordinary Enterprise exchange -> capture. Every mutation has a durable intent.
"""
import importlib.util
import json
import ntpath
from pathlib import Path
import sys
import uuid

PRIVATE = Path('D:/Users/User/Desktop/whirehouse/repo/.local/rental-exchange-20261129/one-c').resolve()
spec = importlib.util.spec_from_file_location('tombstone_native_seed', Path(__file__).with_name('seed-native.py'))
base = importlib.util.module_from_spec(spec); sys.modules[spec.name] = base; spec.loader.exec_module(base)


def private_json(value):
    file = Path(value).resolve(strict=True)
    if not file.is_relative_to(PRIVATE): raise base.SeedError('EXACT_PRIVATE_NATIVE_PROOF_REQUIRED')
    return json.loads(file.read_text('utf-8-sig'))


class MeterMarker:
    def __init__(self, app, command):
        spec = importlib.util.spec_from_file_location('tombstone_native_connection', base.ROOT/'integrations/one-c/native_connection.py')
        connection = importlib.util.module_from_spec(spec); sys.modules[spec.name] = connection; spec.loader.exec_module(connection)
        expected = ('file', ntpath.normcase(ntpath.normpath(str(PRIVATE/'rental-copy'))))
        if connection.normalize_infobase_identity(str(app.InfoBaseConnectionString())) != expected:
            raise base.SeedError('EXACT_COPIED_RENTAL_BASE_REQUIRED')
        if (str(app.Metadata.Name), str(app.Metadata.Vendor), str(app.Metadata.Version)) != ('АрендаИУправлениеНедвижимостью', 'Фирма "ЭЛИАС"', '3.0.211.21/3.3.3.354'):
            raise base.SeedError('EXACT_RENTAL_CONFIGURATION_REQUIRED')
        self.app, self.ids = app, base.NativeAdapter(app, {}, {})
        self.source, self.meter = str(uuid.UUID(command['sourceId'])), str(uuid.UUID(command['meterId']))
        self.directory = Path(command['outputDirectory']).resolve()
        if not self.directory.is_relative_to(PRIVATE) or self.directory == PRIVATE:
            raise base.SeedError('EXACT_PRIVATE_TOMBSTONE_OUTPUT_REQUIRED')
        self.file = self.directory/'checkpoint.private.json'
        self.owner = private_json(command['masterCheckpointPath'])
        owned = [r for r in self.owner['entries'].values() if r.get('metadata') == 'Catalog.АР_Счетчики' and r.get('nativeId') == self.meter and r.get('status') in {'created','preserved'}]
        if len(owned) != 1 or self.owner.get('baseIdentityHash') != base.digest(expected):
            raise base.SeedError('EXACT_MANIFEST_OWNED_NATIVE_METER_REQUIRED')
        row = self.query('SELECT Environment FROM InformationRegister.WH_Sources WHERE SourceId=&Source', Source=self.source)
        if not row.Next() or str(row.Environment) != 'test': raise base.SeedError('COPIED_TEST_SOURCE_REQUIRED')
        row = self.query('SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId=&Source', Source=self.source)
        if not row.Next(): raise base.SeedError('NATIVE_PROFILE_REQUIRED')
        configured = [m for m in json.loads(str(row.Payload))['meters'] if m['externalId'] == self.meter and m['active']]
        if len(configured) != 1: raise base.SeedError('EXACT_ACTIVE_MAPPED_NATIVE_METER_REQUIRED')
        self.mapping_hash = base.digest(configured[0])

    def query(self, text, **values):
        query = self.app.NewObject('Query'); query.Text = text
        for key, value in values.items(): query.SetParameter(key, value)
        return query.Execute().Select()

    def snapshot(self):
        ref = self.ids.ref('Catalog.АР_Счетчики', self.meter); obj = ref.GetObject()
        if obj is None: raise base.SeedError('OWNED_NATIVE_METER_MISSING')
        metadata = obj.Metadata(); protected = {}
        for name in ['Code','Description'] + [str(metadata.Attributes.Get(i).Name) for i in range(metadata.Attributes.Count())]:
            protected[name] = str(self.app.XMLString(getattr(obj,name)))
        for i in range(metadata.TabularSections.Count()):
            section = metadata.TabularSections.Get(i); table = getattr(obj,str(section.Name))
            protected['table/'+str(section.Name)] = [{str(section.Attributes.Get(k).Name):str(self.app.XMLString(getattr(table.Get(j),str(section.Attributes.Get(k).Name)))) for k in range(section.Attributes.Count())} for j in range(table.Count())]
        rows = self.query('SELECT Ref AS Document,НомерСтроки AS Line,ПоказаниеНаНачалоПериода AS Previous,ПоказаниеНаКонецПериода AS Value,Сумма AS Amount FROM Document.АР_АктСнятияПоказанийСчетчика.Показания WHERE Счетчик=&Meter ORDER BY Ref,НомерСтроки', Meter=ref)
        history = []
        while rows.Next():
            if len(history) >= 10000: raise base.SeedError('BOUNDED_NATIVE_HISTORY_REQUIRED')
            doc = rows.Document.GetObject()
            history.append({'documentId':self.ids.native_id(rows.Document),'line':int(rows.Line),'previous':str(rows.Previous),'value':str(rows.Value),'amount':str(rows.Amount),'posted':bool(doc.Posted),'deleted':bool(doc.DeletionMark),'dataVersion':str(self.app.ValueToStringInternal(doc.DataVersion))})
        row = self.query('SELECT COUNT(*) AS Quantity FROM Document.АР_АктСнятияПоказанийСчетчика'); row.Next()
        result = {'sourceId':self.source,'meterId':self.meter,'mappingHash':self.mapping_hash,'deleted':bool(obj.DeletionMark),'protectedFields':protected,'protectedFieldsHash':base.digest(protected),'history':history,'historyHash':base.digest(history),'nativeReadingDocumentCount':int(row.Quantity),'dataVersion':str(self.app.ValueToStringInternal(obj.DataVersion))}
        return result

    def read_catalog_snapshot(self):
        row = self.query('SELECT Payload,Version FROM InformationRegister.WH_Snapshots WHERE SourceId=&Source AND Kind=&Kind AND ExternalId=&Meter',Source=self.source,Kind='meters',Meter=self.meter)
        if not row.Next(): raise base.SeedError('PREVIOUS_NATIVE_METER_SNAPSHOT_REQUIRED')
        return {'version':int(row.Version),'payload':json.loads(str(row.Payload))}

    def set_marker(self, value, expected):
        self.app.BeginTransaction()
        try:
            if self.snapshot() != expected: raise base.SeedError('NATIVE_TOMBSTONE_CONCURRENT_CHANGE')
            obj = self.ids.ref('Catalog.АР_Счетчики',self.meter).GetObject()
            obj.SetDeletionMark(value, False)
            actual = self.snapshot()
            verify_preserved(expected,actual,value)
            self.app.CommitTransaction(); return actual
        except Exception:
            try:
                if self.app.TransactionActive(): self.app.RollbackTransaction()
            except Exception: pass
            raise


def verify_preserved(before, after, deleted):
    for key in ['sourceId','meterId','mappingHash','protectedFieldsHash','historyHash','nativeReadingDocumentCount']:
        if before[key] != after[key]: raise base.SeedError('TOMBSTONE_UNRELATED_NATIVE_FACT_CHANGED:'+key)
    if after['deleted'] is not deleted: raise base.SeedError('TOMBSTONE_MARKER_READBACK_MISMATCH')


def run(app, command):
    adapter = MeterMarker(app,command); action = command.get('action','prepare')
    before = adapter.snapshot(); catalog = adapter.read_catalog_snapshot()
    if action == 'prepare':
        if adapter.file.exists(): raise base.SeedError('EXISTING_TOMBSTONE_INTENT_IS_IMMUTABLE')
        if before['deleted'] or catalog['payload'].get('deleted') or not catalog['payload']['active']:
            raise base.SeedError('ACTIVE_EXPORTED_NATIVE_BASELINE_REQUIRED')
        journal = {'schemaVersion':1,'status':'prepared','baseline':before,'baselineHash':base.digest(before),'catalogBefore':catalog,'writes':[]}
        base.save_json(adapter.file,journal)
    else:
        journal = private_json(adapter.file)
        if journal['baselineHash'] != base.digest(journal['baseline']): raise base.SeedError('TOMBSTONE_BASELINE_CHANGED')
        verify_preserved(journal['baseline'],before,before['deleted'])
        if action == 'recover_absent_mark':
            if journal['status'] != 'mark_outcome_unknown' or not journal['writes'] or journal['writes'][-1]['action'] != 'mark' or 'after' in journal['writes'][-1]:
                raise base.SeedError('EXACT_UNKNOWN_MARK_RECOVERY_REQUIRED')
            if before != journal['baseline'] or catalog != journal['catalogBefore']:
                raise base.SeedError('UNKNOWN_MARK_FULL_ROLLBACK_NOT_PROVEN')
            recovery = {'kind':'explicit_readback_proved_absent_mark','snapshotHash':base.digest(before),'catalogHash':base.digest(catalog),'failedIntentHash':base.digest(journal['writes'][-1]),'nativeWrites':0}
            journal.setdefault('recoveryHistory',[]).append(recovery)
            journal['status'] = 'prepared'; base.save_json(adapter.file,journal)
        elif action in {'mark','restore'}:
            required, marker = ('prepared',True) if action == 'mark' else ('marked',False)
            if journal['status'] != required: raise base.SeedError('EXACT_TOMBSTONE_PHASE_REQUIRED')
            if before['deleted'] is marker: raise base.SeedError('UNRESOLVED_NATIVE_MARKER_OUTCOME')
            if action == 'mark' and before != journal['baseline']: raise base.SeedError('NATIVE_TOMBSTONE_BASELINE_CHANGED')
            if action == 'restore':
                if before != journal['writes'][-1]['after']: raise base.SeedError('NATIVE_TOMBSTONE_MARK_CHANGED')
                if catalog['payload'].get('deleted') is not True or catalog['payload']['active'] is not False:
                    raise base.SeedError('EXPORTED_TOMBSTONE_PROOF_REQUIRED_BEFORE_RESTORE')
            journal['status'] = action+'_intent'; journal['writes'].append({'action':action,'before':before})
            base.save_json(adapter.file,journal)
            try: after = adapter.set_marker(marker,before)
            except Exception as error:
                journal['status'] = action+'_outcome_unknown'; journal['writes'][-1]['diagnostic'] = base.native_diagnostic(error)
                base.save_json(adapter.file,journal); raise
            journal['writes'][-1]['after'] = after; journal['status'] = 'marked' if marker else 'restored'
            base.save_json(adapter.file,journal); before = after
        elif action != 'capture': raise base.SeedError('UNSUPPORTED_TOMBSTONE_ACTION')
    result = {'status':journal['status'],'snapshot':before,'catalog':adapter.read_catalog_snapshot(),'nativeCatalogWrites':len([w for w in journal['writes'] if 'after' in w]),'nativeHistoryWrites':0,'httpCalls':0,'productionWrites':False}
    base.save_json(adapter.directory/('capture-'+str(uuid.uuid4())+'.private.json'),result)
    return result


# Root's existing-session protocol uses probe(app,input) for reviewed helpers.
probe = run
