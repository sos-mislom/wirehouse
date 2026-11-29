// Inspected target: АрендаИУправлениеНедвижимостью 3.0.211.21/3.3.3.354.
// WH_RentalProfiles selects native GUIDs and explicitly supplies only attributes
// absent from the vendor model. Names, areas, dates, rates and balances are read
// again from native catalogs/documents/registers on every exchange pass.
Procedure CheckRentalItems(Items)
    If TypeOf(Items) <> Type("Array") Or Items.Count() > 10000 Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
    Seen = New Map;
    For Each Item In Items Do
        CheckText(Item.externalId);
        If Seen.Get(Item.externalId) <> Undefined Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        Seen.Insert(Item.externalId, True);
    EndDo;
EndProcedure

Procedure ValidateRentalSettings(Data)
    CheckKeys(Data, "schemaVersion,organizationId,properties,units,leases,meters");
    If Data.schemaVersion <> 1 Then Raise "UNSUPPORTED_SCHEMA"; EndIf;
    Org = NativeReference("Организации", Data.organizationId);
    For Each Kind In StrSplit("properties,units,leases,meters", ",") Do CheckRentalItems(Data[Kind]); EndDo;
    If Data.properties.Count() = 0 Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
    For Each Property In Data.properties Do
        CheckKeys(Property, "externalId,warehouseClass,address");
        CheckText(Property.address, 300);
        If StrSplit("A+,A,B+,B,C,D", ",").Find(Property.warehouseClass) = Undefined Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        Root = NativeReference("АР_ОбъектыАренды", Property.externalId);
        NativePositiveArea(Root["ЗначениеХарактеристики"]);
    EndDo;
    For Each Unit In Data.units Do
        CheckKeys(Unit, "externalId,propertyExternalId,type,entrance");
        RentalSetting(Data.properties, Unit.propertyExternalId);
        If StrSplit("warm,cold,freezer,open,office", ",").Find(Unit.type) = Undefined Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        If TypeOf(Unit.entrance) <> Type("String") Or StrLen(Unit.entrance) > 300 Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        Native = NativeReference("АР_ОбъектыАренды", Unit.externalId);
        NativePositiveArea(Native["ЗначениеХарактеристики"]);
        Parent = Native.Parent; Found = False;
        For Level = 1 To 100 Do
            If Parent.IsEmpty() Then Break; EndIf;
            If NativeId(Parent) = Unit.propertyExternalId Then Found = True; Break; EndIf;
            Parent = Parent.Parent;
        EndDo;
        If Not Found Then Raise "NATIVE_UNIT_PROPERTY_MISMATCH"; EndIf;
    EndDo;
    For Each Lease In Data.leases Do
        CheckKeys(Lease, "externalId,unitExternalId,rentalDocumentId,baseRentServiceId,indexationPct");
        RentalSetting(Data.units, Lease.unitExternalId);
        CheckNumber(Lease.indexationPct);
        If Lease.indexationPct > 100 Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        NativeReference("Номенклатура", Lease.baseRentServiceId);
        RentalLeaseDocument(Lease, Data);
    EndDo;
    For Each Meter In Data.meters Do
        CheckKeys(Meter, "externalId,propertyExternalId,unitExternalId,accountExternalId,serviceId,resource,scope,initialValue,active");
        RentalSetting(Data.properties, Meter.propertyExternalId);
        If Meter.unitExternalId <> Undefined Then
            Unit = RentalSetting(Data.units, Meter.unitExternalId);
            If Unit.propertyExternalId <> Meter.propertyExternalId Then Raise "NATIVE_UNIT_PROPERTY_MISMATCH"; EndIf;
        EndIf;
        If StrSplit("water,electricity,heating", ",").Find(Meter.resource) = Undefined Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        If Meter.scope <> "individual" And Meter.scope <> "common" Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        If Meter.scope = "individual" And Meter.unitExternalId = Undefined Then Raise "INVALID_RENTAL_SCOPE"; EndIf;
        If Meter.scope = "common" Then
            If Meter.accountExternalId <> Undefined Or Meter.unitExternalId <> Undefined Then Raise "NATIVE_COMMON_ACCOUNT_FORBIDDEN"; EndIf;
        Else CheckText(Meter.accountExternalId); EndIf;
        CheckNumber(Meter.initialValue);
        If TypeOf(Meter.active) <> Type("Boolean") Then Raise "INVALID_ACTIVE_FLAG"; EndIf;
        NativeReference("АР_Счетчики", Meter.externalId);
        NativeReference("Номенклатура", Meter.serviceId);
    EndDo;
