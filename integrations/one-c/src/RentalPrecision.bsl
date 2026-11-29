// Native metadata qualifiers describe observation storage, never the physical
// display/register size of the device. No invented rollover/digit settings.
Function RentalReadingDecimalPlaces()
    Fields = Metadata.Documents["АР_АктСнятияПоказанийСчетчика"].TabularSections["Показания"].Attributes;
    PreviousType = Fields["ПоказаниеНаНачалоПериода"].Type;
    ValueType = Fields["ПоказаниеНаКонецПериода"].Type;
    Places = ValueType.КвалификаторыЧисла.РазрядностьДробнойЧасти;
    If Places <> PreviousType.КвалификаторыЧисла.РазрядностьДробнойЧасти Or Places < 0 Or Places > 10 Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
    Return Places;
EndFunction

Procedure ValidateRentalReadingInput(Previous, Value)
    RentalReadingDecimalPlaces();
    Fields = Metadata.Documents["АР_АктСнятияПоказанийСчетчика"].TabularSections["Показания"].Attributes;
    If Fields["ПоказаниеНаНачалоПериода"].Type.AdjustValue(Previous) <> Previous
        Or Fields["ПоказаниеНаКонецПериода"].Type.AdjustValue(Value) <> Value Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
EndProcedure

Function ValidateRentalReadingLine(Line, Previous, Value)
    ValidateRentalReadingInput(Previous, Value);
    If Line["ПоказаниеНаНачалоПериода"] <> Previous Or Line["ПоказаниеНаКонецПериода"] <> Value Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
    Coefficient = ?(Line["КоэффициентОтнесенияСчетчика"] = 0, 1, Line["КоэффициентОтнесенияСчетчика"]);
    If Coefficient <= 0 Or Coefficient > 1000000 Then Raise "NATIVE_METER_COEFFICIENT_UNSUPPORTED"; EndIf;
    Return Coefficient;
EndFunction

Function RentalQuantityDecimalPlaces()
    QuantityType = Metadata.AccumulationRegisters["АР_НачисленияПоТарифицируемымУслугам"].Resources["Количество"].Type;
    Places = QuantityType.КвалификаторыЧисла.РазрядностьДробнойЧасти;
    If Places < 0 Or Places > 10 Then Raise "NATIVE_READING_PRECISION_UNSUPPORTED"; EndIf;
    Return Places;
EndFunction

Function RentalNativeQuantity(Previous, Value, Coefficient)
    // Distribution quantity is a native stored accounting fact. Applying its
    // actual qualifier is normal vendor rounding, not loss of physical input.
    RentalQuantityDecimalPlaces();
    QuantityType = Metadata.AccumulationRegisters["АР_НачисленияПоТарифицируемымУслугам"].Resources["Количество"].Type;
    Return QuantityType.AdjustValue((Value - Previous) * Coefficient);
EndFunction

Function RentalReadingContract(Doc, Line)
    // The vendor deliberately stores individual analytics in the header and
    // common-meter analytics in each allocation row. Posting clears the
    // redundant individual row fields; an empty row is not missing authority.
    Mode = Doc["СпособЗаполнения"];
    If Mode = 1 Then
        Contract = Doc["ДоговорКонтрагента"];
        If Contract.IsEmpty() Or Doc["Контрагент"] <> Contract.Owner Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
        If Not Line["ДоговорКонтрагента"].IsEmpty() And Line["ДоговорКонтрагента"] <> Contract Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
        If Not Line["Контрагент"].IsEmpty() And Line["Контрагент"] <> Contract.Owner Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    ElsIf Mode = 0 Then
        Contract = Line["ДоговорКонтрагента"];
        If Contract.IsEmpty() Or Line["Контрагент"] <> Contract.Owner Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
        If Not Doc["ДоговорКонтрагента"].IsEmpty() And Doc["ДоговорКонтрагента"] <> Contract Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
        If Not Doc["Контрагент"].IsEmpty() And Doc["Контрагент"] <> Contract.Owner Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Else
        Raise "NATIVE_READING_DOCUMENT_MISMATCH";
    EndIf;
    If Contract["Организация"] <> Doc["Организация"] Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Return Contract;
EndFunction

Function ValidateRentalIndividualMovements(Doc, Line)
    If Doc["СпособЗаполнения"] <> 1 Then Raise "NATIVE_READING_DOCUMENT_MISMATCH"; EndIf;
    Contract = RentalReadingContract(Doc, Line);
    Coefficient = ValidateRentalReadingLine(Line, Line["ПоказаниеНаНачалоПериода"], Line["ПоказаниеНаКонецПериода"]);
    ExpectedQuantity = RentalNativeQuantity(Line["ПоказаниеНаНачалоПериода"], Line["ПоказаниеНаКонецПериода"], Coefficient);
    Query = New Query("SELECT COUNT(*) AS Quantity, SUM(Количество) AS Consumption, SUM(Сумма) AS Amount FROM AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам WHERE Регистратор = &Document AND Активность AND Организация = &Organization AND ДоговорКонтрагента = &Contract AND ОбъектАренды = &Unit AND УслугаАренды = &Service");
    Query.SetParameter("Document", Doc.Ref); Query.SetParameter("Organization", Doc["Организация"]);
    Query.SetParameter("Contract", Contract); Query.SetParameter("Unit", Line["ОбъектАренды"]);
    Query.SetParameter("Service", Line["Услуга"]); Rows = Query.Execute().Select(); Rows.Next();
    If Rows.Quantity < 1 Or Rows.Consumption <> ExpectedQuantity Or Rows.Amount <> Line["Сумма"] Then Raise "NATIVE_READING_MOVEMENTS_MISMATCH"; EndIf;
    Result = New Structure("registerRows,consumption,amount", Rows.Quantity, Rows.Consumption, Rows.Amount);
    Query.Text = "SELECT COUNT(*) AS Quantity FROM AccumulationRegister.АР_НачисленияПоТарифицируемымУслугам WHERE Регистратор = &Document AND Активность";
    Rows = Query.Execute().Select(); Rows.Next();
    If Rows.Quantity <> Result.registerRows Then Raise "NATIVE_READING_MOVEMENTS_MISMATCH"; EndIf;
    Return Result;
EndFunction
