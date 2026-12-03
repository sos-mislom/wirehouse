"""Generate stable extension metadata and compile it in an explicitly selected test base."""
import argparse
from pathlib import Path
from xml.sax.saxutils import escape
import subprocess
import uuid

ROOT = Path(__file__).resolve().parents[1]
NAMESPACE = uuid.UUID("bedc9c76-d156-4db6-b985-5ef4e88a022a")
VERSION = "0.4.1"
HEADER = '''<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" version="2.20">'''

# No accounting objects are adopted or changed. Identity is explicit per base.
REGISTERS = {
    "WH_RentalProfiles": ({"SourceId":"key"}, {"Environment":"short","ConfigurationName":"label","ConfigurationVersion":"label","Payload":"text"}),
    "WH_NativeReadings": ({"SourceId":"key","SubmissionId":"key"}, {"DocumentId":"key","ReceivedAt":"date"}),
    "WH_Catalog": ({"SourceId":"key","Kind":"short","ExternalId":"key"}, {"Environment":"short","Payload":"text","PayloadHash":"key","Version":"integer"}),
    "WH_Snapshots": ({"SourceId":"key","Kind":"short","ExternalId":"key"}, {"Payload":"text","PayloadHash":"key","Version":"integer"}),
    "WH_Streams": ({"SourceId":"key","Kind":"short"}, {"PayloadHash":"key","MessageId":"key"}),
    "WH_Finance": ({"SourceId":"key","AccountExternalId":"key"}, {"Payload":"text"}),
    "WH_ActDocuments": ({"SourceId":"key","ActId":"key"}, {"DocumentId":"key","LedgerId":"key","ReceivedAt":"date"}),
    "WH_Demos": ({"SourceId":"key","DemoKey":"key"}, {"Payload":"text","CreatedAt":"date"}),
    "WH_MeterBindings": ({"SourceId":"key","ExternalId":"key","ValidFrom":"short"}, {"AccountExternalId":"key","CreatedAt":"date"}),
    "WH_Sources": ({"SourceId": "key"}, {"Environment": "short"}),
    "WH_Accounts": ({"SourceId": "key", "ExternalId": "key"}, {
        "Environment": "short", "LeaseExternalId": "key", "Number": "label",
        "ValidFrom": "short", "ValidTo": "short", "Status": "short", "Version": "integer",
    }),
    "WH_Meters": ({"SourceId": "key", "ExternalId": "key"}, {
        "Environment": "short", "AccountExternalId": "key", "InitialValue": "number", "IsActive": "boolean",
    }),
    "WH_Readings": ({"SourceId": "key", "SubmissionId": "key"}, {
        "Environment": "short", "MeterExternalId": "key", "AccountExternalId": "key",
        "BillingPeriod": "short", "Value": "number", "Previous": "number", "ReceivedAt": "date",
    }),
    "WH_Inbox": ({"SourceId": "key", "MessageId": "key"}, {
        "Environment": "short", "Kind": "short", "PayloadHash": "key", "ReceivedAt": "date",
    }),
    "WH_Outbox": ({"SourceId": "key", "MessageId": "key"}, {
        "Environment": "short", "Kind": "short", "Payload": "text", "Status": "short",
        "Attempts": "integer", "Priority": "integer", "LastError": "label", "NextAttemptAt": "date", "UpdatedAt": "date",
    }),
    "WH_WorkEvents": ({"SourceId": "key", "EventKey": "label"}, {
        "Environment": "short", "Kind": "short", "AccountExternalId": "key",
        "Payload": "text", "PayloadHash": "key", "ReceivedAt": "date",
    }),
}

# Opt-in native runner. Old register definitions and UUIDs remain byte-identical.
TRANSPORT_REGISTERS = {
    "WH_TransportConnections": ({"SourceId": "key"}, {"Environment": "short", "Profile": "short", "DisplayName": "label", "Host": "label", "Port": "integer", "Secure": "boolean", "Enabled": "boolean"}),
    "WH_TransportLease": ({"RunnerKey": "short"}, {"RunId": "key", "ExpiresAt": "date"}),
    "WH_TransportJournal": ({"RunId": "key", "SourceId": "key"}, {"StartedAt": "date", "FinishedAt": "date", "Status": "short", "ErrorCode": "label", "Sent": "integer", "Received": "integer", "Rejected": "integer", "Duplicates": "integer", "FailureCount": "integer", "RetryAt": "date"}),
}


def uid(name):
    return str(uuid.uuid5(NAMESPACE, name))