EndProcedure

Function RentalLeaseDocument(Lease, Settings, AllowDeleted = False)
    Contract = NativeContract(Lease.externalId, AllowDeleted);
    RequireRentalRuble(Contract["ВалютаВзаиморасчетов"]);
    If Not Contract["АР_АрендныйДоговор"] Then Raise "NATIVE_RENTAL_CONTRACT_REQUIRED"; EndIf;
    If NativeId(Contract["Организация"]) <> Settings.organizationId Then Raise "ACCOUNT_ORGANIZATION_MISMATCH"; EndIf;
    Doc = NativeDocument("АР_ЗаключениеДоговораАренды", Lease.rentalDocumentId);
    If Not Doc.Posted Then Raise "NATIVE_RENTAL_CONTRACT_NOT_POSTED"; EndIf;
    If Doc["ДоговорКонтрагента"] <> Contract.Ref Or Doc["Контрагент"] <> Contract.Owner Or Doc["Организация"] <> Contract["Организация"] Then Raise "NATIVE_RENTAL_CONTRACT_MISMATCH"; EndIf;
    Objects = New Map;
    For Each Section In StrSplit("ПостояннаяЧастьАренднойПлаты,ПеременнаяЧастьАренднойПлаты", ",") Do
        For Each Line In Doc[Section] Do
            If Not Line["ОбъектАренды"].IsEmpty() Then Objects.Insert(NativeId(Line["ОбъектАренды"]), True); EndIf;
        EndDo;
    EndDo;
    If Objects.Count() <> 1 Then Raise "NATIVE_MULTI_UNIT_CONTRACT_UNSUPPORTED"; EndIf;
    If Objects.Get(Lease.unitExternalId) = Undefined Then Raise "NATIVE_LEASE_UNIT_MISMATCH"; EndIf;
    Return Doc;
EndFunction

