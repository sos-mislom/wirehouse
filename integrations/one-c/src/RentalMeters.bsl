// Native rental meter creation. Included in a separate candidate only after the
// basic profile/reading candidate is accepted; no caller may bypass posting.
Function RentalMeterCoefficient(Contract, Unit, Service, Meter, AtDate)
    // Same native membership used by АР_АктСнятияПоказанийСчетчика. A list
    // coefficient overrides the service-line coefficient; no display-name or
    // default-1 inference may replace a missing physical-counter binding.
    Query = New Query("SELECT ISNULL(L.КоэффициентОтнесенияСчетчика, S.КоэффициентОтнесенияСчетчика) AS Coefficient FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At, Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service) AS S LEFT JOIN Catalog.АР_СпискиСчетчиков.СписокСчетчиков AS L ON S.Счетчик = L.Ref WHERE S.Счетчик = &Meter OR L.Счетчик = &Meter");
    Query.SetParameter("At", EndOfDay(AtDate)); Query.SetParameter("Contract", Contract);
    Query.SetParameter("Unit", Unit); Query.SetParameter("Service", Service); Query.SetParameter("Meter", Meter);
    Rows = Query.Execute().Select();
    If Not Rows.Next() Then Raise "NATIVE_METER_NOT_IN_CONTRACT"; EndIf;
    Coefficient = Rows.Coefficient;
    If Rows.Next() Then Raise "NATIVE_METER_MEMBERSHIP_AMBIGUOUS"; EndIf;
    // In the inspected vendor formula and allocation routines, exactly zero
    // means one. Negative values and values outside the CRM contract reject.
    If Coefficient = 0 Then Coefficient = 1; EndIf;
    If Coefficient <= 0 Or Coefficient > 1000000 Then Raise "NATIVE_METER_COEFFICIENT_UNSUPPORTED"; EndIf;
    Return Coefficient;
EndFunction

Procedure CheckRentalMeterRegistration(Data)
    CheckKeys(Data, "schemaVersion,catalog,binding");
    If Data.schemaVersion <> 1 Then Raise "UNSUPPORTED_SCHEMA"; EndIf;
    Catalog = Data.catalog; Binding = Data.binding;
    CheckKeys(Catalog, "externalId,version,propertyExternalId,unitExternalId,name,resource,scope,serialNumber,initialValue,tariff,active");
    CheckKeys(Binding, "externalId,accountExternalId,initialValue,active");
    CheckText(Catalog.externalId); CheckText(Catalog.name, 300); CheckText(Catalog.propertyExternalId);
    CheckText(Catalog.unitExternalId); CheckText(Binding.accountExternalId);
    If Catalog.version <> 1 Or Catalog.scope <> "individual" Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    If StrSplit("water,electricity,heating", ",").Find(Catalog.resource) = Undefined Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    If TypeOf(Catalog.serialNumber) <> Type("String") Or StrLen(Catalog.serialNumber) > 300 Or TrimAll(Catalog.serialNumber) <> Catalog.serialNumber Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    If TypeOf(Catalog.active) <> Type("Boolean") Or TypeOf(Binding.active) <> Type("Boolean") Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    CheckNumber(Catalog.initialValue); CheckNumber(Binding.initialValue); CheckNumber(Catalog.tariff);
    ValidateRentalReadingInput(Catalog.initialValue, Catalog.initialValue);
    If Catalog.externalId <> Binding.externalId Or Catalog.initialValue <> Binding.initialValue Or Catalog.active <> Binding.active Or Not Catalog.active Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    Try
        Reference = Catalogs["АР_Счетчики"].GetRef(New UUID(Catalog.externalId));
    Except
        Raise "INVALID_METER_REGISTRATION";
    EndTry;
    If NativeId(Reference) <> Catalog.externalId Then Raise "INVALID_METER_REGISTRATION"; EndIf;
EndProcedure