def save(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text + "\n", encoding="utf-8-sig")


def field(kind, name, field_type, path):
    types = {
        "key": '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>100</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>',
        "short": '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>32</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>',
        "label": '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>300</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>',
        "text": '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>0</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>',
        "number": '<v8:Type>xs:decimal</v8:Type><v8:NumberQualifiers><v8:Digits>28</v8:Digits><v8:FractionDigits>10</v8:FractionDigits><v8:AllowedSign>Any</v8:AllowedSign></v8:NumberQualifiers>',
        "integer": '<v8:Type>xs:decimal</v8:Type><v8:NumberQualifiers><v8:Digits>10</v8:Digits><v8:FractionDigits>0</v8:FractionDigits><v8:AllowedSign>Nonnegative</v8:AllowedSign></v8:NumberQualifiers>',
        "boolean": '<v8:Type>xs:boolean</v8:Type>',
        "date": '<v8:Type>xs:dateTime</v8:Type><v8:DateQualifiers><v8:DateFractions>DateTime</v8:DateFractions></v8:DateQualifiers>',
    }
    return f'<{kind} uuid="{uid(path + name)}"><Properties><Name>{name}</Name><Synonym/><Comment/><Type>{types[field_type]}</Type><FillChecking>DontCheck</FillChecking></Properties></{kind}>'


