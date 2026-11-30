// Opt-in 0.4.3 only. Copy native tax facts; never calculate or apportion tax.
Function RentalStatementVAT(Rows, Org, Contract)
    // Missing tax facts use the JSON writer's Undefined -> null mapping.
    // Native query NULL is a distinct type and is not a JSON scalar.
    Unknown = New Structure("vatRate,vatAmount", Undefined, Undefined);
    If Rows["Регистратор"].Metadata().Name <> "АР_НачислениеАренднойПлаты" Then Return Unknown; EndIf;
    If Rows["ВидДвижения"] <> AccumulationRecordType.Receipt Or Rows["Сумма"] <= 0 Then Return Unknown; EndIf;
    If Rows["ЗачетАванса"] Or ValueIsFilled(Rows["ДокументОплаты"]) Then Return Unknown; EndIf;
    If Not ValueIsFilled(Rows["УслугаАренды"]) Or Not ValueIsFilled(Rows["ОбъектАренды"]) Then Return Unknown; EndIf;
    Doc = Rows["Регистратор"].GetObject();
    If Doc = Undefined Then Return Unknown; EndIf;
    // Do not use the register row number as a document table-row identity.
    // All active non-deposit rows with this exact native context must be one.
    Query = New Query("SELECT COUNT(*) AS Quantity FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Активность AND NOT Депозит AND Регистратор = &Registrar AND Организация = &Org AND ДоговорКонтрагента = &Contract AND Контрагент = &Counterparty AND УслугаАренды = &Service AND ОбъектАренды = &Unit");
    Query.SetParameter("Registrar", Rows["Регистратор"]);
    Query.SetParameter("Org", Org); Query.SetParameter("Contract", Contract);
    Query.SetParameter("Counterparty", Rows["Контрагент"]);
    Query.SetParameter("Service", Rows["УслугаАренды"]); Query.SetParameter("Unit", Rows["ОбъектАренды"]);
    Counts = Query.Execute().Select();
    If Not Counts.Next() Then Return Unknown; EndIf;
    Return RentalStatementVATMatch(Doc, Rows, Org, Contract, Counts["Quantity"]);
EndFunction

Function RentalStatementVATMatch(Doc, Ledger, Org, Contract, LedgerCount)
    Unknown = New Structure("vatRate,vatAmount", Undefined, Undefined);
    If LedgerCount <> 1 Or Not Doc.Posted Or Doc.DeletionMark Or Doc["РучнаяКорректировка"] Then Return Unknown; EndIf;
    If Ledger["ВидДвижения"] <> AccumulationRecordType.Receipt Or Ledger["Сумма"] <= 0 Then Return Unknown; EndIf;
    If Ledger["ЗачетАванса"] Or ValueIsFilled(Ledger["ДокументОплаты"]) Then Return Unknown; EndIf;
    If Ledger["ДокументРасчетов"] <> Doc.Ref Or Doc["Организация"] <> Org Then Return Unknown; EndIf;
    If Doc["ВалютаДокумента"] <> Ledger["Валюта"] Then Return Unknown; EndIf;
    If Doc["КурсВзаиморасчетов"] <> 1 Or Doc["КратностьВзаиморасчетов"] <> 1 Then Return Unknown; EndIf;
    Candidate = Undefined;
    For Each NativeLine In Doc["Состав"] Do
        LineContract = NativeLine["ДоговорКонтрагента"];
        If Not ValueIsFilled(LineContract) Then LineContract = Doc["ДоговорКонтрагента"]; EndIf;
        LineCounterparty = NativeLine["Контрагент"];
        If Not ValueIsFilled(LineCounterparty) Then LineCounterparty = Doc["Контрагент"]; EndIf;
        If LineContract = Contract And LineCounterparty = Ledger["Контрагент"] And NativeLine["Номенклатура"] = Ledger["УслугаАренды"] And NativeLine["ОбъектАренды"] = Ledger["ОбъектАренды"] Then
            If Candidate <> Undefined Then Return Unknown; EndIf;
            Candidate = NativeLine;
        EndIf;
    EndDo;
    If Candidate = Undefined Then Return Unknown; EndIf;
    // Equality is intentional: no net+VAT gross calculation or proportional
    // allocation. A non-included nonzero VAT line whose gross differs is unknown.
    If TypeOf(Candidate["Сумма"]) <> Type("Number") Or Candidate["Сумма"] <> Ledger["Сумма"] Then Return Unknown; EndIf;
    If Not ValueIsFilled(Candidate["СтавкаНДС"]) Then Return Unknown; EndIf;
    TaxRate = TrimAll(String(Candidate["СтавкаНДС"]));
    If TaxRate = "" Or StrLen(TaxRate) > 100 Then Return Unknown; EndIf;
    If TypeOf(Candidate["СуммаНДС"]) <> Type("Number") Then Return Unknown; EndIf;
    If Candidate["СуммаНДС"] < 0 Or Candidate["СуммаНДС"] > 1000000000000 Then Return Unknown; EndIf;
    If Not Doc["СуммаВключаетНДС"] And Candidate["СуммаНДС"] <> 0 Then Return Unknown; EndIf;
    Return New Structure("vatRate,vatAmount", TaxRate, Candidate["СуммаНДС"]);
EndFunction