Function RentalStatementData(SourceId, AccountExternalId, Period, Settings)
    Account = Record("WH_Accounts", SourceId, "ExternalId", AccountExternalId);
    If Not Account.Selected() Then Raise "ACCOUNT_NOT_FOUND"; EndIf;
    Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
    RentalHistoricalLeaseDocument(Lease, Settings);
    StartDate = ISODate(Period + "-01"); EndDate = EndOfMonth(StartDate);
    // Native mutual settlements are per contract. Until native LS-level
    // analytics are configured, two overlapping LS must never duplicate them.
    Query = New Query("SELECT COUNT(*) AS Quantity FROM InformationRegister.WH_Accounts WHERE SourceId = &SourceId AND LeaseExternalId = &Lease AND ExternalId <> &Account AND ValidFrom <= &EndDate AND (ValidTo = """" OR ValidTo >= &StartDate)");
    Query.SetParameter("SourceId", SourceId); Query.SetParameter("Lease", Account.LeaseExternalId);
    Query.SetParameter("Account", AccountExternalId); Query.SetParameter("EndDate", Format(EndDate, "DF=yyyy-MM-dd"));
    Query.SetParameter("StartDate", Format(StartDate, "DF=yyyy-MM-dd")); Rows = Query.Execute().Select(); Rows.Next();
    If Rows.Quantity <> 0 Then Raise "NATIVE_ACCOUNT_ANALYTICS_AMBIGUOUS"; EndIf;
    Contract = NativeReference("ДоговорыКонтрагентов", Account.LeaseExternalId, True);
    Org = NativeReference("Организации", Settings.organizationId, True);
    Query.Text = "SELECT Период, Регистратор, НомерСтроки, ВидДвижения, Сумма, УслугаАренды FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Активность AND Организация = &Org AND ДоговорКонтрагента = &Contract AND NOT Депозит AND Период <= &End ORDER BY Период, Регистратор, НомерСтроки";
    Query.SetParameter("Org", Org.Ref); Query.SetParameter("Contract", Contract.Ref); Query.SetParameter("End", EndDate);
    Rows = Query.Execute().Select(); Opening = 0; Charged = 0; Paid = 0; Closing = 0; Lines = New Array;
    ChargeKinds = StrSplit("АР_НачислениеАренднойПлаты,АР_НачислениеПени,РеализацияТоваровУслуг,КорректировкаРеализации", ",");
    PaymentKinds = StrSplit("ПоступлениеНаРасчетныйСчет,ПриходныйКассовыйОрдер,ОплатаПлатежнойКартой,СписаниеСРасчетногоСчета,РасходныйКассовыйОрдер", ",");
    While Rows.Next() Do
        Delta = ?(Rows["ВидДвижения"] = AccumulationRecordType.Receipt, Rows["Сумма"], -Rows["Сумма"]);
        Closing = Closing + Delta;
        If Rows["Период"] < StartDate Then Opening = Opening + Delta; Continue; EndIf;
        Kind = Rows["Регистратор"].Metadata().Name;
        If ChargeKinds.Find(Kind) <> Undefined Then
            Charged = Charged + Delta;
            Service = TrimAll(String(Rows["УслугаАренды"]));
            If Service = "" Then Service = String(Rows["Регистратор"]); EndIf;
            Line = New Structure("service,amount,externalId,status", Left(Service, 300), Delta, NativeId(Rows["Регистратор"]) + ":" + Format(Rows["НомерСтроки"], "NG=0"), "active"); Lines.Add(Line);
        ElsIf PaymentKinds.Find(Kind) <> Undefined Then Paid = Paid - Delta;
        Else Raise "UNMAPPED_RENTAL_MOVEMENT"; EndIf;
    EndDo;
    If Opening + Charged - Paid <> Closing Then Raise "ACCOUNTING_BALANCE_MISMATCH"; EndIf;
    If Lines.Count() > 500 Then Raise "STATEMENT_LINE_LIMIT"; EndIf;
    Return Snapshot(SourceId, "statements", New Structure("externalId,accountExternalId,period,opening,charged,paid,closing,lines,version", AccountExternalId + ":" + Period, AccountExternalId, Period, Opening, Charged, Paid, Closing, Lines, 1));
EndFunction

Function RentalLatestReading(Contract, Meter, AllLatestCandidates = False)
    Query = New Query("SELECT TOP 1 D.Ссылка AS Document, D.ОкончаниеПериода AS PeriodEnd, D.Дата AS DocumentDate, T.ПоказаниеНаКонецПериода AS Value FROM Document.АР_АктСнятияПоказанийСчетчика.Показания AS T INNER JOIN Document.АР_АктСнятияПоказанийСчетчика AS D ON T.Ссылка = D.Ссылка WHERE D.Проведен AND NOT D.ПометкаУдаления AND T.Счетчик = &Meter AND (D.ДоговорКонтрагента = &Contract OR T.ДоговорКонтрагента = &Contract) ORDER BY D.ОкончаниеПериода DESC, D.Дата DESC, D.Ссылка DESC");
    If AllLatestCandidates Then Query.Text = StrReplace(Query.Text, "SELECT TOP 1 ", "SELECT DISTINCT TOP 10001 "); EndIf;
    Query.SetParameter("Contract", Contract); Query.SetParameter("Meter", Meter);
    Return Query.Execute().Select();
EndFunction

Procedure StoreRentalReading(SourceId, Environment, Data, AllowNativeCommonCandidate = False)
    Settings = RentalSettings(SourceId, Environment);
    Meter = RentalSetting(Settings.meters, Data.meterExternalId);
    ValidateRentalReadingInput(Data.previous, Data.value);
    If Meter.scope = "common" Then
        // Real vendor allocation and replay/history preservation passed the
        // copied-base acceptance; both normal and candidate paths share it.
        StoreRentalCommonReading(SourceId, Environment, Data, Settings, Meter);
        Return;
    EndIf;
    Account = Record("WH_Accounts", SourceId, "ExternalId", Data.accountExternalId);
    Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
    If Lease.unitExternalId <> Meter.unitExternalId Then Raise "METER_ACCOUNT_MISMATCH"; EndIf;
    Basis = RentalLeaseDocument(Lease, Settings); Contract = NativeContract(Lease.externalId);
    NativeMeter = NativeReference("АР_Счетчики", Meter.externalId);
    StartDate = ISODate(Data.period + "-01"); EndDate = EndOfMonth(StartDate);
    NativeStart = StartDate;
    Registration = Record("WH_WorkEvents", SourceId, "EventKey", "meter-registration:" + Meter.externalId);
    If Registration.Selected() Then
        Effective = ISODate(Decode(Registration.Payload).effectiveDate);
        If EndDate < Effective Then Raise "NATIVE_METER_NOT_COMMISSIONED"; EndIf;
        If NativeStart < Effective Then NativeStart = Effective; EndIf;
    EndIf;
    Previous = RentalLatestReading(Contract.Ref, NativeMeter.Ref);
    Expected = Meter.initialValue;
    If Previous.Next() Then
        If Previous.PeriodEnd >= StartDate Then Raise "NATIVE_PERIOD_ALREADY_RECORDED"; EndIf;
        Expected = Previous.Value;
    EndIf;
    If Expected <> Data.previous Then Raise "PREVIOUS_READING_CONFLICT"; EndIf;
    Link = Record("WH_NativeReadings", SourceId, "SubmissionId", Data.submissionId);
    If Link.Selected() Then Raise "SUBMISSION_CONFLICT"; EndIf;
    Doc = Documents["АР_АктСнятияПоказанийСчетчика"].CreateDocument();
    // Apply actual metadata FillFromFillingValue defaults, including the
    // required legacy operation enum; never suppress CheckFilling fields.
    Doc.Fill(New Structure("Организация,Контрагент,ДоговорКонтрагента", Contract["Организация"], Contract.Owner, Contract.Ref));
    Doc.Date = ?(EndDate < CurrentDate(), EndDate, CurrentDate());
    Doc["Организация"] = Contract["Организация"]; Doc["Контрагент"] = Contract.Owner;
    Doc["ДоговорКонтрагента"] = Contract.Ref; Doc["ДокументОснование"] = Basis.Ref;
    Doc["НачалоПериода"] = NativeStart; Doc["ОкончаниеПериода"] = EndDate;
    Doc["СпособЗаполнения"] = 1; Doc["РучнаяКорректировка"] = False;
    Doc["ВидПериода"] = Enums["ДоступныеПериодыОтчета"]["ПроизвольныйПериод"];
    Doc["Комментарий"] = "Wirehouse " + SourceId + " / " + Data.submissionId;
    // Vendor fill reads the actual Ставки/Статусы slices, resolves direct and
    // list meters, coefficients and in-period tariff changes. Never manufacture
    // membership from a WH mapping: an unmatched native line must reject.
    Doc.ЗаполнитьСтрокиПоказания();
    NativeLines = Doc["Показания"].Unload();
    UnitRef = NativeReference("АР_ОбъектыАренды", Lease.unitExternalId).Ref;
    ServiceRef = NativeReference("Номенклатура", Meter.serviceId).Ref;
    Selected = NativeLines.FindRows(New Structure("ОбъектАренды,Услуга,Счетчик", UnitRef, ServiceRef, NativeMeter.Ref));
    If Selected.Count() = 0 Then Raise "NATIVE_METER_NOT_IN_CONTRACT"; EndIf;
    // One cumulative observation cannot be silently split among mid-month
    // rate/contract intervals. That needs additional dated observations.
    If Selected.Count() <> 1 Then Raise "NATIVE_READING_INTERVAL_AMBIGUOUS"; EndIf;
    Doc["Показания"].Clear(); Line = Doc["Показания"].Add();
    FillPropertyValues(Line, Selected[0]);
    Line["Контрагент"] = Contract.Owner; Line["ДоговорКонтрагента"] = Contract.Ref;
    Line["ПоказаниеНаНачалоПериода"] = Data.previous; Line["ПоказаниеНаКонецПериода"] = Data.value;
    ExpectedCoefficient = ValidateRentalReadingLine(Line, Data.previous, Data.value);
    // The exported native routine supplies the full formula context, including
    // rent totals, area, dates and exchange rates. CRM never calculates money.
    Doc.РассчитатьСтрокуПоФормуле(Line);
    If ValidateRentalReadingLine(Line, Data.previous, Data.value) <> ExpectedCoefficient Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
    If Not Line["ЕстьФормула"] Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
    If Not Doc.CheckFilling() Then Raise "NATIVE_READING_DOCUMENT_REJECTED"; EndIf;
    // Never DataExchange.Load or manual register writes: vendor posting rules
    // generate АР_НачисленияПоТарифицируемымУслугам inside ApplyMessage's transaction.
    Doc.Write(DocumentWriteMode.Posting);
    If Not Doc.Posted Then Raise "NATIVE_READING_DOCUMENT_REJECTED"; EndIf;
    ValidateRentalIndividualMovements(Doc, Line);
    Link.DocumentId = NativeId(Doc.Ref); Link.ReceivedAt = CurrentDate(); Link.Write();
EndProcedure

Function GetNativeReading(SourceId, Environment, SubmissionId) Export
    SourceRecord(SourceId, Environment); CheckText(SubmissionId);
    Link = Record("WH_NativeReadings", SourceId, "SubmissionId", SubmissionId);
    If Not Link.Selected() Then Return "null"; EndIf;
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    Doc = NativeDocument("АР_АктСнятияПоказанийСчетчика", Link.DocumentId);
    Observation = Record("WH_Readings", SourceId, "SubmissionId", SubmissionId);
    If Observation.Selected() Then
        Settings = RentalSettings(SourceId, Environment);
        Meter = RentalSetting(Settings.meters, Observation.MeterExternalId);
        If Meter.scope = "common" Then Return RentalCommonReadingProof(SourceId, Environment, SubmissionId, Doc); EndIf;
    EndIf;
    If Doc["Показания"].Count() <> 1 Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Line = Doc["Показания"][0];
    Movements = ValidateRentalIndividualMovements(Doc, Line);
    Coefficient = ?(Line["КоэффициентОтнесенияСчетчика"] = 0, 1, Line["КоэффициентОтнесенияСчетчика"]);
    Return Encode(New Structure("submissionId,documentId,documentKind,number,date,posted,contractId,meterId,unitId,previous,value,registerRows,coefficient,consumption,amount,quantityDecimalPlaces", SubmissionId, Link.DocumentId, "АР_АктСнятияПоказанийСчетчика", Doc.Number, Format(Doc.Date, "DF=yyyy-MM-dd"), Doc.Posted, NativeId(Doc["ДоговорКонтрагента"]), NativeId(Line["Счетчик"]), NativeId(Line["ОбъектАренды"]), Line["ПоказаниеНаНачалоПериода"], Line["ПоказаниеНаКонецПериода"], Movements.registerRows, Coefficient, Movements.consumption, Movements.amount, RentalQuantityDecimalPlaces()));
EndFunction

Procedure ConfigureRentalSource(SourceId, Environment, JSON) Export
    RentalLifecycleRequireOperator(True);
    ValidateNativeProfile();
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    RequireRentalContractAnalytics();
    Settings = Decode(JSON); ValidateRentalSettings(Settings);
    BeginTransaction();
    Try
        // Profile selection is global to this infobase. Serialize the scope
        // check so two independently configured sources cannot claim the same
        // native property, unit, contract or physical meter concurrently.
        ScopeLock = New DataLock;
        ScopeLock.Add("InformationRegister.WH_RentalProfiles").Mode = DataLockMode.Exclusive;
        ScopeLock.Lock();
        SourceRecord(SourceId, Environment, True);
        OtherSources = QueryRows("SELECT SourceId, Payload FROM InformationRegister.WH_RentalProfiles WHERE SourceId <> &SourceId", SourceId);
        Used = New Map;
        While OtherSources.Next() Do
            If RentalSourceIsRetired(OtherSources.SourceId) Then Continue; EndIf;
            Other = Decode(OtherSources.Payload);
            For Each Kind In StrSplit("properties,units,leases,meters", ",") Do
                For Each Item In Other[Kind] Do Used.Insert(Kind + ":" + Item.externalId, True); EndDo;
            EndDo;
        EndDo;
        For Each Kind In StrSplit("properties,units,leases,meters", ",") Do
            For Each Item In Settings[Kind] Do
                If Used.Get(Kind + ":" + Item.externalId) <> Undefined Then Raise "NATIVE_SOURCE_SCOPE_CONFLICT"; EndIf;
            EndDo;
        EndDo;
        Row = Record("WH_RentalProfiles", SourceId);
        If Row.Selected() Then
            Previous = Decode(Row.Payload);
            If Previous.organizationId <> Settings.organizationId Then Raise "NATIVE_SOURCE_IDENTITY_IMMUTABLE"; EndIf;
            // Configured native identities may be added and their supplementary
            // labels updated; removal/reparenting must not strand old history.
            For Each Kind In StrSplit("properties,units,leases,meters", ",") Do
                For Each Old In Previous[Kind] Do
                    Next = RentalSetting(Settings[Kind], Old.externalId);
                    If Kind = "units" And Old.propertyExternalId <> Next.propertyExternalId Then Raise "NATIVE_SOURCE_IDENTITY_IMMUTABLE"; EndIf;
                    If Kind = "leases" And (Old.unitExternalId <> Next.unitExternalId Or Old.rentalDocumentId <> Next.rentalDocumentId) Then Raise "NATIVE_SOURCE_IDENTITY_IMMUTABLE"; EndIf;
                    If Kind = "meters" And (Old.unitExternalId <> Next.unitExternalId Or Old.propertyExternalId <> Next.propertyExternalId Or Old.accountExternalId <> Next.accountExternalId Or Old.serviceId <> Next.serviceId) Then Raise "NATIVE_SOURCE_IDENTITY_IMMUTABLE"; EndIf;
                EndDo;
            EndDo;
        Else
            For Each Name In StrSplit("WH_Accounts,WH_Inbox,WH_Outbox,WH_Readings,WH_WorkEvents,WH_Catalog,WH_Snapshots,WH_Streams,WH_Finance,WH_ActDocuments,WH_Demos,WH_MeterBindings,WH_Meters,WH_NativeReadings", ",") Do
                Rows = QueryRows("SELECT COUNT(*) AS Quantity FROM InformationRegister." + Name + " WHERE SourceId = &SourceId", SourceId);
                Rows.Next();
                If Rows.Quantity <> 0 Then Raise "NATIVE_SOURCE_HAS_HISTORY"; EndIf;
            EndDo;
        EndIf;
        Row.Environment = Environment; Row.ConfigurationName = Metadata.Name;
        Row.ConfigurationVersion = Metadata.Version; Row.Payload = Encode(Settings); Row.Write();
        CommitTransaction();
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndProcedure

Function RentalRate(Value, AsOf)
    If TypeOf(Value) = Type("Number") Then CheckNumber(Value); Return Value; EndIf;
    If TypeOf(Value) <> Type("CatalogRef.АР_ГрафикиИзмененияСтавокНаУслуги") Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
    Graph = Value.GetObject();
    If Graph = Undefined Or Graph.DeletionMark Or Graph["ГрафикСтавок"].Count() = 0 Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
    // The vendor graph contains absolute tariffs, not percentages.
    Rate = Graph["ГрафикСтавок"][0]["Ставка"];
    For Each Line In Graph["ГрафикСтавок"] Do
        If Line["Дата"] <= AsOf Then Rate = Line["Ставка"]; Else Break; EndIf;
    EndDo;
    CheckNumber(Rate); Return Rate;
EndFunction

Function RentalServiceLine(Doc, SectionName, UnitId, ServiceId)
    Result = Undefined;
    For Each Line In Doc[SectionName] Do
        If NativeId(Line["ОбъектАренды"]) = UnitId And NativeId(Line["Услуга"]) = ServiceId Then
            If Result <> Undefined Then Raise "NATIVE_RENT_RATE_AMBIGUOUS"; EndIf;
            Result = Line;
        EndIf;
    EndDo;
    If Result = Undefined Then Raise "NATIVE_RENT_SERVICE_NOT_FOUND"; EndIf;
    Return Result;
EndFunction

Function RentalPropertyData(SourceId, Item, Settings)
    Native = NativeReference("АР_ОбъектыАренды", Item.externalId);
    Total = Native["ЗначениеХарактеристики"]; NativePositiveArea(Total);
    Rentable = 0;
    For Each Unit In Settings.units Do
        If Unit.propertyExternalId = Item.externalId Then Rentable = Rentable + RentalHistoricalUnitArea(SourceId, Unit.externalId); EndIf;
    EndDo;
    If Rentable > Total Then Raise "NATIVE_PROPERTY_AREA_MISMATCH"; EndIf;
    Return New Structure("externalId,version,name,address,totalArea,rentableArea,warehouseClass", Item.externalId, 1, TrimAll(Native.Description), Item.address, Total, Rentable, Item.warehouseClass);
EndFunction

Function RentalUnitData(Item)
    Native = NativeReference("АР_ОбъектыАренды", Item.externalId);
    Building = "";
    Floor = Native["ЗданиеИЭтаж"];
    If Not Floor.IsEmpty() Then
        If Not Floor.Parent.IsEmpty() Then Building = TrimAll(Floor.Parent.Description); Else Building = TrimAll(Floor.Description); EndIf;
    EndIf;
    Return New Structure("externalId,version,propertyExternalId,number,floor,area,type,building,entrance", Item.externalId, 1, Item.propertyExternalId, TrimAll(Native["НомерОбъекта"]), Native["Этаж"], Native["ЗначениеХарактеристики"], Item.type, Building, Item.entrance);
EndFunction

Function RentalLeaseData(Item, Settings)
    Basis = RentalLeaseDocument(Item, Settings); Contract = NativeContract(Item.externalId);
    Doc = RentalCurrentStatusDocument(Contract.Ref, CurrentDate(), Basis);
    Unit = NativeReference("АР_ОбъектыАренды", Item.unitExternalId, True);
    Service = NativeReference("Номенклатура", Item.baseRentServiceId, True);
    CurrentRate = RentalCurrentRate(Contract.Ref, Unit.Ref, Service.Ref, CurrentDate());
    Rate = RentalMonthlyRatePerArea(Contract, Unit, CurrentRate, CurrentDate());
    If Doc["СуммаЗалога"] <> 0 Then RequireRentalRuble(Doc["ВалютаДепозита"]); EndIf;
    StartDate = Basis["ДатаЗаключенияДоговора"];
    EndDate = RentalEffectiveEndDate(Basis.Ref, Contract.Ref, Unit.Ref, Service.Ref, CurrentDate(), Doc["ДатаОкончанияДоговора"]);
    Stage = "formed";
    If Contract["ДоговорЗакрыт"] Or EndDate < BegOfDay(CurrentDate()) Then Stage = "terminated";
    ElsIf Contract["ДоговорПодписан"] Then Stage = ?(StartDate <= CurrentDate(), "active", "signed"); EndIf;
    Return New Structure("externalId,version,tenantExternalId,unitExternalId,contractNumber,startDate,endDate,stage,ratePerSqm,deposit,indexationPct", Item.externalId, 1, NativeId(Contract.Owner), Item.unitExternalId, TrimAll(Contract["Номер"]), Format(StartDate, "DF=yyyy-MM-dd"), Format(EndDate, "DF=yyyy-MM-dd"), Stage, Rate, Doc["СуммаЗалога"], Item.indexationPct);
EndFunction

Function RentalMeterData(SourceId, Item, Settings)
    Native = NativeReference("АР_Счетчики", Item.externalId, True);
    If Item.scope = "common" Then
        Data = RentalCommonMeterData(Item, Native);
        Confirmed = RentalConfirmedReading(Item, Settings);
        If Confirmed <> Undefined Then Data.Insert("confirmedReading", Confirmed); EndIf;
        Data.Insert("decimalPlaces", RentalReadingDecimalPlaces());
        Return Data;
    EndIf;
    Account = Record("WH_Accounts", SourceId, "ExternalId", Item.accountExternalId);
    If Not Account.Selected() Then Raise "ACCOUNT_NOT_FOUND"; EndIf;
    Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
    RentalLeaseDocument(Lease, Settings, True);
    If Item.scope = "individual" And Item.unitExternalId <> Lease.unitExternalId Then Raise "METER_ACCOUNT_MISMATCH"; EndIf;
    Unit = NativeReference("АР_ОбъектыАренды", Lease.unitExternalId, True);
    Service = NativeReference("Номенклатура", Item.serviceId, True);
    Contract = NativeContract(Lease.externalId, True);
    CurrentRate = RentalCurrentRate(Contract.Ref, Unit.Ref, Service.Ref, CurrentDate());
    Method = CurrentRate.method.GetObject();
    If Method = Undefined Or Method.DeletionMark Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
    RequireRentalRuble(Method["Валюта"]);
    Tariff = RentalRate(CurrentRate.rate, CurrentDate());
    SourceLive = Not Contract.DeletionMark And Not Unit.DeletionMark And Not Service.DeletionMark;
    Ended = True;
    If SourceLive Then Ended = RentalLeaseHasEnded(Lease, Settings, CurrentDate()); EndIf;
    Data = New Structure("externalId,version,propertyExternalId,unitExternalId,name,resource,scope,serialNumber,initialValue,tariff,active", Item.externalId, 1, Item.propertyExternalId, Item.unitExternalId, TrimAll(Native.Description), Item.resource, Item.scope, TrimAll(Native["НомерСчетчика"]), Item.initialValue, Tariff, Item.active And Not Native.DeletionMark And Account.Status = "active" And Not Ended);
    // For a shared physical counter, per-contract allocation coefficients are
    // separate native facts; one anchor account cannot stand in for them all.
    If Item.scope = "individual" Then Data.Insert("coefficient", RentalMeterCoefficient(Contract.Ref, Unit.Ref, Service.Ref, Native.Ref, CurrentDate())); EndIf;
    Confirmed = RentalConfirmedReading(Item, Settings, Contract);
    If Confirmed <> Undefined Then Data.Insert("confirmedReading", Confirmed); EndIf;
    Data.Insert("decimalPlaces", RentalReadingDecimalPlaces());
    Return Data;
EndFunction

Function RentalTenantData(ExternalId)
    Native = NativeReference("Контрагенты", ExternalId);
    Data = New Structure("externalId,version,name,inn,contactName,phone,email", ExternalId, 1, TrimAll(Native.Description), TrimAll(Native["ИНН"]), "", "", "");
    PrimaryContact = Native["ОсновноеКонтактноеЛицо"];
    If ValueIsFilled(PrimaryContact) Then
        ContactObject = PrimaryContact.GetObject();
        If ContactObject <> Undefined And Not ContactObject.DeletionMark Then
            If ContactObject["ОбъектВладелец"] <> Native.Ref Then Raise "NATIVE_COUNTERPARTY_CONTACT_OWNER_MISMATCH"; EndIf;
            Data.contactName = TrimAll(ContactObject.Description);
        EndIf;
    EndIf;
    For Each Contact In Native["КонтактнаяИнформация"] Do
        If Contact["Тип"] = Enums["ТипыКонтактнойИнформации"]["Телефон"] Then
            Data.phone = StrReplace(StrReplace(StrReplace(StrReplace(TrimAll(Contact["НомерТелефона"]), " ", ""), "-", ""), "(", ""), ")", "");
        ElsIf Contact["Тип"] = Enums["ТипыКонтактнойИнформации"]["АдресЭлектроннойПочты"] Then Data.email = TrimAll(Contact["АдресЭП"]); EndIf;
    EndDo;
    Return Data;
EndFunction

Function RentalBuildItems(SourceId, Environment, Kind)
    Settings = RentalSettings(SourceId, Environment); Items = New Array;
    If Kind = "accounts" Then
        Rows = QueryRows("SELECT * FROM InformationRegister.WH_Accounts WHERE SourceId = &SourceId ORDER BY ExternalId", SourceId);
        While Rows.Next() Do
            Lease = RentalSetting(Settings.leases, Rows.LeaseExternalId);
            Data = AccountData(Rows);
            NativeLease = RentalCatalogTombstone(SourceId, "leases", Lease.externalId);
            DeletedLease = NativeLease <> Undefined;
            If Not DeletedLease Then NativeLease = RentalLeaseData(Lease, Settings); EndIf;
            If NativeLease.stage = "terminated" Or DeletedLease Then
                Data.status = "closed";
                If Not DeletedLease Then
                    If Data.validTo = Undefined Or Data.validTo > NativeLease.endDate Then Data.validTo = NativeLease.endDate; EndIf;
                EndIf;
            EndIf;
            Items.Add(Snapshot(SourceId, Kind, Data));
        EndDo;
    ElsIf Kind = "statements" Then
        Rows = QueryRows("SELECT AccountExternalId, Payload FROM InformationRegister.WH_Finance WHERE SourceId = &SourceId ORDER BY AccountExternalId", SourceId);
        While Rows.Next() Do
            Finance = Decode(Rows.Payload); Period = ISODate(Finance.period + "-01"); Count = 0;
            If Period > BegOfMonth(CurrentDate()) Then Raise "STATEMENT_PERIOD_IN_FUTURE"; EndIf;
            While Period <= BegOfMonth(CurrentDate()) Do
                Items.Add(RentalStatementData(SourceId, Rows.AccountExternalId, Format(Period, "DF=yyyy-MM"), Settings));
                Period = AddMonth(Period, 1); Count = Count + 1;
                If Count > 120 Then Raise "STATEMENT_HISTORY_LIMIT"; EndIf;
            EndDo;
        EndDo;
    ElsIf Kind = "tenants" Then
        Seen = New Map;
        For Each Lease In Settings.leases Do
            Contract = Catalogs["ДоговорыКонтрагентов"].GetRef(New UUID(Lease.externalId)).GetObject();
            If Contract = Undefined Then ExternalId = RentalLastCatalogSnapshot(SourceId, "leases", Lease.externalId).tenantExternalId;
            Else ExternalId = NativeId(Contract.Owner); EndIf;
            If Seen.Get(ExternalId) = Undefined Then
                Data = RentalCatalogTombstone(SourceId, Kind, ExternalId);
                If Data = Undefined Then Data = RentalTenantData(ExternalId); EndIf;
                Items.Add(Snapshot(SourceId, Kind, Data)); Seen.Insert(ExternalId, True);
            EndIf;
        EndDo;
    Else
        For Each Item In Settings[Kind] Do
            Data = RentalCatalogTombstone(SourceId, Kind, Item.externalId);
            If Data <> Undefined Then Items.Add(Snapshot(SourceId, Kind, Data)); Continue; EndIf;
            If Kind = "properties" Then Data = RentalPropertyData(SourceId, Item, Settings);
            ElsIf Kind = "units" Then Data = RentalUnitData(Item);
            ElsIf Kind = "leases" Then Data = RentalLeaseData(Item, Settings);
            ElsIf Kind = "meters" Then Data = RentalMeterData(SourceId, Item, Settings);
            Else Raise "UNSUPPORTED_KIND"; EndIf;
            Items.Add(Snapshot(SourceId, Kind, Data));
        EndDo;
    EndIf;
    Return Items;
EndFunction
