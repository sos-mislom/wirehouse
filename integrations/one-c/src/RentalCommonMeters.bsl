// Reviewed next candidate only: real vendor common-meter distribution.
// No equal/area division and no manual accounting/accumulation movements.
Function RentalCommonBinding(SourceId, Environment, ExternalId)
    If NativeProfileKey() <> "rentestate30" Then Return False; EndIf;
    Settings = RentalSettings(SourceId, Environment);
    Meter = RentalSetting(Settings.meters, ExternalId);
    If Meter.scope <> "common" Then Return False; EndIf;
    If Meter.accountExternalId <> Undefined Or Meter.unitExternalId <> Undefined Then Raise "NATIVE_COMMON_ACCOUNT_FORBIDDEN"; EndIf;
    RentalSetting(Settings.properties, Meter.propertyExternalId);
    Return True;
EndFunction

Function RentalCommonMeterData(Item, Native)
    // Per-contract tariffs/coefficients are native allocation facts, not one
    // physical device tariff. Zero explicitly means no CRM-side pricing.
    Return New Structure("externalId,version,propertyExternalId,unitExternalId,name,resource,scope,serialNumber,initialValue,tariff,active", Item.externalId, 1, Item.propertyExternalId, Undefined, TrimAll(Native.Description), Item.resource, "common", TrimAll(Native["НомерСчетчика"]), Item.initialValue, 0, Item.active And Not Native.DeletionMark);
EndFunction

Function ApplyCommonReadingCandidate(SourceId, Environment, JSON) Export
    If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_ADMIN_REQUIRED"; EndIf;
    ValidateNativeProfile();
    If NativeProfileKey() <> "rentestate30" Or Environment <> "test" Then Raise "NATIVE_COMMON_ACCEPTANCE_TEST_ONLY"; EndIf;
    Message = Decode(JSON); CheckKeys(Message, "messageId,kind,payload");
    If Message.kind <> "readings" Then Raise "UNSUPPORTED_KIND"; EndIf;
    Settings = RentalSettings(SourceId, Environment);
    Meter = RentalSetting(Settings.meters, Message.payload.meterExternalId);
    If Meter.scope <> "common" Then Raise "NATIVE_COMMON_METER_REQUIRED"; EndIf;
    // Reuse the exact source lock, receipt hash, WH observation transaction,
    // commit-before-return and replay behavior of the ordinary message ABI.
    Return ApplyMessageCore(SourceId, Environment, JSON, True);
EndFunction

Function RentalCommonPrevious(MeterRef, StartDate, InitialValue)
    Query = New Query("SELECT TOP 10001 D.ОкончаниеПериода AS PeriodEnd, T.ПоказаниеНаКонецПериода AS Value FROM Document.АР_АктСнятияПоказанийСчетчика.Показания AS T INNER JOIN Document.АР_АктСнятияПоказанийСчетчика AS D ON T.Ref = D.Ref WHERE D.Posted AND NOT D.DeletionMark AND T.Счетчик = &Meter ORDER BY D.ОкончаниеПериода DESC, D.Date DESC, D.Ref DESC");
    Query.SetParameter("Meter", MeterRef); Rows = Query.Execute().Select();
    If Not Rows.Next() Then Return InitialValue; EndIf;
    LastPeriod = Rows.PeriodEnd; Expected = Rows.Value; Count = 1;
    If LastPeriod >= StartDate Then Raise "NATIVE_PERIOD_ALREADY_RECORDED"; EndIf;
    While Rows.Next() Do
        If Rows.PeriodEnd <> LastPeriod Then Break; EndIf;
        Count = Count + 1;
        If Count > 10000 Or Rows.Value <> Expected Then Raise "NATIVE_COMMON_PREVIOUS_AMBIGUOUS"; EndIf;
    EndDo;
    Return Expected;
EndFunction

