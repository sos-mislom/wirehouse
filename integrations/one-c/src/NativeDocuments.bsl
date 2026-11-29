// Concat into WH_Exchange only with the reviewed native transport profile.
// Genuine vendor printing; no fabricated PDF, arbitrary path or HTTP here.
// WH_Snapshots Kind=native_pdf keeps the exact pending bytes until verified ACK.
Procedure NativePrintRequireOperator()
    // WH_Exchange also runs in ExternalConnection. Server-only secret storage
    // is deliberately not referenced from this module/context.
    If Not IsInRole("WH_ExchangeOperator") And Not IsInRole("WH_ExchangeAdmin")
        And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_OPERATOR_REQUIRED"; EndIf;
EndProcedure

Function NativePrintLocale()
    // Format/NumberInWords inside the unmodified vendor managers use session
    // locale. Their locale cannot be changed through read-only regional APIs.
    // Configure the dedicated connection/client as ru_RU (/VLru_RU); never
    // mutate global infobase/OS settings or rewrite a rendered vendor PDF.
    If CurrentLocaleCode() <> "ru_RU" Then Raise "NATIVE_PRINT_RUSSIAN_LOCALE_REQUIRED"; EndIf;
    Return "ru_RU";
EndFunction

Function NativePrintKind(Kind)
    If Kind = "rental_accrual_act" Then
        Return New Structure("documentName,layout,title", "АР_НачислениеАренднойПлаты", "Акт", "Акт сдачи-приёмки услуг");
    ElsIf Kind = "meter_reading_act" Then
        Return New Structure("documentName,layout,title", "АР_АктСнятияПоказанийСчетчика", "Акт", "Акт снятия показаний счётчика");
    Else Raise "NATIVE_PRINT_KIND_UNSUPPORTED";
    EndIf;
EndFunction

Procedure NativePrintAddLink(Links, Kind, ExternalId)
    For Each Link In Links Do
        If Link.entityType = Kind And Link.externalId = ExternalId Then Return; EndIf;
    EndDo;
    If Links.Count() >= 20 Then Raise "NATIVE_PRINT_LINK_LIMIT"; EndIf;
    Links.Add(New Structure("entityType,externalId", Kind, ExternalId));
EndProcedure

Function NativePrintScope(SourceId, Environment, Kind, DocumentId)
    Settings = RentalSettings(SourceId, Environment);
    Spec = NativePrintKind(Kind);
    Document = NativeDocument(Spec.documentName, DocumentId);
    If Not Document.Posted Or NativeId(Document["Организация"]) <> Settings.organizationId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
    Links = New Array; AccessLevel = "context";
    If Kind = "rental_accrual_act" Then
        Lease = RentalSetting(Settings.leases, NativeId(Document["ДоговорКонтрагента"]));
        Basis = RentalLeaseDocument(Lease, Settings, True);
        If Document["Контрагент"] <> Basis["Контрагент"] Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
        If Document["Состав"].Count() = 0 Then Raise "NATIVE_PRINT_EMPTY_DOCUMENT"; EndIf;
        For Each Line In Document["Состав"] Do
            If Line["ОбъектАренды"].IsEmpty() Or NativeId(Line["ОбъектАренды"]) <> Lease.unitExternalId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
        EndDo;
        NativePrintAddLink(Links, "leases", Lease.externalId);
    Else
        If Document["Показания"].Count() = 0 Then Raise "NATIVE_PRINT_EMPTY_DOCUMENT"; EndIf;
        For Each Line In Document["Показания"] Do
            Meter = RentalSetting(Settings.meters, NativeId(Line["Счетчик"]));
            If NativeId(Line["Услуга"]) <> Meter.serviceId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
            If Meter.scope = "individual" Then
                If NativeId(Line["ОбъектАренды"]) <> Meter.unitExternalId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                Lease = RentalSetting(Settings.leases, NativeId(Document["ДоговорКонтрагента"]));
                If Lease.unitExternalId <> Meter.unitExternalId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                Basis = RentalLeaseDocument(Lease, Settings, True);
                If Document["Контрагент"] <> Basis["Контрагент"] Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                NativePrintAddLink(Links, "leases", Lease.externalId);
            Else
                // Common observation has no invented tenant/contract anchor.
                // Its vendor PDF contains multiple allocations; a property-
                // wide meter grant must not expose other tenants' finances.
                AccessLevel = "staff";
                If Not Document["ДоговорКонтрагента"].IsEmpty() Or Not Document["Контрагент"].IsEmpty() Then Raise "NATIVE_PRINT_COMMON_ANCHOR_FORBIDDEN"; EndIf;
                Unit = RentalSetting(Settings.units, NativeId(Line["ОбъектАренды"]));
                If Unit.propertyExternalId <> Meter.propertyExternalId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                Contract = Line["ДоговорКонтрагента"];
                If Contract.IsEmpty() Or NativeId(Contract["Организация"]) <> Settings.organizationId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                Lease = RentalSetting(Settings.leases, NativeId(Contract));
                If Lease.unitExternalId <> Unit.externalId Or Line["Контрагент"] <> Contract.Owner Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
                RentalLeaseDocument(Lease, Settings, True);
                If NativeId(Document["Услуга"]) <> Meter.serviceId Then Raise "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE"; EndIf;
            EndIf;
            NativePrintAddLink(Links, "meters", Meter.externalId);
        EndDo;
    EndIf;
    Return New Structure("document,spec,links,accessLevel", Document, Spec, Links, AccessLevel);
