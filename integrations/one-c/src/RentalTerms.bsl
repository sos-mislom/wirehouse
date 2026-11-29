// Follow-up native projection helpers. Kept outside the initial guarded
// candidate until that candidate's native bootstrap has been accepted.
Procedure RequireRentalRuble(Currency)
    If Currency.IsEmpty() Or TrimAll(String(Currency.Code)) <> "643" Then Raise "NATIVE_CURRENCY_UNSUPPORTED"; EndIf;
EndProcedure

Function RentalCurrentRate(Contract, Unit, Service, AtDate)
    Query = New Query("SELECT Ставка, СпособНачисления, Площадь, СрокДействия FROM InformationRegister.АР_Ставки.SliceLast(&At, Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service)");
    Query.SetParameter("At", EndOfDay(AtDate)); Query.SetParameter("Contract", Contract);
    Query.SetParameter("Unit", Unit); Query.SetParameter("Service", Service);
    Rows = Query.Execute().Select();
    If Not Rows.Next() Then Raise "NATIVE_RENT_SERVICE_NOT_FOUND"; EndIf;
    Result = New Structure("rate,method,quantity,validTo", Rows["Ставка"], Rows["СпособНачисления"], Rows["Площадь"], Rows["СрокДействия"]);
    If Rows.Next() Then Raise "NATIVE_RENT_RATE_AMBIGUOUS"; EndIf;
    Return Result;
EndFunction

Function RentalCurrentStatusDocument(Contract, AtDate, Fallback)
    // Same recorder selection as the inspected vendor helper, kept as a
    // runtime query so the common extension also compiles in ordinary BP,
    // where the rental common module does not exist.
    Query = New Query("SELECT TOP 1 Регистратор AS Document FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At, Договор = &Contract AND (Регистратор REFS Document.АР_ЗаключениеДоговораАренды OR Регистратор REFS Document.АР_ДополнительноеСоглашение)) ORDER BY Период DESC");
    Query.SetParameter("At", EndOfDay(AtDate)); Query.SetParameter("Contract", Contract);
    Rows = Query.Execute().Select();
    If Not Rows.Next() Then Return Fallback; EndIf;
    Reference = Rows.Document;
    Result = Reference.GetObject();
    If Result = Undefined Or Result.DeletionMark Or Not Result.Posted Then Raise "NATIVE_RENTAL_CONTRACT_NOT_POSTED"; EndIf;
    Return Result;
EndFunction

Function RentalMonthlyRatePerArea(Contract, Unit, CurrentRate, AtDate)
    RequireRentalRuble(Contract["ВалютаВзаиморасчетов"]);
    Method = CurrentRate.method.GetObject();
    If Method = Undefined Or Method.DeletionMark Then Raise "NATIVE_RENT_RATE_UNSUPPORTED"; EndIf;
    RequireRentalRuble(Method["Валюта"]);
    If Method["ПериодНачисления"] <> Enums["Периодичность"]["Месяц"] Then Raise "NATIVE_RENT_PERIOD_UNSUPPORTED"; EndIf;
    Area = Unit["ЗначениеХарактеристики"]; NativePositiveArea(Area);
    Rate = RentalRate(CurrentRate.rate, AtDate);
    If Method["ВариантРасчета"] = Enums["АР_ВариантыРасчета"]["ПоСтавкеЗаОбъектВЦелом"] Then
        If CurrentRate.quantity <> 1 Then Raise "NATIVE_RENT_QUANTITY_UNSUPPORTED"; EndIf;
        Return Round(Rate / Area, 10);
    ElsIf Method["ВариантРасчета"] = Enums["АР_ВариантыРасчета"]["ПоСтавкеЗаЕдиницуПлощади"] Then
        If CurrentRate.quantity <> Area Then Raise "NATIVE_RENT_PARTIAL_AREA_UNSUPPORTED"; EndIf;
        Return Rate;
    EndIf;
    Raise "NATIVE_RENT_RATE_UNSUPPORTED";
EndFunction
