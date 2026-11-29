// Paid tenant work is a separate normal vendor accrual, never a re-run of
// monthly rent and never an unposted BP draft/manual accounting movement.
Procedure RequireRentalAcceptedWork(SourceId, AccountId, Data)
    Query = New Query("SELECT Payload, Kind FROM InformationRegister.WH_WorkEvents WHERE SourceId = &SourceId AND AccountExternalId = &Account AND Kind IN (&Kinds)");
    Query.SetParameter("SourceId", SourceId); Query.SetParameter("Account", AccountId);
    Query.SetParameter("Kinds", StrSplit("work_results,work_reopened", ","));
    Rows = Query.Execute().Select(); Latest = Undefined; LatestKind = ""; Count = 0;
    While Rows.Next() Do
        Count = Count + 1; If Count > 10000 Then Raise "NATIVE_WORK_HISTORY_LIMIT"; EndIf;
        Event = Decode(Rows.Payload);
        If Event.ticketId <> Data.ticketId Then Continue; EndIf;
        If Latest = Undefined Or Event.resultVersion > Latest.resultVersion Then Latest = Event; LatestKind = Rows.Kind;
        ElsIf Event.resultVersion = Latest.resultVersion And Rows.Kind <> LatestKind Then Raise "NATIVE_WORK_RESULT_AMBIGUOUS"; EndIf;
    EndDo;
    If Latest = Undefined Then Raise "NATIVE_ACCEPTED_WORK_REQUIRED"; EndIf;
    If LatestKind <> "work_results" Or Latest.amount <> Data.total Then Raise "NATIVE_ACCEPTED_WORK_REQUIRED"; EndIf;
EndProcedure

Function RentalWorkServiceTerms(Contract, UnitRef, ServiceRef, AtDate, Basis)
    // Statuses are per service. A later agreement for a new counter must not
    // replace the legal terms of an independently configured one-off service.
    Query = New Query("SELECT DISTINCT Регистратор AS Document FROM InformationRegister.АР_СтатусыОбъектовАренды.SliceLast(&At, Договор = &Contract AND ОбъектАренды = &Unit AND Услуга = &Service AND (Регистратор REFS Document.АР_ЗаключениеДоговораАренды OR Регистратор REFS Document.АР_ДополнительноеСоглашение))");
    Query.SetParameter("At", EndOfDay(AtDate)); Query.SetParameter("Contract", Contract.Ref);
    Query.SetParameter("Unit", UnitRef); Query.SetParameter("Service", ServiceRef);
    Rows = Query.Execute().Select(); Reference = Undefined;
    While Rows.Next() Do
        If Reference <> Undefined And Reference <> Rows.Document Then Raise "NATIVE_WORK_TERMS_AMBIGUOUS"; EndIf;
        Reference = Rows.Document;
    EndDo;
    If Reference = Undefined Then Raise "NATIVE_RENT_SERVICE_NOT_FOUND"; EndIf;
    Doc = Reference.GetObject();
    If Doc = Undefined Or Doc.DeletionMark Or Not Doc.Posted Then Raise "NATIVE_RENTAL_CONTRACT_NOT_POSTED"; EndIf;
    If Doc["ДоговорКонтрагента"] <> Contract.Ref Or Doc["Организация"] <> Contract["Организация"]
        Or Doc["Контрагент"] <> Contract.Owner Then Raise "NATIVE_WORK_TERMS_SCOPE_MISMATCH"; EndIf;
    If Doc.Metadata().Name = "АР_ЗаключениеДоговораАренды" Then
        If Doc.Ref <> Basis.Ref Then Raise "NATIVE_WORK_TERMS_SCOPE_MISMATCH"; EndIf;
    Else
        If Doc["ДокументОснование"] <> Basis.Ref Then Raise "NATIVE_WORK_TERMS_SCOPE_MISMATCH"; EndIf;
    EndIf;
    Line = RentalServiceLine(Doc, "ПеременнаяЧастьАренднойПлаты", NativeId(UnitRef), NativeId(ServiceRef));
    If BegOfDay(AtDate) < BegOfDay(Line["ДатаНачалаСрокаАренды"])
        Or BegOfDay(AtDate) > BegOfDay(Line["ДатаОкончанияСрокаАренды"]) Then Raise "NATIVE_WORK_DATE_OUTSIDE_TERMS"; EndIf;
    Return Line;
EndFunction