EndFunction

Function NativePrintVersionOf(Reference)
    If Reference.IsEmpty() Then Return ""; EndIf;
    Object = Reference.GetObject();
    If Object = Undefined Then Raise "NATIVE_PRINT_REFERENCE_UNAVAILABLE"; EndIf;
    // Internal native-version serialization is local cache metadata, not a
    // cross-system format or a log. It never contains an access credential.
    Return ValueToStringInternal(Object.DataVersion);
EndFunction

Function NativePrintFingerprint(Scope, Kind, DocumentId)
    Document = Scope.document;
    Data = New Structure("kind,nativeId,layout,configuration,printContract", Kind, DocumentId, Scope.spec.layout, Metadata.Version, 1);
    // A cached Russian PDF may be inspected/retried from another locale. Only
    // a fresh vendor render requires the actual dedicated session to be ru_RU.
    Data.Insert("locale", "ru_RU"); Data.Insert("language", "ru");
    Data.Insert("documentVersion", ValueToStringInternal(Document.DataVersion));
    Data.Insert("organizationVersion", NativePrintVersionOf(Document["Организация"]));
    Data.Insert("counterpartyVersion", NativePrintVersionOf(Document["Контрагент"]));
    Data.Insert("contractVersion", NativePrintVersionOf(Document["ДоговорКонтрагента"]));
    Data.Insert("links", Scope.links);
    Data.Insert("accessLevel", Scope.accessLevel);
    Related = New Array;
    If Kind = "rental_accrual_act" Then Lines = Document["Состав"]; Else Lines = Document["Показания"]; EndIf;
    For Each Line In Lines Do
        // The accrual table's physical field is Номенклатура; «Услуга» is
        // only its vendor synonym. Reading rows actually use Услуга.
        ServiceField = ?(Kind = "rental_accrual_act", "Номенклатура", "Услуга");
        Item = New Structure("unit,service", NativePrintVersionOf(Line["ОбъектАренды"]), NativePrintVersionOf(Line[ServiceField]));
        If Kind = "meter_reading_act" Then
            Item.Insert("meter", NativePrintVersionOf(Line["Счетчик"]));
            If Scope.accessLevel = "staff" Then
                Item.Insert("contract", NativePrintVersionOf(Line["ДоговорКонтрагента"]));
                Item.Insert("counterparty", NativePrintVersionOf(Line["Контрагент"]));
            EndIf;
        EndIf;
        Related.Add(Item);
    EndDo;
    Data.Insert("relatedVersions", Related);
    Return Digest(Data);
