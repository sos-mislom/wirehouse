// Additional native commercial forms use the vendor's registered print
// managers and the same validated PDF cache as rental and reading acts.
Function RentalLegalPrintKind(Kind)
    If Kind = "rental_invoice" Then
        Return New Structure("documentName,layout,title", "АР_СчетНаАренду", "СчетЗаказ", "Счёт на оплату");
    ElsIf Kind = "rental_price_protocol" Then
        Return New Structure("documentName,layout,title", "АР_ЗаключениеДоговораАренды", "ПротоколСогласованияЦены", "Протокол согласования цены");
    EndIf;
    Raise "NATIVE_PRINT_KIND_UNSUPPORTED";
EndFunction

Function RentalLegalPrintScope(Kind, Document, Spec, Settings)
    Lease = RentalSetting(Settings.leases, NativeId(Document["ДоговорКонтрагента"]));
    Basis = RentalLeaseDocument(Lease, Settings, True);
    If Document["Контрагент"] <> Basis["Контрагент"] Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
    Links = New Array;
    NativePrintAddLink(Links, "leases", Lease.externalId);
    If Kind = "rental_price_protocol" Then
        If Document.Ref <> Basis.Ref Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
    Else
        If Document["Состав"].Count() = 0 Then Raise "NATIVE_PRINT_EMPTY_DOCUMENT"; EndIf;
        For Each Line In Document["Состав"] Do
            If Line["ОбъектАренды"].IsEmpty() Or NativeId(Line["ОбъектАренды"]) <> Lease.unitExternalId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
        EndDo;
    EndIf;
    Return New Structure("document,spec,links,accessLevel", Document, Spec, Links, "context");
EndFunction

Function RentalLegalPrintFingerprint(Data, Document, Kind)
    Related = New Array;
    If Kind = "rental_invoice" Then
        Sections = StrSplit("Состав", ","); ServiceField = "Номенклатура";
        BankAccount = Document["СчетОрганизации"];
        Data.Insert("bankAccountVersion", NativePrintVersionOf(BankAccount));
        If Not BankAccount.IsEmpty() Then Data.Insert("bankVersion", NativePrintVersionOf(BankAccount.Банк)); EndIf;
    Else
        Sections = StrSplit("ПостояннаяЧастьАренднойПлаты,ПеременнаяЧастьАренднойПлаты", ","); ServiceField = "Услуга";
    EndIf;
    For Each Section In Sections Do
        For Each Line In Document[Section] Do
            Related.Add(New Structure("unit,service", NativePrintVersionOf(Line["ОбъектАренды"]), NativePrintVersionOf(Line[ServiceField])));
        EndDo;
    EndDo;
    Data.Insert("relatedVersions", Related);
    Return Digest(Data);
EndFunction

Procedure RentalLegalPrintTargets(Settings, Contracts, Targets)
    If Contracts.Count() = 0 Then Return; EndIf;
    Query = New Query("SELECT Ref AS DocumentRef FROM Document.АР_СчетНаАренду WHERE Posted AND NOT DeletionMark AND Организация = &Org AND ДоговорКонтрагента IN (&Contracts) ORDER BY Date, Ref");
    Query.SetParameter("Org", NativeReference("Организации", Settings.organizationId, True).Ref);
    Query.SetParameter("Contracts", Contracts);
    Rows = Query.Execute().Select();
    While Rows.Next() Do Targets.Add(New Structure("kind,nativeId", "rental_invoice", NativeId(Rows.DocumentRef))); EndDo;
    For Each Lease In Settings.leases Do
        Targets.Add(New Structure("kind,nativeId", "rental_price_protocol", Lease.rentalDocumentId));
    EndDo;
EndProcedure