Procedure CreateRentalServiceAct(SourceId, Environment, Data)
    If Data.total <= 0 Then Raise "NATIVE_WORK_TOTAL_MISMATCH"; EndIf;
    RequireRentalContractAnalytics();
    SettingsRow = Record("WH_Finance", SourceId, "AccountExternalId", Data.accountExternalId);
    If Not SettingsRow.Selected() Then Raise "NATIVE_WORK_FINANCE_NOT_CONFIGURED"; EndIf;
    Finance = Decode(SettingsRow.Payload);
    If Not Finance.createActs Then Raise "NATIVE_WORK_FINANCE_NOT_CONFIGURED"; EndIf;
    Settings = RentalSettings(SourceId, Environment);
    If Finance.organizationId <> Settings.organizationId Then Raise "ACCOUNT_ORGANIZATION_MISMATCH"; EndIf;
    Account = Record("WH_Accounts", SourceId, "ExternalId", Data.accountExternalId);
    Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
    Basis = RentalLeaseDocument(Lease, Settings);
    Contract = NativeContract(Lease.externalId);
    RequireRentalAcceptedWork(SourceId, Data.accountExternalId, Data);
    Link = Record("WH_ActDocuments", SourceId, "ActId", Data.actId);
    If Link.Selected() Then Raise "ACT_DOCUMENT_CONFLICT"; EndIf;
    WorkService = NativeReference("Номенклатура", Finance.nomenclatureId);
    If Not WorkService["Услуга"] Then Raise "NATIVE_WORK_SERVICE_MAPPING_REQUIRED"; EndIf;
    WorkUnit = WorkService["ЕдиницаИзмерения"];
    If WorkUnit.IsEmpty() Then Raise "NATIVE_WORK_SERVICE_MAPPING_REQUIRED"; EndIf;
    UnitRef = NativeReference("АР_ОбъектыАренды", Lease.unitExternalId).Ref;
    ActDate = ISODate(Data.date) + 12 * 3600;
    // An operator must configure a real service authorized by this native
    // contract. A CRM estimate cannot silently amend its legal service scope.
    Rate = RentalCurrentRate(Contract.Ref, UnitRef, WorkService.Ref, ActDate);
    WorkTerm = RentalWorkServiceTerms(Contract, UnitRef, WorkService.Ref, ActDate, Basis);
    If WorkTerm["СпособНачисления"] <> Rate.method Then Raise "NATIVE_WORK_TERMS_SCOPE_MISMATCH"; EndIf;
    NativeVAT = WorkTerm["СтавкаНДС"];
    Doc = Documents["АР_НачислениеАренднойПлаты"].CreateDocument();
    Doc.Fill(New Structure("Организация,Контрагент,ДоговорКонтрагента,Дата", Contract["Организация"], Contract.Owner, Contract.Ref, ActDate));
    Doc.Date = ActDate; Doc["ДатаКурса"] = ActDate;
    Doc["Организация"] = Contract["Организация"]; Doc["Контрагент"] = Contract.Owner; Doc["ДоговорКонтрагента"] = Contract.Ref;
    Doc["ВалютаДокумента"] = Contract["ВалютаВзаиморасчетов"]; RequireRentalRuble(Doc["ВалютаДокумента"]);
    // Native legal terms distinguish БезНДС from the 0% tax rate. The CRM
    // carries arithmetic amounts, and may not invent that tax classification.
    Doc["ДокументБезНДС"] = NativeVAT = Enums["СтавкиНДС"]["БезНДС"];
    Doc["СуммаВключаетНДС"] = False;
    Doc["ВидПериода"] = Enums["ДоступныеПериодыОтчета"]["ПроизвольныйПериод"];
    Doc["НачалоПериода"] = BegOfDay(ActDate); Doc["ОкончаниеПериода"] = EndOfDay(ActDate);
    Doc["Состав"].Clear();
    Fields = Metadata.Documents["АР_НачислениеАренднойПлаты"].TabularSections["Состав"].Attributes;
    For Each Input In Data.lines Do
        If Input.kind = "material" Then Raise "NATIVE_WORK_MATERIAL_MAPPING_REQUIRED"; EndIf;
        If Lower(StrReplace(TrimAll(Input.unit), ".", "")) <> Lower(StrReplace(TrimAll(WorkUnit.Description), ".", "")) Then Raise "NATIVE_WORK_UNIT_MAPPING_REQUIRED"; EndIf;
        If Fields["Количество"].Type.AdjustValue(Input.quantity) <> Input.quantity Or Fields["Цена"].Type.AdjustValue(Input.unitPrice) <> Input.unitPrice Then Raise "NATIVE_WORK_PRECISION_UNSUPPORTED"; EndIf;
        Line = Doc["Состав"].Add();
        Line["ОбъектАренды"] = UnitRef; Line["Номенклатура"] = WorkService.Ref;
        Line["СпособНачисления"] = Rate.method; Line["СтавкаСпособаНачисления"] = RentalRate(Rate.rate, ActDate);
        Line["Содержание"] = Input.description; Line["Количество"] = Input.quantity; Line["КоличествоДней"] = 1;
        Line["Цена"] = Input.unitPrice; Line["Сумма"] = Input.net; Line["СуммаНДС"] = Input.vat;
        Line["ПериодАренды"] = Format(ActDate, "DF=dd.MM.yyyy");
        If Doc["ДокументБезНДС"] Then
            If Input.vatRate <> "0" Or Input.vat <> 0 Then Raise "NATIVE_WORK_VAT_MISMATCH"; EndIf;
            Line["СтавкаНДС"] = Enums["СтавкиНДС"]["БезНДС"];
        Else
            If NativeVAT <> Enums["СтавкиНДС"]["НДС" + Input.vatRate] Then Raise "NATIVE_WORK_VAT_MISMATCH"; EndIf;
            Line["СтавкаНДС"] = NativeVAT;
        EndIf;
    EndDo;
    Accounts = New Structure("СчетРасчетовПокупателя,СчетАвансовПокупателя", ChartsOfAccounts["Хозрасчетный"].FindByCode(Finance.settlementAccount), ChartsOfAccounts["Хозрасчетный"].FindByCode("62.02"));
    Documents["АР_НачислениеАренднойПлаты"].ЗаполнитьСчетаУчетаРасчетов(Doc, Accounts);
    Documents["АР_НачислениеАренднойПлаты"].ЗаполнитьСчетаУчетаВТабЧасти(Doc);
    Doc["СуммаДокумента"] = Data.total;
    Doc["Комментарий"] = "Wirehouse " + SourceId + " / " + Data.actId + " / " + Data.number;
    If Not Doc.CheckFilling() Then Raise "NATIVE_WORK_DOCUMENT_REJECTED"; EndIf;
    Doc.Write(DocumentWriteMode.Posting);
    Proof = ValidateRentalServiceAct(Doc, Contract.Ref, UnitRef, WorkService.Ref, Data, Finance);
    // ApplyMessage owns the surrounding transaction. Both accounting readback
    // and the source receipt must succeed before that transaction can commit.
    Link.DocumentId = NativeId(Doc.Ref); Link.ReceivedAt = CurrentDate(); Link.Write();
    Saved = New Structure("documentKind,documentId,data,finance,proof", "АР_НачислениеАренднойПлаты", Link.DocumentId, Data, Finance, Proof);
    Event = Record("WH_WorkEvents", SourceId, "EventKey", "native_act:" + Data.actId);
    If Event.Selected() Then Raise "ACT_DOCUMENT_CONFLICT"; EndIf;
    Event.Environment = Environment; Event.Kind = "native_service_act"; Event.AccountExternalId = Data.accountExternalId;
    Event.Payload = Encode(Saved); Event.PayloadHash = Digest(Saved); Event.ReceivedAt = CurrentDate(); Event.Write();