EndFunction

Function NativePrintRow(SourceId, ExternalId)
    Row = InformationRegisters.WH_Snapshots.CreateRecordManager();
    Row.SourceId = SourceId; Row.Kind = "native_pdf"; Row.ExternalId = ExternalId; Row.Read();
    Row.SourceId = SourceId; Row.Kind = "native_pdf"; Row.ExternalId = ExternalId;
    Return Row;
EndFunction

Function NativePrintBinary(Scope)
    If TransactionActive() Then Raise "NATIVE_PRINT_DURING_TRANSACTION_FORBIDDEN"; EndIf;
    NativePrintLocale();
    Collection = УправлениеПечатью.ПодготовитьКоллекциюПечатныхФорм(Scope.spec.layout);
    OutputParameters = УправлениеПечатью.ПодготовитьСтруктуруПараметровВывода();
    OutputParameters.Insert("КодЯзыка", "ru");
    References = New Array; References.Add(Scope.document.Ref);
    Parameters = New Structure("КодЯзыка", "ru"); PrintedObjects = New ValueList;
    Documents[Scope.spec.documentName].Печать(References, Parameters, Collection, PrintedObjects, OutputParameters);
    If Collection.Count() <> 1 Or Collection[0]["ИмяМакета"] <> Scope.spec.layout Then Raise "NATIVE_PRINT_FORM_MISMATCH"; EndIf;
    Spreadsheet = Collection[0]["ТабличныйДокумент"];
    If TypeOf(Spreadsheet) <> Type("SpreadsheetDocument") Then Raise "NATIVE_PRINT_SPREADSHEET_REQUIRED"; EndIf;
    TemporaryFile = GetTempFileName("pdf");
    Try
        Spreadsheet.Write(TemporaryFile, SpreadsheetDocumentFileType.PDF);
        Binary = New BinaryData(TemporaryFile);
        If Binary.Size() < 256 Or Binary.Size() > 12000000 Then Raise "NATIVE_PRINT_FILE_SIZE_LIMIT"; EndIf;
        Base64 = Base64String(Binary);
        If Left(Base64, 7) <> "JVBERi0" Then Raise "NATIVE_PRINT_PDF_REQUIRED"; EndIf;
        Hasher = New DataHashing(HashFunction.SHA256); Hasher.Append(Binary);
        SHA256 = Lower(GetHexStringFromBinaryData(Hasher.HashSum));
        If StrLen(SHA256) <> 64 Then Raise "NATIVE_PRINT_HASH_FAILED"; EndIf;
        DeleteFiles(TemporaryFile);
        Return New Structure("contentBase64,sha256,sizeBytes", Base64, SHA256, Binary.Size());
    Except
        Try DeleteFiles(TemporaryFile); Except EndTry;
        Raise;
    EndTry;
EndFunction