Function ValidateRentalCommonAllocations(Doc, Settings, Meter, Previous, Value, AllowHistorical = False)
    If Doc["Показания"].Count() < 2 Or Doc["Показания"].Count() > 500 Then Raise "NATIVE_COMMON_ALLOCATION_COUNT_UNSUPPORTED"; EndIf;
    If NativeId(Doc["Организация"]) <> Settings.organizationId Or Doc["Услуга"] <> NativeReference("Номенклатура", Meter.serviceId, AllowHistorical).Ref Then Raise "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE"; EndIf;
    Seen = New Map; Allocations = New Array;
    For Each Line In Doc["Показания"] Do
        If Doc["СпособЗаполнения"] <> 0 Then Raise "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE"; EndIf;
        Contract = RentalReadingContract(Doc, Line);
        If Contract.IsEmpty() Or NativeId(Contract["Организация"]) <> Settings.organizationId Then Raise "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE"; EndIf;
        Lease = RentalSetting(Settings.leases, NativeId(Contract));
        UnitId = NativeId(Line["ОбъектАренды"]); Unit = RentalSetting(Settings.units, UnitId);
        If Unit.propertyExternalId <> Meter.propertyExternalId Or Lease.unitExternalId <> UnitId Then Raise "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE"; EndIf;
        RentalLeaseDocument(Lease, Settings, AllowHistorical);
        If Line["Счетчик"] <> NativeReference("АР_Счетчики", Meter.externalId, AllowHistorical).Ref Or Line["Услуга"] <> Doc["Услуга"] Or Line["Контрагент"] <> Contract.Owner Then Raise "NATIVE_COMMON_ALLOCATION_OUTSIDE_SOURCE"; EndIf;
        CurrentRate = RentalCurrentRate(Contract, Line["ОбъектАренды"], Doc["Услуга"], Doc["ОкончаниеПериода"]);
        Method = CurrentRate.method.GetObject();
        If Method = Undefined Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
        If Not AllowHistorical And Method.DeletionMark Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
        RequireRentalRuble(Method["Валюта"]);
        If Method["ПериодНачисления"] <> Enums["Периодичность"]["Месяц"] Then Raise "NATIVE_RENT_PERIOD_UNSUPPORTED"; EndIf;
        AllocationKey = NativeId(Contract) + ":" + UnitId;
        If Seen.Get(AllocationKey) <> Undefined Then Raise "NATIVE_COMMON_READING_INTERVAL_AMBIGUOUS"; EndIf;
        Seen.Insert(AllocationKey, True);
        // A single physical month-end observation cannot apportion usage
        // between tariff/lease subintervals without dated observations.
        If BegOfDay(Line["ФактическоеНачало"]) <> BegOfDay(Doc["НачалоПериода"]) Or BegOfDay(Line["ФактическоеОкончание"]) <> BegOfDay(Doc["ОкончаниеПериода"]) Then Raise "NATIVE_COMMON_READING_INTERVAL_AMBIGUOUS"; EndIf;
        If Line["ПоказаниеНаНачалоПериода"] <> Previous Or Line["ПоказаниеНаКонецПериода"] <> Value Then Raise "NATIVE_COMMON_ALLOCATION_READING_MISMATCH"; EndIf;
        Coefficient = ?(Line["КоэффициентОтнесенияСчетчика"] = 0, 1, Line["КоэффициентОтнесенияСчетчика"]);
        If ValidateRentalReadingLine(Line, Previous, Value) <> Coefficient Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
        If Coefficient <= 0 Or Coefficient > 1000000 Then Raise "NATIVE_METER_COEFFICIENT_UNSUPPORTED"; EndIf;
        If Not Line["ЕстьФормула"] Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
        Allocations.Add(New Structure("contractId,unitId,coefficient,consumption,amount", NativeId(Contract), UnitId, Coefficient, RentalNativeQuantity(Previous, Value, Coefficient), Line["Сумма"]));
    EndDo;
    Return Allocations;
EndFunction