def generate(target, *, native_transport=False, rental_period_boundary_metadata=None, rental_print_cleanup_metadata=None, rental_vat_metadata=None, rental_vat_single_metadata=None, rental_meter_unit_metadata=None, rental_contract_type_metadata=None, rental_item_delta=False):
    boundary = None
    print_cleanup = None
    vat = None
    vat_single = None
    meter_unit = None
    contract_type = None
    version = VERSION
    if rental_contract_type_metadata is not None and rental_meter_unit_metadata is None:
        raise ValueError('Rental contract type0.4.6 requires the reviewed rental0.4.5 profile')
    if rental_meter_unit_metadata is not None and (not native_transport or rental_period_boundary_metadata is None or rental_print_cleanup_metadata is None or rental_vat_metadata is None or rental_vat_single_metadata is None):
        raise ValueError('Rental meter measurement unit0.4.5 requires all reviewed rental0.4.4 profiles')
    if rental_vat_single_metadata is not None and (not native_transport or rental_period_boundary_metadata is None or rental_print_cleanup_metadata is None or rental_vat_metadata is None):
        raise ValueError('Rental single-row VAT0.4.4 requires native transport and rental boundary, print cleanup and VAT0.4.3 metadata')
    if rental_vat_metadata is not None and (not native_transport or rental_period_boundary_metadata is None or rental_print_cleanup_metadata is None):
        raise ValueError('Rental VAT requires native transport, rental period boundary and rental print cleanup metadata')
    if rental_print_cleanup_metadata is not None and (not native_transport or rental_period_boundary_metadata is None):
        raise ValueError('Rental print cleanup requires native transport and rental period boundary metadata')
    if rental_period_boundary_metadata is not None:
        if not native_transport:
            raise ValueError('Rental boundary profile requires native transport')
        import sys
        sys.path.insert(0, str(ROOT / 'integrations/one-c'))
        from rental_boundary_patch import prepare, VERSION as RENTAL_VERSION
        boundary = prepare(rental_period_boundary_metadata, ROOT / 'integrations/one-c/src/RentalReadingBoundary.patch.bsl')
        version = RENTAL_VERSION
    if rental_print_cleanup_metadata is not None:
        from rental_print_cleanup import prepare as prepare_print_cleanup, VERSION as PRINT_VERSION
        print_cleanup = prepare_print_cleanup(rental_print_cleanup_metadata)
        version = PRINT_VERSION
    if rental_vat_metadata is not None:
        from rental_vat_patch import prepare as prepare_vat
        vat = prepare_vat(rental_vat_metadata)
    if rental_vat_single_metadata is not None:
        from rental_vat_single_patch import prepare as prepare_vat_single, VERSION as SINGLE_VAT_VERSION
        vat_single = prepare_vat_single(rental_vat_single_metadata)
        version = SINGLE_VAT_VERSION
    if rental_meter_unit_metadata is not None:
        from rental_meter_unit_patch import prepare as prepare_meter_unit, VERSION as METER_UNIT_VERSION
        meter_unit = prepare_meter_unit(rental_meter_unit_metadata)
        version = METER_UNIT_VERSION
    if rental_contract_type_metadata is not None:
        from rental_contract_type_patch import prepare as prepare_contract_type, VERSION as CONTRACT_TYPE_VERSION
        contract_type = prepare_contract_type(rental_contract_type_metadata)
        version = CONTRACT_TYPE_VERSION
    if rental_item_delta:
        if not contract_type:
            raise ValueError('Rental item delta requires the complete rental 0.4.6 profile')
        version = '0.4.7'
    registers = {**REGISTERS, **TRANSPORT_REGISTERS} if native_transport else REGISTERS
    children = '<Role>WH_Integration</Role><CommonModule>WH_Exchange</CommonModule>' + ''.join(f'<InformationRegister>{name}</InformationRegister>' for name in REGISTERS)
    if native_transport:
        children += ''.join(f'<InformationRegister>{name}</InformationRegister>' for name in TRANSPORT_REGISTERS)
        children += '<Role>WH_ExchangeOperator</Role><Role>WH_ExchangeAdmin</Role><CommonModule>WH_TransportSecrets</CommonModule><CommonModule>WH_TransportSetup</CommonModule><CommonModule>WH_Transport</CommonModule><CommonModule>WH_ExchangeUI</CommonModule><ScheduledJob>WH_AccountingExchange</ScheduledJob><DataProcessor>WH_ExchangeConsole</DataProcessor>'
    if boundary:
        from rental_boundary_patch import DOCUMENT
        children += '<Document>' + DOCUMENT + '</Document>'
    classes = ['9cd510cd-abfc-11d4-9434-004095e12fc7', '9fcd25a0-4822-11d4-9414-008048da11f9', 'e3687481-0a87-462c-a166-9f34594f9bba', '9de14907-ec23-4a07-96f0-85521cb6b53b', '51f2d5d8-ea4d-4064-8892-82951750031e', 'e68182ea-4237-4383-967f-90c1e3370bc7', 'fb282519-d103-4dd3-bc12-cb271d631dfc']
    internal = ''.join(f'<xr:ContainedObject><xr:ClassId>{value}</xr:ClassId><xr:ObjectId>{uid(value)}</xr:ObjectId></xr:ContainedObject>' for value in classes)
    config = f'''<Configuration uuid="{uid('Configuration')}"><InternalInfo>{internal}</InternalInfo><Properties>
<ObjectBelonging>Adopted</ObjectBelonging><Name>WirehouseExchange</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Обмен с сайтом bytrix</v8:content></v8:item></Synonym><Comment/>
<ConfigurationExtensionPurpose>AddOn</ConfigurationExtensionPurpose><KeepMappingToExtendedConfigurationObjectsByIDs>true</KeepMappingToExtendedConfigurationObjectsByIDs>
<NamePrefix>WH_</NamePrefix><ConfigurationExtensionCompatibilityMode>Version8_3_27</ConfigurationExtensionCompatibilityMode>
<DefaultRunMode>ManagedApplication</DefaultRunMode><ScriptVariant>English</ScriptVariant><Vendor>Wirehouse</Vendor><Version>{version}</Version>
</Properties><ChildObjects>{children}</ChildObjects></Configuration>'''
    save(target / 'Configuration.xml', HEADER + config + '</MetaDataObject>')
    role = f'<Role uuid="{uid("WH_Integration")}"><Properties><Name>WH_Integration</Name><Synonym/><Comment/></Properties></Role>'
    save(target / 'Roles/WH_Integration.xml', HEADER + role + '</MetaDataObject>')
    rights = ''.join(f'<object><name>InformationRegister.{name}</name><right><name>Read</name><value>true</value></right><right><name>Update</name><value>true</value></right></object>' for name in REGISTERS)
    save(target / 'Roles/WH_Integration/Ext/Rights.xml', '<?xml version="1.0" encoding="UTF-8"?><Rights xmlns="http://v8.1c.ru/8.2/roles" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20"><setForNewObjects>false</setForNewObjects><setForAttributesByDefault>false</setForAttributesByDefault><independentRightsOfChildObjects>true</independentRightsOfChildObjects>' + rights + '</Rights>')
    module = f'''<CommonModule uuid="{uid('WH_Exchange')}"><Properties>
<Name>WH_Exchange</Name><Synonym/><Comment/><Global>false</Global><ClientManagedApplication>false</ClientManagedApplication>
<Server>true</Server><ExternalConnection>true</ExternalConnection><ClientOrdinaryApplication>false</ClientOrdinaryApplication><ServerCall>false</ServerCall><Privileged>false</Privileged><ReturnValuesReuse>DontUse</ReturnValuesReuse>
</Properties></CommonModule>'''
    save(target / 'CommonModules/WH_Exchange.xml', HEADER + module + '</MetaDataObject>')
    source = ROOT / 'integrations/one-c/src/Exchange.bsl'
    sources = ['Exchange.bsl','Master.bsl','NativeProfiles.bsl','RentalTerms.bsl','RentalOccupancy.bsl','RentEstate.bsl','RentalMeters.bsl','RentalCommonMeters.bsl','RentalConfirmedReadings.bsl','RentalPrecision.bsl','RentalSourceLifecycle.bsl','RentalCatalogLifecycle.bsl','RentalServiceActs.bsl','RentalReconciliation.bsl','Demo.bsl','Acts.bsl']
    if native_transport:
        sources.append('NativeDocuments.bsl')
    if native_transport:
        sources.append('TransportInstall.bsl')
    common_source = '\n'.join((ROOT / 'integrations/one-c/src' / name).read_text(encoding='utf-8-sig') for name in sources)
    if boundary:
        common_source = boundary.common_module(common_source)
        save(target / f'Documents/{DOCUMENT}.xml', boundary.document_xml(HEADER, uid))
        save(target / f'Documents/{DOCUMENT}/Ext/ObjectModule.bsl', boundary.object_module())
    if print_cleanup:
        common_source = print_cleanup.common_module(common_source)
    if vat:
        common_source = vat.common_module(common_source)
    if vat_single:
        common_source = vat_single.common_module(common_source)
    if meter_unit:
        common_source = meter_unit.common_module(common_source)
    if contract_type:
        common_source = contract_type.common_module(common_source)
    if rental_item_delta:
        from rental_item_delta_patch import apply as apply_item_delta
        common_source = apply_item_delta(common_source)
    save(target / 'CommonModules/WH_Exchange/Ext/Module.bsl', common_source)
    for name, (dimensions, resources) in registers.items():
        generated = ''
        for category in ['Record', 'Manager', 'Selection', 'List', 'RecordSet', 'RecordKey', 'RecordManager']:
            generated += f'<xr:GeneratedType name="InformationRegister{category}.{name}" category="{category}"><xr:TypeId>{uid(name + category + "type")}</xr:TypeId><xr:ValueId>{uid(name + category + "value")}</xr:ValueId></xr:GeneratedType>'
        fields = ''.join(field('Dimension', key, value, name) for key, value in dimensions.items())
        fields += ''.join(field('Resource', key, value, name) for key, value in resources.items())
        register = f'''<InformationRegister uuid="{uid(name)}"><InternalInfo>{generated}</InternalInfo><Properties>
<Name>{name}</Name><Synonym/><Comment/><UseStandardCommands>true</UseStandardCommands><EditType>InDialog</EditType>
<InformationRegisterPeriodicity>Nonperiodical</InformationRegisterPeriodicity><WriteMode>Independent</WriteMode><MainFilterOnPeriod>false</MainFilterOnPeriod><DataLockControlMode>Managed</DataLockControlMode><EnableTotalsSliceFirst>false</EnableTotalsSliceFirst><EnableTotalsSliceLast>false</EnableTotalsSliceLast>
</Properties><ChildObjects>{fields}</ChildObjects></InformationRegister>'''
        save(target / f'InformationRegisters/{name}.xml', HEADER + register + '</MetaDataObject>')
    if native_transport:
        generate_transport(target)


