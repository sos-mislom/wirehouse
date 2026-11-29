"""Read-only work-service analytics on the root owner's existing COPY handle.

No connection, Fill, Write, ApplyMessage, QueueAll or posting is performed.
The command is {sourceId, accountExternalId, date, fixturePlanPath?, actId?}.
"""
import datetime as dt
import importlib.util
import json
import ntpath
from pathlib import Path
import sys
import uuid

spec=importlib.util.spec_from_file_location('service_work_probe_seed',Path(__file__).with_name('seed-native.py'))
base=importlib.util.module_from_spec(spec);sys.modules[spec.name]=base;spec.loader.exec_module(base)
PRIVATE=Path('D:/Users/User/Desktop/whirehouse/repo/.local/rental-exchange-20261129/one-c').resolve()


def probe(app,command):
    if str(app.Metadata.Name)!='АрендаИУправлениеНедвижимостью' or str(app.Metadata.Vendor)!='Фирма "ЭЛИАС"' or str(app.Metadata.Version)!='3.0.211.21/3.3.3.354':
        raise base.SeedError('EXACT_RENTAL_CONFIGURATION_REQUIRED')
    connection_spec=importlib.util.spec_from_file_location('service_work_probe_connection',Path(__file__).resolve().parents[2]/'integrations/one-c/native_connection.py')
    connection=importlib.util.module_from_spec(connection_spec);sys.modules[connection_spec.name]=connection;connection_spec.loader.exec_module(connection)
    if connection.normalize_infobase_identity(str(app.InfoBaseConnectionString()))!=('file',ntpath.normcase(ntpath.normpath(str(PRIVATE/'rental-copy')))):
        raise base.SeedError('COPIED_NATIVE_BASE_REQUIRED')
    source=str(uuid.UUID(command['sourceId']));account=command['accountExternalId'];day=dt.date.fromisoformat(command['date'])
    if not isinstance(account,str)or not 1<=len(account)<=100:raise base.SeedError('EXACT_NATIVE_ACCOUNT_REQUIRED')
    ids=base.NativeAdapter(app,{},{});result={'nativeBusinessWrites':0,'httpCalls':0,'sourceId':source,'accountExternalId':account,'date':day.isoformat()}
    def ref(value):return None if value is None or value.IsEmpty()else ids.native_id(value)
    def query(text,**parameters):
        q=app.NewObject('Query');q.Text=text
        for key,value in parameters.items():q.SetParameter(key,value)
        return q.Execute().Select()
    rows=query('SELECT Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId=&Source',Source=source)
    if not rows.Next():raise base.SeedError('NATIVE_PROFILE_REQUIRED')
    profile=json.loads(str(rows.Payload));result['organizationId']=profile['organizationId']
    rows=query('SELECT LeaseExternalId FROM InformationRegister.WH_Accounts WHERE SourceId=&Source AND ExternalId=&Account',Source=source,Account=account)
    if not rows.Next():raise base.SeedError('NATIVE_ACCOUNT_REQUIRED')
    lease_id=str(rows.LeaseExternalId);lease=next(item for item in profile['leases']if item['externalId']==lease_id)
    rows=query('SELECT Payload FROM InformationRegister.WH_Finance WHERE SourceId=&Source AND AccountExternalId=&Account',Source=source,Account=account)
    if not rows.Next():raise base.SeedError('NATIVE_FINANCE_SETTINGS_REQUIRED')
    finance=json.loads(str(rows.Payload));result['finance']={key:finance[key]for key in ['organizationId','nomenclatureId','period','createActs']}
    contract=ids.ref('Catalog.ДоговорыКонтрагентов',lease_id);unit=ids.ref('Catalog.АР_ОбъектыАренды',lease['unitExternalId']);service=ids.ref('Catalog.Номенклатура',finance['nomenclatureId'])
    result.update(contractId=ref(contract),unitId=ref(unit),serviceId=ref(service),contractOrganizationId=ref(contract.Организация),contractOwnerId=ref(contract.Owner))
    parameters={'Contract':contract,'Unit':unit,'Service':service}
    def rates(table,at=None):
        p=dict(parameters)
        if at is not None:p['At']=base.com_date(day.isoformat())+dt.timedelta(seconds=at)
        rows=query('SELECT Период,Регистратор,Ставка,СпособНачисления,Площадь,СрокДействия FROM InformationRegister.АР_Ставки'+table+' WHERE Договор=&Contract AND ОбъектАренды=&Unit AND Услуга=&Service ORDER BY Период',**p)
        items=[]
        while rows.Next():
            if len(items)>=100:raise base.SeedError('BOUNDED_NATIVE_WORK_RATE_HISTORY_REQUIRED')
            items.append({'period':str(rows.Период),'documentId':ref(rows.Регистратор),'rate':str(rows.Ставка),'methodId':ref(rows.СпособНачисления),'quantity':str(rows.Площадь),'validTo':str(rows.СрокДействия)})
        return items
    result['allRates']=rates('')
    result['ratesAt']={name:rates('.SliceLast(&At,)',seconds)for name,seconds in [('midnight',0),('noon',43200),('endOfDay',86399)]}
    rows=query('SELECT TOP 5 Регистратор AS Document,Период,Услуга FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At,Договор=&Contract) ORDER BY Период DESC',At=base.com_date(day.isoformat())+dt.timedelta(hours=23,minutes=59,seconds=59),Contract=contract)
    result['currentStatusDocuments']=[]
    while rows.Next():result['currentStatusDocuments'].append({'documentId':ref(rows.Document),'kind':str(rows.Document.Metadata().Name),'period':str(rows.Период),'serviceId':ref(rows.Услуга)})
    rows=query('SELECT TOP 5 Регистратор AS Document,Период,ДатаНачалаАренды,ДатаОкончанияАренды FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At,Договор=&Contract AND ОбъектАренды=&Unit AND Услуга=&Service) ORDER BY Период DESC',At=base.com_date(day.isoformat())+dt.timedelta(seconds=86399),**parameters)
    result['exactServiceStatusDocuments']=[]
    while rows.Next():result['exactServiceStatusDocuments'].append({'documentId':ref(rows.Document),'kind':str(rows.Document.Metadata().Name),'period':str(rows.Период),'startsOn':str(rows.ДатаНачалаАренды),'endsOn':str(rows.ДатаОкончанияАренды)})
    if command.get('fixturePlanPath'):
        path=Path(command['fixturePlanPath']).resolve(strict=True)
        if not path.is_relative_to(PRIVATE):raise base.SeedError('PRIVATE_NATIVE_FIXTURE_PLAN_REQUIRED')
        plan=json.loads(path.read_text('utf-8-sig'));agreement=next(row for row in plan['rows']if row['metadata']=='Document.АР_ДополнительноеСоглашение')
        doc=ids.ref(agreement['metadata'],agreement['logicalId']).GetObject()
        result['agreement']=None if doc is None else {'documentId':ref(doc.Ref),'date':str(doc.Date),'posted':bool(doc.Posted),'deleted':bool(doc.DeletionMark),'manualCorrection':bool(doc.РучнаяКорректировка),'contractId':ref(doc.ДоговорКонтрагента),'organizationId':ref(doc.Организация),'lines':[]}
        if doc is not None:
            for index in range(doc.ПеременнаяЧастьАренднойПлаты.Count()):
                line=doc.ПеременнаяЧастьАренднойПлаты.Get(index)
                result['agreement']['lines'].append({'unitId':ref(line.ОбъектАренды),'serviceId':ref(line.Услуга),'methodId':ref(line.СпособНачисления),'rate':str(line.Ставка),'startsOn':str(line.ДатаНачалаСрокаАренды),'endsOn':str(line.ДатаОкончанияСрокаАренды)})
    if command.get('actId'):
        result['existingNativeAct']=json.loads(str(app.WH_Exchange.GetServiceActDocument(source,'test',str(uuid.UUID(command['actId'])))))
    result['sourceSnapshots']=[]
    for scope in command.get('sourceIds',[source]):
        scope=str(uuid.UUID(scope))
        if len(result['sourceSnapshots'])>=2:raise base.SeedError('BOUNDED_EXPLICIT_SOURCE_IDS_REQUIRED')
        row=query('SELECT Environment FROM InformationRegister.WH_Sources WHERE SourceId=&Source',Source=scope)
        if not row.Next()or str(row.Environment)!='test':raise base.SeedError('COPIED_TEST_SOURCE_REQUIRED')
        captured={'sourceId':scope,'reconciliationHistory':[],'statementSnapshots':[]}
        rows=query('SELECT EventKey,Payload,PayloadHash FROM InformationRegister.WH_WorkEvents WHERE SourceId=&Source AND Kind=&Kind ORDER BY ReceivedAt,EventKey',Source=scope,Kind='reconciliation')
        while rows.Next():
            if len(captured['reconciliationHistory'])>=100:raise base.SeedError('BOUNDED_NATIVE_RECONCILIATION_HISTORY_REQUIRED')
            captured['reconciliationHistory'].append({'eventKey':str(rows.EventKey),'payloadHash':str(rows.PayloadHash),'saved':json.loads(str(rows.Payload))})
        rows=query('SELECT ExternalId,Version,Payload,PayloadHash FROM InformationRegister.WH_Snapshots WHERE SourceId=&Source AND Kind=&Kind ORDER BY ExternalId',Source=scope,Kind='statements')
        while rows.Next():
            if len(captured['statementSnapshots'])>=1000:raise base.SeedError('BOUNDED_NATIVE_STATEMENT_SCOPE_REQUIRED')
            captured['statementSnapshots'].append({'externalId':str(rows.ExternalId),'version':int(rows.Version),'payloadHash':str(rows.PayloadHash),'payload':json.loads(str(rows.Payload))})
        result['sourceSnapshots'].append(captured)
    return result