EndProcedure

Function ValidateRentalServiceAct(Doc, Contract, UnitRef, ServiceRef, Data, Finance)
    If Not Doc.Posted Or Doc.DeletionMark Or Doc["ДоговорКонтрагента"] <> Contract Or Doc["Контрагент"] <> Contract.Owner Or Doc["Организация"] <> Contract["Организация"] Then Raise "NATIVE_WORK_DOCUMENT_MISMATCH"; EndIf;
    If Doc["Состав"].Count() <> Data.lines.Count() Or Doc["СуммаДокумента"] <> Data.total Then Raise "NATIVE_WORK_TOTAL_MISMATCH"; EndIf;
    For Index = 0 To Data.lines.Count() - 1 Do
        Input = Data.lines[Index]; Line = Doc["Состав"][Index];
        If Line["ОбъектАренды"] <> UnitRef Or Line["Номенклатура"] <> ServiceRef Or Line["Количество"] <> Input.quantity Or Line["Цена"] <> Input.unitPrice Or Line["Сумма"] <> Input.net Or Line["СуммаНДС"] <> Input.vat Or Line["Содержание"] <> Input.description Then Raise "NATIVE_WORK_TOTAL_MISMATCH"; EndIf;
    EndDo;
    Query = New Query("SELECT Организация, ДоговорКонтрагента, ОбъектАренды, УслугаАренды, Депозит, ВидДвижения, Сумма FROM AccumulationRegister.АР_ВзаиморасчетыПоАренде WHERE Регистратор = &Document AND Активность");
    // Match the vendor's declared settlement dimensions. The document keeps
    // the exact work unit/service even when contract-level settlements omit
    // those dimensions; never alter the contract merely to manufacture proof.
    SettlementUnit = ?(Contract["АР_ВестиВзаиморасчетыПоОбъектам"], UnitRef, Catalogs["АР_ОбъектыАренды"].EmptyRef());
    SettlementService = ?(Contract["АР_ВестиВзаиморасчетыПоУслугам"], ServiceRef, Catalogs["Номенклатура"].EmptyRef());
    Query.SetParameter("Document", Doc.Ref); Rows = Query.Execute().Select(); Count = 0; Total = 0;
    While Rows.Next() Do
        If Rows["Организация"] <> Doc["Организация"] Or Rows["ДоговорКонтрагента"] <> Contract Or Rows["ОбъектАренды"] <> SettlementUnit Or Rows["УслугаАренды"] <> SettlementService Or Rows["Депозит"] Or Rows["ВидДвижения"] <> AccumulationRecordType.Receipt Then Raise "NATIVE_WORK_MOVEMENTS_MISMATCH"; EndIf;
        Count = Count + 1; Total = Total + Rows["Сумма"];
    EndDo;
    If Count < 1 Or Total <> Data.total Then Raise "NATIVE_WORK_MOVEMENTS_MISMATCH"; EndIf;
    Settlement = ChartsOfAccounts["Хозрасчетный"].FindByCode(Finance.settlementAccount);
    Query.Text = "SELECT COUNT(*) AS Quantity, SUM(Сумма) AS Amount FROM AccountingRegister.Хозрасчетный.RecordsWithExtDimensions(,,Регистратор = &Document AND Активность) WHERE Организация = &Organization AND СчетДт = &Settlement AND СубконтоДт2 = &Contract";
    Query.SetParameter("Organization", Doc["Организация"]); Query.SetParameter("Settlement", Settlement); Query.SetParameter("Contract", Contract);
    Rows = Query.Execute().Select(); Rows.Next();
    If Rows.Quantity < 1 Or Rows.Amount <> Data.total Then Raise "NATIVE_WORK_ACCOUNTING_MISMATCH"; EndIf;
    Return New Structure("actId,documentId,documentKind,number,date,total,posted,contractId,unitId,registerRows,accountingRows", Data.actId, NativeId(Doc.Ref), "АР_НачислениеАренднойПлаты", Doc.Number, Format(Doc.Date, "DF=yyyy-MM-dd"), Doc["СуммаДокумента"], Doc.Posted, NativeId(Contract), NativeId(UnitRef), Count, Rows.Quantity);