def title(text):
    return '<Title><v8:item><v8:lang>ru</v8:lang><v8:content>' + escape(text) + '</v8:content></v8:item></Title>'


def generate_transport(target):
    for name, source, server_call, external in [("WH_TransportSecrets", "TransportSecrets.bsl", False, False), ("WH_TransportSetup", "TransportSetup.bsl", False, True), ("WH_Transport", "NativeTransport.bsl", False, False), ("WH_ExchangeUI", "TransportUI.bsl", True, False)]:
        module = f'''<CommonModule uuid="{uid(name)}"><Properties><Name>{name}</Name><Synonym/><Comment/><Global>false</Global><ClientManagedApplication>false</ClientManagedApplication><Server>true</Server><ExternalConnection>{str(external).lower()}</ExternalConnection><ClientOrdinaryApplication>false</ClientOrdinaryApplication><ServerCall>{str(server_call).lower()}</ServerCall><Privileged>false</Privileged><ReturnValuesReuse>DontUse</ReturnValuesReuse></Properties></CommonModule>'''
        save(target / f'CommonModules/{name}.xml', HEADER + module + '</MetaDataObject>')
        save(target / f'CommonModules/{name}/Ext/Module.bsl', (ROOT / 'integrations/one-c/src' / source).read_text('utf-8-sig'))
    for role_name in ['WH_ExchangeOperator', 'WH_ExchangeAdmin']:
        save(target / f'Roles/{role_name}.xml', HEADER + f'<Role uuid="{uid(role_name)}"><Properties><Name>{role_name}</Name><Synonym/><Comment/></Properties></Role></MetaDataObject>')
        entries = []
        for name in [*REGISTERS, *TRANSPORT_REGISTERS]:
            update = name != 'WH_TransportConnections' or role_name == 'WH_ExchangeAdmin'
            entries.append(f'<object><name>InformationRegister.{name}</name><right><name>Read</name><value>true</value></right><right><name>Update</name><value>{str(update).lower()}</value></right></object>')
        entries.append('<object><name>DataProcessor.WH_ExchangeConsole</name><right><name>Use</name><value>true</value></right></object>')
        save(target / f'Roles/{role_name}/Ext/Rights.xml', '<?xml version="1.0" encoding="UTF-8"?><Rights xmlns="http://v8.1c.ru/8.2/roles" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20"><setForNewObjects>false</setForNewObjects><setForAttributesByDefault>false</setForAttributesByDefault><independentRightsOfChildObjects>true</independentRightsOfChildObjects>' + ''.join(entries) + '</Rights>')
    job = f'''<ScheduledJob uuid="{uid('WH_AccountingExchange')}"><Properties><Name>WH_AccountingExchange</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Обмен с сайтом bytrix</v8:content></v8:item></Synonym><Comment/><MethodName>CommonModule.WH_Transport.RunScheduled</MethodName><Description/><Key>Wirehouse.Exchange</Key><Use>false</Use><Predefined>true</Predefined><RestartCountOnFailure>0</RestartCountOnFailure><RestartIntervalOnFailure>60</RestartIntervalOnFailure></Properties></ScheduledJob>'''
    save(target / 'ScheduledJobs/WH_AccountingExchange.xml', HEADER + job + '</MetaDataObject>')
    save(target / 'ScheduledJobs/WH_AccountingExchange/Ext/Schedule.xml', '''<?xml version="1.0" encoding="UTF-8"?><JobSchedule xmlns="http://v8.1c.ru/8.3/xcf/extrnprops" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20"><Schedule BeginDate="0001-01-01" EndDate="0001-01-01" BeginTime="00:00:00" EndTime="00:00:00" CompletionTime="00:00:00" CompletionInterval="0" RepeatPeriodInDay="60" RepeatPause="0" WeekDayInMonth="0" DayInMonth="0" WeeksPeriod="1" DaysRepeatPeriod="1"><ent:WeekDays>1 2 3 4 5 6 7</ent:WeekDays><ent:Months>1 2 3 4 5 6 7 8 9 10 11 12</ent:Months></Schedule></JobSchedule>''')
    generated = ''.join(f'<xr:GeneratedType name="DataProcessor{category}.WH_ExchangeConsole" category="{category}"><xr:TypeId>{uid("WH_ExchangeConsole" + category + "type")}</xr:TypeId><xr:ValueId>{uid("WH_ExchangeConsole" + category + "value")}</xr:ValueId></xr:GeneratedType>' for category in ['Object', 'Manager'])
    processor = f'''<DataProcessor uuid="{uid('WH_ExchangeConsole')}"><InternalInfo>{generated}</InternalInfo><Properties><Name>WH_ExchangeConsole</Name><Synonym><v8:item><v8:lang>ru</v8:lang><v8:content>Обмен с сайтом</v8:content></v8:item></Synonym><Comment/><UseStandardCommands>true</UseStandardCommands><DefaultForm>DataProcessor.WH_ExchangeConsole.Form.MainForm</DefaultForm><AuxiliaryForm/><IncludeHelpInContents>false</IncludeHelpInContents><ExtendedPresentation/><Explanation/></Properties><ChildObjects><Form>MainForm</Form></ChildObjects></DataProcessor>'''
    save(target / 'DataProcessors/WH_ExchangeConsole.xml', HEADER + processor + '</MetaDataObject>')
    form = f'''<Form uuid="{uid('WH_ExchangeConsole.MainForm')}"><Properties><Name>MainForm</Name><Synonym/><Comment/><FormType>Managed</FormType><IncludeHelpInContents>false</IncludeHelpInContents><UsePurposes><v8:Value xsi:type="app:ApplicationUsePurpose">PlatformApplication</v8:Value></UsePurposes><ExtendedPresentation/></Properties></Form>'''
    save(target / 'DataProcessors/WH_ExchangeConsole/Forms/MainForm.xml', HEADER + form + '</MetaDataObject>')
    save(target / 'DataProcessors/WH_ExchangeConsole/Forms/MainForm/Ext/Form.xml', transport_form())
    save(target / 'DataProcessors/WH_ExchangeConsole/Forms/MainForm/Ext/Form/Module.bsl', (ROOT / 'integrations/one-c/src/TransportForm.bsl').read_text('utf-8-sig'))


