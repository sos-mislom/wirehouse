// Opt-in 0.4.4: only one WHOLE native row and movement.
// No exported helper, native writes, inferred analytics or tax arithmetic.
Function RentalStatementVATWholeDocument(Ledger, Org, Contract)
    Unknown = New Structure("vatRate,vatAmount", Undefined, Undefined);
    If ValueIsFilled(Ledger["УслугаАренды"]) Or ValueIsFilled(Ledger["ОбъектАренды"]) Then Return Unknown; EndIf;
    Doc = Ledger["Регистратор"].GetObject();
    If Doc = Undefined Then Return Unknown; EndIf;
    // Count the WHOLE native financial table, never an amount-filtered subset.
    If Doc["Состав"].Count() <> 1 Then Return Unknown; EndIf;
    // Count ALL active non-deposit rows in the native header context. The
    // current row is already a positive receipt, so one row also rules out a
    // second receipt, advance, payment or opposite-direction split here.
    Query = New Query("SELECT COUNT(*) AS Quantity FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Активность AND NOT Депозит AND Регистратор = &Registrar AND Организация = &Org AND ДоговорКонтрагента = &Contract AND Контрагент = &Counterparty");
    Query.SetParameter("Registrar", Ledger["Регистратор"]);
    Query.SetParameter("Org", Org); Query.SetParameter("Contract", Contract);
    Query.SetParameter("Counterparty", Ledger["Контрагент"]);
    Counts = Query.Execute().Select();
    If Not Counts.Next() Then Return Unknown; EndIf;
    Return RentalStatementVATWholeDocumentMatch(Doc, Ledger, Org, Contract, Counts["Quantity"]);
EndFunction

Function RentalStatementVATWholeDocumentMatch(Doc, Ledger, Org, Contract, LedgerCount)
    Unknown = New Structure("vatRate,vatAmount", Undefined, Undefined);
    If LedgerCount <> 1 Or Doc["Состав"].Count() <> 1 Then Return Unknown; EndIf;
    If ValueIsFilled(Ledger["УслугаАренды"]) Or ValueIsFilled(Ledger["ОбъектАренды"]) Then Return Unknown; EndIf;
    If Not Doc.Posted Or Doc.DeletionMark Or Doc["РучнаяКорректировка"] Then Return Unknown; EndIf;
    If Ledger["ВидДвижения"] <> AccumulationRecordType.Receipt Or Ledger["Сумма"] <= 0 Then Return Unknown; EndIf;
    If Ledger["ЗачетАванса"] Or ValueIsFilled(Ledger["ДокументОплаты"]) Then Return Unknown; EndIf;
    If Ledger["ДокументРасчетов"] <> Doc.Ref Then Return Unknown; EndIf;
    If Doc["Организация"] <> Org Or Doc["ДоговорКонтрагента"] <> Contract Or Doc["Контрагент"] <> Ledger["Контрагент"] Then Return Unknown; EndIf;
    If Doc["ВалютаДокумента"] <> Ledger["Валюта"] Then Return Unknown; EndIf;
    If Doc["КурсВзаиморасчетов"] <> 1 Or Doc["КратностьВзаиморасчетов"] <> 1 Then Return Unknown; EndIf;
    Candidate = Doc["Состав"][0];
    LineContract = Candidate["ДоговорКонтрагента"];
    If Not ValueIsFilled(LineContract) Then LineContract = Doc["ДоговорКонтрагента"]; EndIf;
    LineCounterparty = Candidate["Контрагент"];
    If Not ValueIsFilled(LineCounterparty) Then LineCounterparty = Doc["Контрагент"]; EndIf;
    If LineContract <> Contract Or LineCounterparty <> Ledger["Контрагент"] Then Return Unknown; EndIf;
    If TypeOf(Candidate["Сумма"]) <> Type("Number") Or Candidate["Сумма"] <> Ledger["Сумма"] Then Return Unknown; EndIf;
    If Not ValueIsFilled(Candidate["СтавкаНДС"]) Then Return Unknown; EndIf;
    TaxRate = TrimAll(String(Candidate["СтавкаНДС"]));
    If TaxRate = "" Or StrLen(TaxRate) > 100 Then Return Unknown; EndIf;
    If TypeOf(Candidate["СуммаНДС"]) <> Type("Number") Then Return Unknown; EndIf;
    If Candidate["СуммаНДС"] < 0 Or Candidate["СуммаНДС"] > 1000000000000 Then Return Unknown; EndIf;
    If Not Doc["СуммаВключаетНДС"] And Candidate["СуммаНДС"] <> 0 Then Return Unknown; EndIf;
    // No unit/service inference and no net/VAT sum, allocation or rounding.
    Return New Structure("vatRate,vatAmount", TaxRate, Candidate["СуммаНДС"]);
EndFunction