Function RegisterRentalMeter(SourceId, Environment, JSON) Export
    ValidateNativeProfile();
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    Data = Decode(JSON); CheckRentalMeterRegistration(Data);
    Catalog = Data.catalog; Binding = Data.binding;
    BeginTransaction();
    Try
        ScopeLock = New DataLock;
        ScopeLock.Add("InformationRegister.WH_RentalProfiles").Mode = DataLockMode.Exclusive;
        ScopeLock.Lock(); SourceRecord(SourceId, Environment, True);
        Receipt = Record("WH_Inbox", SourceId, "MessageId", "meter-" + Catalog.externalId);
        Hash = Digest(Data);
        If Receipt.Selected() Then
            If Receipt.Environment <> Environment Or Receipt.Kind <> "meter_registrations" Or Receipt.PayloadHash <> Hash Then Raise "MESSAGE_CONFLICT"; EndIf;
            CommitTransaction(); Return Encode(New Structure("accepted,duplicate", True, True));
        EndIf;
        Settings = RentalSettings(SourceId, Environment);
        Unit = RentalSetting(Settings.units, Catalog.unitExternalId);
        If Unit.propertyExternalId <> Catalog.propertyExternalId Then Raise "NATIVE_UNIT_PROPERTY_MISMATCH"; EndIf;
        Account = Record("WH_Accounts", SourceId, "ExternalId", Binding.accountExternalId);
        If Not Account.Selected() Then Raise "ACCOUNT_NOT_FOUND"; EndIf;
        If Account.Status <> "active" Or ISODate(Account.ValidFrom) > CurrentDate() Or (Account.ValidTo <> "" And ISODate(Account.ValidTo) < BegOfDay(CurrentDate())) Then Raise "ACCOUNT_NOT_ACTIVE"; EndIf;
        Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
        If Lease.unitExternalId <> Unit.externalId Then Raise "METER_ACCOUNT_MISMATCH"; EndIf;
        Basis = RentalLeaseDocument(Lease, Settings); VerifyBPContract(Lease.externalId, True);
        // A source must explicitly associate this resource/unit with a native
        // utility service. Do not guess nomenclature from a translated label.
        ServiceId = "";
        For Each Existing In Settings.meters Do
            If Existing.unitExternalId = Unit.externalId And Existing.resource = Catalog.resource Then
                If ServiceId <> "" And ServiceId <> Existing.serviceId Then Raise "NATIVE_RESOURCE_SERVICE_AMBIGUOUS"; EndIf;
                ServiceId = Existing.serviceId;
            EndIf;
            If Existing.externalId = Catalog.externalId Then Raise "METER_IDENTITY_IMMUTABLE"; EndIf;
        EndDo;
        If ServiceId = "" Then Raise "NATIVE_RESOURCE_SERVICE_NOT_CONFIGURED"; EndIf;
        Ref = Catalogs["АР_Счетчики"].GetRef(New UUID(Catalog.externalId));
        If Ref.GetObject() <> Undefined Then Raise "METER_IDENTITY_IMMUTABLE"; EndIf;
        NativeMeter = Catalogs["АР_Счетчики"].CreateItem(); NativeMeter.SetNewObjectRef(Ref);
        NativeMeter.Description = Catalog.name; NativeMeter["НомерСчетчика"] = Catalog.serialNumber;
        If NativeMeter.Description <> Catalog.name Or NativeMeter["НомерСчетчика"] <> Catalog.serialNumber Then Raise "NATIVE_METER_TEXT_TOO_LONG"; EndIf;
        If Not NativeMeter.CheckFilling() Then Raise "NATIVE_METER_DOCUMENT_REJECTED"; EndIf;
        NativeMeter.Write();
        // The vendor's current-state fill preserves amendments and payment
        // terms. Add a second physical counter without retiring the first one.
        Agreement = Documents["АР_ДополнительноеСоглашение"].CreateDocument();
        // SetNewObjectRef reserves identity but .Ref stays empty until Write.
        // Use that exact future reference for the required list document link.
        AgreementReference = Documents["АР_ДополнительноеСоглашение"].GetRef(New UUID);
        Agreement.SetNewObjectRef(AgreementReference);
        Agreement.Date = CurrentDate(); Agreement["ДокументОснование"] = Basis.Ref;
        Agreement["ДоговорКонтрагента"] = Basis["ДоговорКонтрагента"];
        Agreement.ЗаполнитьТекущимиДанными(False);
        Agreement["Комментарий"] = "Wirehouse / " + Catalog.externalId;
        Target = RentalServiceLine(Agreement, "ПеременнаяЧастьАренднойПлаты", Unit.externalId, ServiceId);
        Method = Target["СпособНачисления"];
        If Method.IsEmpty() Or Method["ВариантРасчета"] <> Enums["АР_ВариантыРасчета"]["РасчетПоПроизвольнойФормуле"] Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
        If RentalRate(Target["Ставка"], CurrentDate()) <> Catalog.tariff Then Raise "NATIVE_METER_TARIFF_MISMATCH"; EndIf;
        List = Catalogs["АР_СпискиСчетчиков"].CreateItem();
        List.Owner = Basis["ДоговорКонтрагента"]; List["Документ"] = AgreementReference;
        List.Description = Left("Приборы / " + String(Target["Услуга"]), 50);
        ExistingCounter = Target["Счетчик"];
        If TypeOf(ExistingCounter) = Type("CatalogRef.АР_СпискиСчетчиков") Then
            If ExistingCounter.IsEmpty() Or ExistingCounter.DeletionMark Then Raise "NATIVE_METER_NOT_IN_CONTRACT"; EndIf;
            List["СписокСчетчиков"].Load(ExistingCounter.GetObject()["СписокСчетчиков"].Unload());
        ElsIf TypeOf(ExistingCounter) = Type("CatalogRef.АР_Счетчики") And Not ExistingCounter.IsEmpty() Then
            ExistingRow = List["СписокСчетчиков"].Add(); ExistingRow["Счетчик"] = ExistingCounter;
            ExistingRow["КоэффициентОтнесенияСчетчика"] = Target["КоэффициентОтнесенияСчетчика"];
        Else Raise "NATIVE_METER_NOT_IN_CONTRACT"; EndIf;
        NewRow = List["СписокСчетчиков"].Add(); NewRow["Счетчик"] = NativeMeter.Ref;
        NewRow["КоэффициентОтнесенияСчетчика"] = 1;
        If Not List.CheckFilling() Then Raise "NATIVE_METER_DOCUMENT_REJECTED"; EndIf;
        List.Write(); Target["Счетчик"] = List.Ref;
        If Not Agreement.CheckFilling() Then Raise "NATIVE_METER_DOCUMENT_REJECTED"; EndIf;
        Agreement.Write(DocumentWriteMode.Posting);
        If Not Agreement.Posted Then Raise "NATIVE_METER_DOCUMENT_REJECTED"; EndIf;
        Item = New Structure("externalId,propertyExternalId,unitExternalId,accountExternalId,serviceId,resource,scope,initialValue,active", Catalog.externalId, Catalog.propertyExternalId, Catalog.unitExternalId, Binding.accountExternalId, ServiceId, Catalog.resource, "individual", Catalog.initialValue, True);
        Settings.meters.Add(Item);
        ProfileRow = Record("WH_RentalProfiles", SourceId); ProfileRow.Payload = Encode(Settings); ProfileRow.Write();
        Meter = Record("WH_Meters", SourceId, "ExternalId", Catalog.externalId);
        If Meter.Selected() Then Raise "METER_IDENTITY_IMMUTABLE"; EndIf;
        Meter.Environment = Environment; Meter.AccountExternalId = Binding.accountExternalId;
        Meter.InitialValue = Binding.initialValue; Meter.IsActive = True; Meter.Write();
        Event = Record("WH_WorkEvents", SourceId, "EventKey", "meter-registration:" + Catalog.externalId);
        Event.Environment = Environment; Event.Kind = "meter_registration";
        Event.AccountExternalId = Binding.accountExternalId; Event.PayloadHash = Hash; Event.ReceivedAt = CurrentDate();
        Event.Payload = Encode(New Structure("meterId,documentId,documentKind,posted,effectiveDate,request", NativeId(NativeMeter.Ref), NativeId(Agreement.Ref), "АР_ДополнительноеСоглашение", Agreement.Posted, Format(Agreement.Date, "DF=yyyy-MM-dd"), Data)); Event.Write();
        Receipt.Environment = Environment; Receipt.Kind = "meter_registrations"; Receipt.PayloadHash = Hash;
        Receipt.ReceivedAt = CurrentDate(); Receipt.Write();
        CommitTransaction(); Return Encode(New Structure("accepted,duplicate", True, False));
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndFunction

Function GetNativeMeterRegistration(SourceId, Environment, ExternalId) Export
    SourceRecord(SourceId, Environment); CheckText(ExternalId);
    Row = Record("WH_WorkEvents", SourceId, "EventKey", "meter-registration:" + ExternalId);
    If Not Row.Selected() Then Return "null"; EndIf;
    If Row.Environment <> Environment Or Row.Kind <> "meter_registration" Then Raise "ENVIRONMENT_MISMATCH"; EndIf;
    Result = Decode(Row.Payload);
    Doc = NativeDocument("АР_ДополнительноеСоглашение", Result.documentId);
    Result.posted = Doc.Posted;
    Return Encode(Result);
EndFunction