def transport_form():
    types = {
        'string': '<v8:Type>xs:string</v8:Type><v8:StringQualifiers><v8:Length>300</v8:Length><v8:AllowedLength>Variable</v8:AllowedLength></v8:StringQualifiers>',
        'date': '<v8:Type>xs:dateTime</v8:Type><v8:DateQualifiers><v8:DateFractions>DateTime</v8:DateFractions></v8:DateQualifiers>',
        'integer': '<v8:Type>xs:decimal</v8:Type><v8:NumberQualifiers><v8:Digits>10</v8:Digits><v8:FractionDigits>0</v8:FractionDigits><v8:AllowedSign>Nonnegative</v8:AllowedSign></v8:NumberQualifiers>',
        'boolean': '<v8:Type>xs:boolean</v8:Type>',
    }
    def attr(name, index, kind, label=''):
        return f'<Attribute name="{name}" id="{index}">{title(label) if label else ""}<Type>{types[kind]}</Type></Attribute>'
    def table_attr(name, index, columns):
        fields = ''.join(f'<Column name="{key}" id="{n}"><Type>{types[kind]}</Type></Column>' for n, (key, kind) in enumerate(columns, 1))
        return f'<Attribute name="{name}" id="{index}"><Type><v8:Type>v8:ValueTable</v8:Type></Type><Columns>{fields}</Columns></Attribute>'
    def input_field(name, index, path, label, extra=''):
        return f'<InputField name="{name}" id="{index}">{title(label)}<DataPath>{path}</DataPath>{extra}<ContextMenu name="{name}ContextMenu" id="{index+1}"/><ExtendedTooltip name="{name}Tooltip" id="{index+2}"/></InputField>'
    def table(name, index, columns):
        items = ''.join(input_field(name + key, index + 10 + n * 3, name + '.' + key, label, '<ReadOnly>true</ReadOnly>') for n, (key, label) in enumerate(columns))
        return f'<Table name="{name}" id="{index}"><DataPath>{name}</DataPath><ReadOnly>true</ReadOnly><CommandBarLocation>None</CommandBarLocation><HeightInTableRows>16</HeightInTableRows><SearchStringLocation>None</SearchStringLocation><ViewStatusLocation>None</ViewStatusLocation><SearchControlLocation>None</SearchControlLocation><ContextMenu name="{name}ContextMenu" id="{index+1}"/><AutoCommandBar name="{name}CommandBar" id="{index+2}"/><ExtendedTooltip name="{name}Tooltip" id="{index+3}"/><ChildItems>{items}</ChildItems></Table>'
    attributes = '<Attribute name="Объект" id="1"><Type><v8:Type>cfg:DataProcessorObject.WH_ExchangeConsole</v8:Type></Type><MainAttribute>true</MainAttribute></Attribute>'
    attributes += ''.join(attr(*args) for args in [('SourceId', 2, 'string', 'Подключение'), ('StatusText', 3, 'string', 'Состояние'), ('Origin', 4, 'string', 'Сайт'), ('Administrator', 5, 'boolean'), ('ScheduleEnabled', 6, 'boolean', 'Обмен по расписанию'), ('IntervalSeconds', 7, 'integer', 'Интервал, секунд'), ('ActiveJobId', 8, 'string'), ('LastFingerprint', 9, 'string'), ('LastValidSourceId', 12, 'string')])
    attributes += table_attr('Runs', 10, [('StartedAt','date'),('FinishedAt','date'),('Status','string'),('Sent','integer'),('Received','integer'),('Rejected','integer'),('Duplicates','integer'),('ErrorCode','string'),('RetryAt','date')])
    attributes += table_attr('Messages', 11, [('UpdatedAt','date'),('Kind','string'),('Status','string'),('MessageId','string'),('ToSite','boolean'),('Attempts','integer'),('Direction','string')])
    commands = ''.join(f'<Command name="{name}" id="{index}">{title(label)}<Action>{name}</Action><CurrentRowUse>DontUse</CurrentRowUse></Command>' for index, (name, label) in enumerate([('RunNow','Обменять'),('Refresh','Обновить'),('SaveSchedule','Сохранить расписание'),('RetryMessage','Повторить')], 1))
    command_bar = '<AutoCommandBar name="MainCommandBar" id="-1"><Autofill>false</Autofill><ChildItems><Button name="RunNow" id="1"><Type>CommandBarButton</Type><CommandName>Form.Command.RunNow</CommandName><ExtendedTooltip name="RunNowTooltip" id="2"/></Button><Button name="Refresh" id="3"><Type>CommandBarButton</Type><CommandName>Form.Command.Refresh</CommandName><ExtendedTooltip name="RefreshTooltip" id="4"/></Button></ChildItems></AutoCommandBar>'
    items = input_field('SourceId', 10, 'SourceId', 'Подключение', '<ChoiceListButton>true</ChoiceListButton><ListChoiceMode>true</ListChoiceMode><Events><Event name="OnChange">SourceChanged</Event></Events>')
    items += input_field('StatusText', 20, 'StatusText', 'Состояние', '<ReadOnly>true</ReadOnly>')
    pages = '<Pages name="Pages" id="30"><ChildItems>'
    pages += '<Page name="RunsPage" id="31">' + title('Журнал обмена') + '<ChildItems>' + table('Runs', 100, [('FinishedAt','Завершён'),('Sent','На сайт'),('Received','В 1С'),('Rejected','Отклонено'),('Status','Результат'),('ErrorCode','Причина')]) + '</ChildItems></Page>'
    pages += '<Page name="MessagesPage" id="32">' + title('Сообщения') + '<ChildItems><Button name="RetryMessage" id="190"><Type>UsualButton</Type><CommandName>Form.Command.RetryMessage</CommandName><ExtendedTooltip name="RetryMessageTooltip" id="191"/></Button>' + table('Messages', 200, [('UpdatedAt','Обновлено'),('Direction','Направление'),('Kind','Данные'),('Status','Состояние'),('Attempts','Попыток')]) + '</ChildItems></Page>'
    pages += '<Page name="SettingsPage" id="33">' + title('Настройки') + '<ChildItems>' + input_field('Origin', 300, 'Origin', 'Сайт', '<ReadOnly>true</ReadOnly>') + '<CheckBoxField name="ScheduleEnabled" id="310">' + title('Обмен по расписанию') + '<DataPath>ScheduleEnabled</DataPath><ContextMenu name="ScheduleEnabledContextMenu" id="311"/><ExtendedTooltip name="ScheduleEnabledTooltip" id="312"/></CheckBoxField>' + input_field('IntervalSeconds', 320, 'IntervalSeconds', 'Интервал, секунд') + '<Button name="SaveSchedule" id="330"><Type>UsualButton</Type><CommandName>Form.Command.SaveSchedule</CommandName><ExtendedTooltip name="SaveScheduleTooltip" id="331"/></Button></ChildItems></Page></ChildItems></Pages>'
    return '<?xml version="1.0" encoding="UTF-8"?><Form xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.20">' + title('Обмен с сайтом') + '<AutoTitle>false</AutoTitle><CommandBarLocation>Top</CommandBarLocation><VerticalScroll>useIfNecessary</VerticalScroll>' + command_bar + '<Events><Event name="OnCreateAtServer">OnCreateAtServer</Event><Event name="OnOpen">OnOpen</Event><Event name="OnClose">OnClose</Event></Events><ChildItems>' + items + pages + '</ChildItems><Attributes>' + attributes + '</Attributes><Commands>' + commands + '</Commands></Form>'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / '.local/one-c-build')
    parser.add_argument('--database', type=Path, help='Disposable build/test base, never the working accounting base')
    parser.add_argument('--platform', type=Path)
    parser.add_argument('--skip-check', action='store_true', help='Skip the whole-configuration checker; native runtime tests are still required')
    parser.add_argument('--native-transport', action='store_true', help='Add the reviewed native scheduled/manual transport; disabled until explicitly provisioned')
    parser.add_argument('--rental-period-boundary-metadata', type=Path, help='Opt into rental-only 0.4.2 from the exact local vendor XML/BSL export; default remains BP-compatible 0.4.1')
    parser.add_argument('--rental-print-cleanup-metadata', type=Path, help='Opt into rental-only 0.4.3 using the exact BSP print ABI export; requires rental period boundary metadata')
    parser.add_argument('--rental-vat-metadata', type=Path, help='Add exact native statement VAT facts to rental 0.4.3; requires both rental period boundary and print cleanup profiles')
    parser.add_argument('--rental-vat-single-metadata', type=Path, help='Opt into separate rental0.4.4 whole-document single-row VAT; requires all rental0.4.3 VAT profiles')
    parser.add_argument('--rental-meter-unit-metadata', type=Path, help='Opt into rental0.4.5 physical service unit; requires all rental0.4.4 profiles')
    parser.add_argument('--rental-contract-type-metadata', type=Path, help='Opt into rental0.4.6 native contract enum; requires the rental0.4.5 profile')
    parser.add_argument('--rental-item-delta', action='store_true', help='Opt into rental 0.4.7 per-record delta checkpoints on the full 0.4.6 profile')
    args = parser.parse_args()
    args.output = args.output.resolve()
    generate(args.output / 'extension-src', native_transport=args.native_transport, rental_period_boundary_metadata=args.rental_period_boundary_metadata, rental_print_cleanup_metadata=args.rental_print_cleanup_metadata, rental_vat_metadata=args.rental_vat_metadata, rental_vat_single_metadata=args.rental_vat_single_metadata, rental_meter_unit_metadata=args.rental_meter_unit_metadata, rental_contract_type_metadata=args.rental_contract_type_metadata, rental_item_delta=args.rental_item_delta)
    version = VERSION
    if args.rental_period_boundary_metadata is not None:
        from rental_boundary_patch import VERSION as version
    if args.rental_print_cleanup_metadata is not None:
        from rental_print_cleanup import VERSION as version
    if args.rental_vat_single_metadata is not None:
        from rental_vat_single_patch import VERSION as version
    if args.rental_meter_unit_metadata is not None:
        from rental_meter_unit_patch import VERSION as version
    if args.rental_contract_type_metadata is not None:
        from rental_contract_type_patch import VERSION as version
    if args.rental_item_delta:
        version = '0.4.7'
    if not args.database:
        print('Generated extension metadata:', args.output / 'extension-src')
        return
    database = args.database.resolve()
    if '.local' not in database.parts or not (database / '1Cv8.1CD').is_file():
        parser.error('Compilation requires an existing disposable database under .local')
    if not args.platform or not args.platform.is_file():
        parser.error('--platform must point to installed 1cv8.exe')
    # The retired pre-0.4 watcher reacts even to Designer and can open a second,
    # wrong infobase. Fail before starting any native process; never stop tasks.
    import sys
    sys.path.insert(0, str(ROOT / 'integrations/one-c'))
    from legacy_watcher import assert_legacy_watcher_retired, LegacyWatcherError
    try:
        assert_legacy_watcher_retired()
    except LegacyWatcherError as error:
        parser.error(str(error))
    common = [str(args.platform), 'DESIGNER', '/F', str(database), '/DisableStartupDialogs', '/DisableStartupMessages']
    steps = [
        ('load', ['/LoadConfigFromFiles', str(args.output / 'extension-src'), '-Extension', 'WirehouseExchange']),
        ('update', ['/UpdateDBCfg', '-Extension', 'WirehouseExchange']),
        ('check', ['/CheckConfig', '-Extension', 'WirehouseExchange', '-ExternalConnection', '-Server']),
        ('dump', ['/DumpCfg', str(args.output / f'WirehouseExchange-{version}.cfe'), '-Extension', 'WirehouseExchange']),
    ]
    for step, flags in steps:
        if step == 'check' and args.skip_check:
            continue
        try:
            assert_legacy_watcher_retired()
        except LegacyWatcherError as error:
            parser.error(str(error))
        log = args.output / f'{step}.log'
        run = subprocess.run(common + flags + ['/Out', str(log)], creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), timeout=300)
        if run.returncode:
            print(log.read_text(encoding='utf-8-sig') if log.exists() else 'No diagnostic log')
            parser.exit(run.returncode, f'1C {step} failed; see {log}\n')
        print(f'1C {step}: OK')
    print('Built:', args.output / f'WirehouseExchange-{version}.cfe')


if __name__ == '__main__':
    main()
