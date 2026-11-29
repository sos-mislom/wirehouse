// A catalog baseline is a posted native observation, not configured initial
// data and not a reverse import of the complete reading history.
Function RentalConfirmedReading(Item, Settings, Contract = Undefined)
    MeterRef = NativeReference("АР_Счетчики", Item.externalId, True).Ref;
    If Item.scope = "individual" Then
        If Contract = Undefined Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
        Rows = RentalLatestReading(Contract.Ref, MeterRef, True);
    Else
        Query = New Query("SELECT DISTINCT TOP 10001 D.Ref AS Document, D.ОкончаниеПериода AS PeriodEnd, D.Date AS DocumentDate FROM Document.АР_АктСнятияПоказанийСчетчика.Показания AS T INNER JOIN Document.АР_АктСнятияПоказанийСчетчика AS D ON T.Ref = D.Ref WHERE D.Posted AND NOT D.DeletionMark AND T.Счетчик = &Meter ORDER BY D.ОкончаниеПериода DESC, D.Date DESC, D.Ref DESC");
        Query.SetParameter("Meter", MeterRef); Rows = Query.Execute().Select();
    EndIf;
    If Not Rows.Next() Then Return Undefined; EndIf;
    LatestPeriodEnd = Rows.PeriodEnd; CandidateCount = 0; Result = Undefined;
    While True Do
        If Rows.PeriodEnd <> LatestPeriodEnd Then Break; EndIf;
        CandidateCount = CandidateCount + 1;
        If CandidateCount > 10000 Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"; EndIf;
        Candidate = RentalConfirmedReadingFromDocument(Item, Settings, Rows.Document.GetObject(), Contract);
        If Result = Undefined Then Result = Candidate;
        ElsIf Result.value <> Candidate.value Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"; EndIf;
        If Not Rows.Next() Then Break; EndIf;
    EndDo;
    Return Result;
EndFunction

Function RentalConfirmedReadingFromDocument(Item, Settings, Doc, Contract)
    MeterRef = NativeReference("АР_Счетчики", Item.externalId, True).Ref;
    If Doc = Undefined Or Not Doc.Posted Or Doc.DeletionMark Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    If NativeId(Doc["Организация"]) <> Settings.organizationId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    If Doc["Показания"].Count() > 10000 Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"; EndIf;
    ObservedValue = Undefined; MatchingRows = 0;
    For Each Line In Doc["Показания"] Do
        // Common acts may contain several physical meters. Every row must
        // remain within this source, while only this device supplies its value.
        If Item.scope = "common" Or Line["Счетчик"] = MeterRef Then
            RentalConfirmReadingRowScope(Doc, Line, Settings);
        EndIf;
        If Line["Счетчик"] <> MeterRef Then Continue; EndIf;
        If NativeId(Line["Услуга"]) <> Item.serviceId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
        If Item.scope = "individual" Then
            If Doc["СпособЗаполнения"] <> 1 Or RentalReadingContract(Doc, Line) <> Contract.Ref Or NativeId(Line["ОбъектАренды"]) <> Item.unitExternalId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
        ElsIf Doc["СпособЗаполнения"] <> 0 Then
            Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH";
        EndIf;
        ReadingValue = Line["ПоказаниеНаКонецПериода"]; CheckNumber(ReadingValue);
        If MatchingRows > 0 And ReadingValue <> ObservedValue Then Raise "NATIVE_CONFIRMED_READING_AMBIGUOUS"; EndIf;
        ObservedValue = ReadingValue; MatchingRows = MatchingRows + 1;
    EndDo;
    If MatchingRows = 0 Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    Return New Structure("period,value,documentId", Format(Doc["ОкончаниеПериода"], "DF=yyyy-MM"), ObservedValue, NativeId(Doc.Ref));
EndFunction

Procedure RentalConfirmReadingRowScope(Doc, Line, Settings)
    ContractRef = RentalReadingContract(Doc, Line);
    If NativeId(ContractRef["Организация"]) <> Settings.organizationId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    Lease = RentalSetting(Settings.leases, NativeId(ContractRef));
    UnitId = NativeId(Line["ОбъектАренды"]); Unit = RentalSetting(Settings.units, UnitId);
    Device = RentalSetting(Settings.meters, NativeId(Line["Счетчик"]));
    If Lease.unitExternalId <> UnitId Or Unit.propertyExternalId <> Device.propertyExternalId Or NativeId(Line["Услуга"]) <> Device.serviceId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    If Device.scope = "individual" And Device.unitExternalId <> UnitId Then Raise "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH"; EndIf;
    RentalLeaseDocument(Lease, Settings, True);
EndProcedure
