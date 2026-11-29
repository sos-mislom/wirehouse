// Native lifecycle projection, independent of the BP contract closed checkbox.
// Actual vendor termination posts the shortened end date to the native status
// register and deliberately does not change BP.ДоговорЗакрыт.
Function RentalEffectiveEndDate(Basis, Contract, Unit, Service, AtDate, TermsEnd)
    Query = New Query("SELECT ДатаОкончанияАренды AS EndsAt, Регистратор AS Recorder FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At, Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service AND ЗаключениеДоговора = &Basis)");
    Query.SetParameter("At", EndOfDay(AtDate));
    Query.SetParameter("Contract", Contract);
    Query.SetParameter("Unit", Unit);
    Query.SetParameter("Service", Service);
    Query.SetParameter("Basis", Basis);
    Rows = Query.Execute().Select();
    If Not Rows.Next() Then Raise "NATIVE_RENT_STATUS_NOT_FOUND"; EndIf;
    NativeEnd = Rows.EndsAt;
    Recorder = Rows.Recorder.GetObject();
    If Rows.Next() Then Raise "NATIVE_RENT_STATUS_AMBIGUOUS"; EndIf;
    If Recorder = Undefined Or Recorder.DeletionMark Or Not Recorder.Posted Then Raise "NATIVE_RENTAL_CONTRACT_NOT_POSTED"; EndIf;
    If Not ValueIsFilled(NativeEnd) Then Raise "NATIVE_RENT_END_DATE_REQUIRED"; EndIf;
    If NativeEnd < TermsEnd Then Return NativeEnd; EndIf;
    Return TermsEnd;
EndFunction

Function RentalLeaseHasEnded(Item, Settings, AtDate)
    Basis = RentalLeaseDocument(Item, Settings);
    Contract = NativeContract(Item.externalId);
    Terms = RentalCurrentStatusDocument(Contract.Ref, AtDate, Basis);
    EndsAt = RentalEffectiveEndDate(Basis.Ref, Contract.Ref,
        NativeReference("АР_ОбъектыАренды", Item.unitExternalId).Ref,
        NativeReference("Номенклатура", Item.baseRentServiceId).Ref, AtDate, Terms["ДатаОкончанияДоговора"]);
    Return Contract["ДоговорЗакрыт"] Or EndsAt < BegOfDay(AtDate);
EndFunction