Procedure StoreRentalCommonReading(SourceId, Environment, Data, Settings, Meter)
    NativeMeter = NativeReference("АР_Счетчики", Meter.externalId);
    StartDate = ISODate(Data.period + "-01"); EndDate = EndOfMonth(StartDate);
    Expected = RentalCommonPrevious(NativeMeter.Ref, StartDate, Meter.initialValue);
    If Expected <> Data.previous Then Raise "PREVIOUS_READING_CONFLICT"; EndIf;
    If Data.accountExternalId <> Undefined Or Not RentalCommonBinding(SourceId, Environment, Meter.externalId) Then Raise "NATIVE_COMMON_ACCOUNT_FORBIDDEN"; EndIf;
    Doc = Documents["АР_АктСнятияПоказанийСчетчика"].CreateDocument();
    // Typed vendor Fill applies the actual required legacy operation default
    // (УдалитьВидОперации), without introducing a contract/tenant anchor.
    Doc.Fill(New Structure("Организация", NativeReference("Организации", Settings.organizationId).Ref));
    Doc.Date = ?(EndDate < CurrentDate(), EndDate, CurrentDate());
    Doc["Организация"] = NativeReference("Организации", Settings.organizationId).Ref;
    Doc["Услуга"] = NativeReference("Номенклатура", Meter.serviceId).Ref;
    Doc["НачалоПериода"] = StartDate; Doc["ОкончаниеПериода"] = EndDate;
    Doc["СпособЗаполнения"] = 0; Doc["РучнаяКорректировка"] = False;
    Doc["ВидПериода"] = Enums["ДоступныеПериодыОтчета"]["ПроизвольныйПериод"];
    Doc["Комментарий"] = "Wirehouse " + SourceId + " / " + Data.submissionId;
    Input = Doc["Показания"].Add(); Input["Счетчик"] = NativeMeter.Ref;
    Input["ПоказаниеНаНачалоПериода"] = Data.previous; Input["ПоказаниеНаКонецПериода"] = Data.value;
    // The vendor routine derives actual contract coefficients, dated tariffs,
    // legal lease rows and complete formula context. It does not filter the
    // source boundary, so validate EVERY generated row before any posting.
    Doc.РаспределитьПоказанияСчетчиков();
    Allocations = ValidateRentalCommonAllocations(Doc, Settings, Meter, Data.previous, Data.value);
    If Not Doc.CheckFilling() Then Raise "NATIVE_READING_DOCUMENT_REJECTED"; EndIf;
    Doc.Write(DocumentWriteMode.Posting);
    If Not Doc.Posted Then Raise "NATIVE_READING_DOCUMENT_REJECTED"; EndIf;
    ValidateRentalCommonMovements(Doc, Allocations);
    Link = Record("WH_NativeReadings", SourceId, "SubmissionId", Data.submissionId);
    If Link.Selected() Then Raise "SUBMISSION_CONFLICT"; EndIf;
    Link.DocumentId = NativeId(Doc.Ref); Link.ReceivedAt = CurrentDate(); Link.Write();
EndProcedure

Function ValidateRentalCommonMovements(Doc, Allocations)
    Count = 0;
    For Each Allocation In Allocations Do
        Query = New Query("SELECT COUNT(*) AS Quantity, SUM(Количество) AS Consumption, SUM(Сумма) AS Amount FROM AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам WHERE Регистратор = &Document AND Активность AND Организация = &Organization AND ДоговорКонтрагента = &Contract AND ОбъектАренды = &Unit AND УслугаАренды = &Service");
        Query.SetParameter("Document", Doc.Ref); Query.SetParameter("Organization", Doc["Организация"]);
        Query.SetParameter("Contract", NativeReference("ДоговорыКонтрагентов", Allocation.contractId).Ref);
        Query.SetParameter("Unit", NativeReference("АР_ОбъектыАренды", Allocation.unitId).Ref);
        Query.SetParameter("Service", Doc["Услуга"]); Rows = Query.Execute().Select(); Rows.Next();
        If Rows.Quantity < 1 Or Rows.Consumption <> Allocation.consumption Or Rows.Amount <> Allocation.amount Then Raise "NATIVE_COMMON_ALLOCATION_MOVEMENTS_MISMATCH"; EndIf;
        Allocation.consumption = Rows.Consumption; Allocation.amount = Rows.Amount;
        Count = Count + Rows.Quantity;
    EndDo;
    Query = New Query("SELECT COUNT(*) AS Quantity FROM AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам WHERE Регистратор = &Document AND Активность");
    Query.SetParameter("Document", Doc.Ref); Rows = Query.Execute().Select(); Rows.Next();
    If Rows.Quantity <> Count Then Raise "NATIVE_COMMON_ALLOCATION_MOVEMENTS_MISMATCH"; EndIf;
    Return Count;
EndFunction

Function RentalCommonReadingProof(SourceId, Environment, SubmissionId, Doc)
    Settings = RentalSettings(SourceId, Environment);
    Observation = Record("WH_Readings", SourceId, "SubmissionId", SubmissionId);
    If Not Observation.Selected() Or Observation.Environment <> Environment Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Meter = RentalSetting(Settings.meters, Observation.MeterExternalId);
    If Meter.scope <> "common" Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Allocations = ValidateRentalCommonAllocations(Doc, Settings, Meter, Observation.Previous, Observation.Value, True);
    RegisterRows = ValidateRentalCommonMovements(Doc, Allocations);
    Return Encode(New Structure("submissionId,documentId,documentKind,number,date,posted,meterId,previous,value,registerRows,allocations,quantityDecimalPlaces", SubmissionId, NativeId(Doc.Ref), "АР_АктСнятияПоказанийСчетчика", Doc.Number, Format(Doc.Date, "DF=yyyy-MM-dd"), Doc.Posted, Meter.externalId, Observation.Previous, Observation.Value, RegisterRows, Allocations, RentalQuantityDecimalPlaces()));
EndFunction