Function PrepareNativePrint(SourceId, Environment, Kind, DocumentId) Export
    NativePrintRequireOperator();
    Scope = NativePrintScope(SourceId, Environment, Kind, DocumentId);
    DocumentId = NativeId(Scope.document.Ref);
    ExternalId = Kind + ":" + DocumentId;
    Fingerprint = NativePrintFingerprint(Scope, Kind, DocumentId);
    Row = NativePrintRow(SourceId, ExternalId);
    If Row.Selected() And Row.PayloadHash = Fingerprint Then Return Encode(Decode(Row.Payload).body); EndIf;
    // A changed native document never overwrites an unacknowledged PDF version.
    If Row.Selected() And Not Decode(Row.Payload).acknowledged Then Raise "NATIVE_PRINT_PENDING_VERSION"; EndIf;
    Printed = NativePrintBinary(Scope);
    BeginTransaction();
    Try
        SourceRecord(SourceId, Environment, True);
        CurrentScope = NativePrintScope(SourceId, Environment, Kind, DocumentId);
        If NativePrintFingerprint(CurrentScope, Kind, DocumentId) <> Fingerprint Then Raise "NATIVE_PRINT_CHANGED_DURING_RENDER"; EndIf;
        Row = NativePrintRow(SourceId, ExternalId);
        If Row.Selected() And Row.PayloadHash = Fingerprint Then
            Result = Decode(Row.Payload).body; CommitTransaction(); Return Encode(Result);
        EndIf;
        If Row.Selected() And Not Decode(Row.Payload).acknowledged Then Raise "NATIVE_PRINT_PENDING_VERSION"; EndIf;
        Version = Row.Version + 1;
        Body = New Structure("externalId,version,name,category,fileName,mimeType,contentBase64,accessLevel,issuedOn,links", ExternalId, Version, Scope.spec.title + " № " + TrimAll(Scope.document.Number) + ".pdf", "act", Kind + "-" + DocumentId + ".pdf", "application/pdf", Printed.contentBase64, Scope.accessLevel, Format(Scope.document.Date, "DF=yyyy-MM-dd"), Scope.links);
        Body.Insert("capturedAt", Undefined); Body.Insert("captureLocalTime", Undefined);
        Cache = New Structure("schemaVersion,kind,nativeId,sha256,sizeBytes,body,acknowledged", 1, Kind, DocumentId, Printed.sha256, Printed.sizeBytes, Body, False);
        Row.PayloadHash = Fingerprint; Row.Version = Version; Row.Payload = Encode(Cache); Row.Write();
        CommitTransaction(); Return Encode(Body);
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndFunction

Function ClaimNativePrint(SourceId, Environment) Export
    NativePrintRequireOperator();
    RentalSettings(SourceId, Environment);
    Query = New Query("SELECT ExternalId, Payload FROM InformationRegister.WH_Snapshots WHERE SourceId = &SourceId AND Kind = &Kind ORDER BY ExternalId");
    Query.SetParameter("SourceId", SourceId); Query.SetParameter("Kind", "native_pdf");
    Rows = Query.Execute().Select();
    While Rows.Next() Do
        Cache = Decode(Rows.Payload);
        If Cache.acknowledged Then Continue; EndIf;
        Scope = NativePrintScope(SourceId, Environment, Cache.kind, Cache.nativeId);
        If Scope.accessLevel = "staff" And Cache.body.accessLevel <> "staff" Then Raise "NATIVE_PRINT_CACHE_ACCESS_CHANGED"; EndIf;
        // Exact bytes and version survive network failure or process restart.
        Return Encode(New Structure("body,sha256,sizeBytes", Cache.body, Cache.sha256, Cache.sizeBytes));
    EndDo;
    Return Encode(Undefined);
EndFunction

Procedure ConfirmNativePrint(SourceId, Environment, ReceiptText) Export
    NativePrintRequireOperator();
    Receipt = Decode(ReceiptText);
    CheckKeys(Receipt, "externalId,version,sha256,documentId");
    CheckText(Receipt.externalId); CheckVersion(Receipt.version); CheckText(Receipt.sha256, 64); CheckText(Receipt.documentId);
    BeginTransaction();
    Try
        SourceRecord(SourceId, Environment, True);
        Row = NativePrintRow(SourceId, Receipt.externalId);
        If Not Row.Selected() Then Raise "NATIVE_PRINT_CACHE_NOT_FOUND"; EndIf;
        Cache = Decode(Row.Payload);
        NativePrintScope(SourceId, Environment, Cache.kind, Cache.nativeId);
        If Cache.body.version <> Receipt.version Or Cache.sha256 <> Receipt.sha256 Then Raise "NATIVE_PRINT_ACK_MISMATCH"; EndIf;
        If Cache.acknowledged Then
            If Cache.documentId <> Receipt.documentId Then Raise "NATIVE_PRINT_ACK_MISMATCH"; EndIf;
        EndIf;
        Cache.Insert("acknowledged", True); Cache.Insert("documentId", Receipt.documentId);
        Row.Payload = Encode(Cache); Row.Write();
        CommitTransaction();
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndProcedure

Function QueueNativePrints(SourceId, Environment, Limit = 2, Deadline = Undefined) Export
    NativePrintRequireOperator();
    CheckNumber(Limit);
    If Limit < 1 Or Limit > 10 Or Int(Limit) <> Limit Then Raise "NATIVE_PRINT_BATCH_LIMIT"; EndIf;
    If Deadline = Undefined Then Deadline = CurrentDate() + 15; EndIf;
    If TypeOf(Deadline) <> Type("Date") Then Raise "NATIVE_PRINT_DEADLINE_REQUIRED"; EndIf;
    Settings = RentalSettings(SourceId, Environment);
    Contracts = New Array; MeterRefs = New Array;
    For Each Lease In Settings.leases Do Contracts.Add(NativeContract(Lease.externalId, True).Ref); EndDo;
    For Each Meter In Settings.meters Do MeterRefs.Add(NativeReference("АР_Счетчики", Meter.externalId, True).Ref); EndDo;
    Targets = New Array;
    If Contracts.Count() > 0 Then
        Query = New Query("SELECT Ref AS DocumentRef FROM Document.АР_НачислениеАренднойПлаты WHERE Posted AND NOT DeletionMark AND Организация = &Org AND ДоговорКонтрагента IN (&Contracts) ORDER BY Date, Ref");
        Query.SetParameter("Org", NativeReference("Организации", Settings.organizationId, True).Ref); Query.SetParameter("Contracts", Contracts);
        Rows = Query.Execute().Select();
        While Rows.Next() Do Targets.Add(New Structure("kind,nativeId", "rental_accrual_act", NativeId(Rows.DocumentRef))); EndDo;
    EndIf;
    If MeterRefs.Count() > 0 Then
        Query = New Query("SELECT DISTINCT Ref AS DocumentRef FROM Document.АР_АктСнятияПоказанийСчетчика.Показания WHERE Ref.Posted AND NOT Ref.DeletionMark AND Ref.Организация = &Org AND Счетчик IN (&Meters) ORDER BY Ref");
        Query.SetParameter("Org", NativeReference("Организации", Settings.organizationId, True).Ref); Query.SetParameter("Meters", MeterRefs);
        Rows = Query.Execute().Select();
        While Rows.Next() Do Targets.Add(New Structure("kind,nativeId", "meter_reading_act", NativeId(Rows.DocumentRef))); EndDo;
    EndIf;
    If Targets.Count() > 1000 Then Raise "NATIVE_PRINT_SCOPE_LIMIT"; EndIf;
    Prepared = 0; Pending = 0; Unchanged = 0; Scanned = 0;
    For Each Target In Targets Do
        If Prepared >= Limit Or CurrentDate() >= Deadline Then Break; EndIf;
        Scanned = Scanned + 1;
        // Drain an earlier immutable version before rendering a newer one.
        // Raising PENDING_VERSION here would prevent the sender reaching its
        // claim/ACK phase and deadlock an otherwise safe lost-ACK retry.
        Row = NativePrintRow(SourceId, Target.kind + ":" + Target.nativeId);
        If Row.Selected() Then
            If Not Decode(Row.Payload).acknowledged Then Pending = Pending + 1; Continue; EndIf;
            Scope = NativePrintScope(SourceId, Environment, Target.kind, Target.nativeId);
            If Row.PayloadHash = NativePrintFingerprint(Scope, Target.kind, Target.nativeId) Then
                Unchanged = Unchanged + 1; Continue;
            EndIf;
        EndIf;
        PrepareNativePrint(SourceId, Environment, Target.kind, Target.nativeId);
        Prepared = Prepared + 1;
    EndDo;
    Return Encode(New Structure("prepared,pending,unchanged,scanned", Prepared, Pending, Unchanged, Scanned));
EndFunction