EndFunction

Function GetRentalServiceActDocument(SourceId, Environment, ActId)
    Saved = Record("WH_WorkEvents", SourceId, "EventKey", "native_act:" + ActId);
    If Not Saved.Selected() Then Raise "NATIVE_WORK_DOCUMENT_NOT_FOUND"; EndIf;
    If Saved.Environment <> Environment Or Saved.Kind <> "native_service_act" Then Raise "NATIVE_WORK_DOCUMENT_MISMATCH"; EndIf;
    Value = Decode(Saved.Payload);
    If Digest(Value) <> Saved.PayloadHash Or Value.data.actId <> ActId Or Value.documentKind <> "АР_НачислениеАренднойПлаты" Then Raise "NATIVE_WORK_DOCUMENT_MISMATCH"; EndIf;
    Settings = RentalSettings(SourceId, Environment);
    Account = Record("WH_Accounts", SourceId, "ExternalId", Saved.AccountExternalId);
    Lease = RentalSetting(Settings.leases, Account.LeaseExternalId);
    Contract = NativeContract(Lease.externalId);
    Doc = NativeDocument(Value.documentKind, Value.documentId);
    Return Encode(ValidateRentalServiceAct(Doc, Contract.Ref, NativeReference("АР_ОбъектыАренды", Lease.unitExternalId).Ref, NativeReference("Номенклатура", Value.finance.nomenclatureId).Ref, Value.data, Value.finance));
EndFunction
