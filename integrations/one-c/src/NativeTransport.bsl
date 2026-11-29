// Server-only native transport. No COM/processes/HTTP inside a native transaction.
// This source is prepared separately; candidate3 is immutable.
Function JSONEncode(Value)
    Writer = New JSONWriter;
    Writer.SetString();
    WriteJSON(Writer, Value);
    Return Writer.Close();
EndFunction

Function JSONDecode(Text)
    Reader = New JSONReader;
    Reader.SetString(Text);
    Result = ReadJSON(Reader);
    Reader.Close();
    Return Result;
EndFunction

Function SafeCode(Error)
    // No arbitrary exception text, URL, response body, header or token in journal.
    Text = Error.Description;
    Codes = "EXCHANGE_BUSY,EXCHANGE_DISABLED,EXCHANGE_TOKEN_NOT_CONFIGURED,EXCHANGE_SECRET_STORAGE_FAILED,"
        + "EXCHANGE_OPERATOR_REQUIRED,EXCHANGE_ADMIN_REQUIRED,EXCHANGE_PROFILE_MISMATCH,CAPABILITIES_MISMATCH,"
        + "CRM_UNAVAILABLE,EXCHANGE_DEADLINE_REACHED,INVALID_EXCHANGE_CONTEXT,CRM_INVALID_JSON,CRM_RESPONSE_TOO_LARGE,CRM_REDIRECT_REJECTED,"
        + "CRM_HTTP_400,CRM_HTTP_401,CRM_HTTP_403,CRM_HTTP_404,CRM_HTTP_409,CRM_HTTP_422,CRM_HTTP_429,CRM_HTTP_500,CRM_HTTP_502,CRM_HTTP_503,"
        + "INVALID_CRM_RECEIPT,INVALID_CLAIM_RESPONSE,INVALID_CLAIM_MESSAGE,OUTGOING_PACKET_MISMATCH,INVALID_ONE_C_RECEIPT,INVALID_NATIVE_READING_RESULT,"
        + "ENVIRONMENT_MISMATCH,SOURCE_NOT_CONFIGURED,ADAPTER_CONFIGURATION_MISMATCH,ADAPTER_VERSION_UNREVIEWED,RENTAL_PROFILE_NOT_CONFIGURED,"
        + "NATIVE_CONFIRMED_READING_AMBIGUOUS,NATIVE_CONFIRMED_READING_SCOPE_MISMATCH,NATIVE_READING_PRECISION_UNSUPPORTED,NATIVE_READING_MOVEMENTS_MISMATCH,"
        + "SOURCE_RETIRED,NATIVE_CONTRACT_ANALYTICS_REQUIRED,INVALID_NATIVE_DOCUMENT_RECEIPT,NATIVE_PRINT_REMOTE_LIMIT,"
        + "NATIVE_PRINT_RUSSIAN_LOCALE_REQUIRED,NATIVE_PRINT_SCOPE_LIMIT,NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE,"
        + "NATIVE_PRINT_PENDING_VERSION,NATIVE_PRINT_CHANGED_DURING_RENDER,NATIVE_PRINT_CACHE_ACCESS_CHANGED,"
        + "NATIVE_PRINT_RENDER_FAILED,NATIVE_PRINT_INVALID_PDF,NATIVE_PRINT_TOO_LARGE,INVALID_NATIVE_SERVICE_ACT_RESULT,"
        + "NATIVE_RECONCILIATION_HISTORY_LIMIT,NATIVE_RECONCILIATION_SCOPE_LIMIT,NATIVE_RECONCILIATION_CACHE_MISMATCH,INVALID_RECONCILIATION_RECEIPT,"
        + "NATIVE_TOMBSTONE_SNAPSHOT_REQUIRED,NATIVE_TOMBSTONE_SNAPSHOT_MISMATCH";
    For Each Code In StrSplit(Codes, ",") Do
        If StrFind(Text, Code) > 0 Then Return Code; EndIf;
    EndDo;
    Return "EXCHANGE_OPERATION_UNCERTAIN";
EndFunction

Function Configuration(SourceId)
    Result = InformationRegisters.WH_TransportConnections.CreateRecordManager();
    Result.SourceId = SourceId;
    Result.Read();
    If Not Result.Selected() Or Not Result.Enabled Then Raise "EXCHANGE_DISABLED"; EndIf;
    WH_Exchange.SourceAdapterInfo(SourceId, Result.Environment);
    Return Result;
EndFunction

Procedure ValidateEndpoint(Host, Port, Secure, Environment) Export
    WH_TransportSecrets.RequireAdministrator();
    CheckEndpoint(Host, Port, Secure, Environment);
EndProcedure

Procedure CheckEndpoint(Host, Port, Secure, Environment)
    If Environment <> "test" And Environment <> "production" Then Raise "INVALID_ENVIRONMENT"; EndIf;
    If TypeOf(Host) <> Type("String") Or StrLen(Host) = 0 Or StrLen(Host) > 253
        Or TrimAll(Host) <> Host Or Lower(Host) <> Host Then Raise "INVALID_EXCHANGE_HOST"; EndIf;
    For Index = 1 To StrLen(Host) Do
        If StrFind("abcdefghijklmnopqrstuvwxyz0123456789.-:", Mid(Host, Index, 1)) = 0 Then Raise "INVALID_EXCHANGE_HOST"; EndIf;
    EndDo;
    If TypeOf(Port) <> Type("Number") Or Int(Port) <> Port Or Port < 1 Or Port > 65535 Then Raise "INVALID_EXCHANGE_PORT"; EndIf;
    If TypeOf(Secure) <> Type("Boolean") Then Raise "INVALID_EXCHANGE_TLS"; EndIf;
    If Environment = "test" Then
        If Host <> "127.0.0.1" Or Port <> 5499 Or Secure Then Raise "EXCHANGE_TEST_LOOPBACK_REQUIRED"; EndIf;
    Else
        If Not Secure Or Port <> 443 Or Host <> ApprovedProductionHost() Then Raise "EXCHANGE_PRODUCTION_ORIGIN_REQUIRED"; EndIf;
    EndIf;
EndProcedure

Function ApprovedProductionHost()
    Return "sklad-kontur.92.118.115.96.nip.io";
EndFunction

Function TraceIdForRun(RunId)
    Result = Lower(StrReplace(RunId, "-", ""));
    If StrLen(Result) <> 32 Then Raise "INVALID_EXCHANGE_TRACE_ID"; EndIf;
    For Index = 1 To StrLen(Result) Do
        If StrFind("0123456789abcdef", Mid(Result, Index, 1)) = 0 Then Raise "INVALID_EXCHANGE_TRACE_ID"; EndIf;
    EndDo;
    Return Result;
EndFunction

Function NewTransportContext(Config, TraceId, Deadline)
    // This context lives only in one RunSource stack, never in a register or
    // module variable. Requests still load the current scoped token separately.
    Return New Structure("sourceId,environment,host,port,secure,traceId,deadline,connection", Config.SourceId, Config.Environment, Config.Host, Config.Port, Config.Secure, TraceId, Deadline, Undefined);
EndFunction

Function OpenConnection(Config)
    If TransactionActive() Then Raise "HTTP_DURING_NATIVE_TRANSACTION_FORBIDDEN"; EndIf;
    CheckEndpoint(Config.Host, Config.Port, Config.Secure, Config.Environment);
    SecureConnection = Undefined;
    If Config.Secure Then
        SecureConnection = New OpenSSLSecureConnection(, New OSCertificationAuthorityCertificates);
    EndIf;
    Return New HTTPConnection(Config.Host, Config.Port,,,,15,SecureConnection);
EndFunction

Function PerformRequest(Connection, HTTPRequest, Data, Suffix, Deadline)
    // Only the read-only capabilities GET may be attempted a second time.
    // POST results can be unknown even on a network exception: never resend.
    CanRetry = Data = Undefined And Suffix = "/capabilities";
    Attempts = ?(CanRetry, 2, 1);
    For Attempt = 1 To Attempts Do
        If CurrentDate() >= Deadline Then Raise "EXCHANGE_DEADLINE_REACHED"; EndIf;
        Try
            If Data = Undefined Then Return Connection.Get(HTTPRequest); Else Return Connection.Post(HTTPRequest); EndIf;
        Except
            Failure = ErrorInfo();
            If Attempt = Attempts Or Not Failure.IsErrorOfCategory(ErrorCategory.NetworkError, True)
                Or CurrentDate() + 15 >= Deadline Then Raise "CRM_UNAVAILABLE"; EndIf;
        EndTry;
    EndDo;
EndFunction

Function Request(Config, Suffix, Data = Undefined, TraceId = "", Transport = Undefined)
    If TransactionActive() Then Raise "HTTP_DURING_NATIVE_TRANSACTION_FORBIDDEN"; EndIf;
    If TraceIdForRun(TraceId) <> TraceId Then Raise "INVALID_EXCHANGE_TRACE_ID"; EndIf;
    CheckEndpoint(Config.Host, Config.Port, Config.Secure, Config.Environment);
    If Transport = Undefined Then Raise "INVALID_EXCHANGE_CONTEXT"; EndIf;
    If Transport.sourceId <> Config.SourceId Or Transport.environment <> Config.Environment
        Or Transport.host <> Config.Host Or Transport.port <> Config.Port Or Transport.secure <> Config.Secure
        Or Transport.traceId <> TraceId Then Raise "INVALID_EXCHANGE_CONTEXT"; EndIf;
    // Suffix is constructed exclusively below, never supplied by a message.
    Headers = New Map;
    Headers.Insert("Authorization", "Bearer " + WH_TransportSecrets.LoadToken(Config.SourceId));
    Headers.Insert("Content-Type", "application/json");
    Headers.Insert("Accept", "application/json");
    Headers.Insert("X-Trace-ID", TraceId);
    If Transport.connection = Undefined Then Transport.connection = OpenConnection(Config); EndIf;
    HTTPRequest = New HTTPRequest("/api/integrations/accounting/" + Config.SourceId + Suffix, Headers);
    If Data <> Undefined Then HTTPRequest.SetBodyFromString(JSONEncode(Data), TextEncoding.UTF8, ByteOrderMarkUse.DontUse); EndIf;
    Response = PerformRequest(Transport.connection, HTTPRequest, Data, Suffix, Transport.deadline);
    If Response.StatusCode >= 300 And Response.StatusCode < 400 Then Raise "CRM_REDIRECT_REJECTED"; EndIf;
    If Response.StatusCode < 200 Or Response.StatusCode >= 300 Then Raise "CRM_HTTP_" + Format(Response.StatusCode, "NG=0"); EndIf;
    Body = Response.GetBodyAsString(TextEncoding.UTF8);
    If StrLen(Body) > 4194304 Then Raise "CRM_RESPONSE_TOO_LARGE"; EndIf;
    Try Result = JSONDecode(Body); Except Raise "CRM_INVALID_JSON"; EndTry;
    If TypeOf(Result) <> Type("Structure") Then Raise "CRM_INVALID_JSON"; EndIf;
    Return Result;
EndFunction

Function ArrayHas(Values, Value)
    Return TypeOf(Values) = Type("Array") And Values.Find(Value) <> Undefined;
EndFunction

Function Verify(Config, TraceId, DocumentOptions, Transport)
    Remote = Request(Config, "/capabilities", Undefined, TraceId, Transport);
    If Remote.sourceId <> Config.SourceId Or Remote.environment <> Config.Environment Or Remote.schemaVersion <> 1
        Or Not ArrayHas(Remote.incomingKinds, "accounts") Or Not ArrayHas(Remote.outgoingKinds, "readings") Then Raise "CAPABILITIES_MISMATCH"; EndIf;
    Info = JSONDecode(WH_Exchange.SourceAdapterInfo(Config.SourceId, Config.Environment));
    If Not Info.supportsSourceProfiles Or Not Info.nativeProfileReady Or Info.nativeProfile <> Config.Profile Then Raise "EXCHANGE_PROFILE_MISMATCH"; EndIf;
    For Each Kind In Info.outgoingKinds Do
        If Not ArrayHas(Remote.incomingKinds, Kind) Then Raise "CAPABILITIES_MISMATCH"; EndIf;
    EndDo;
    WH_Exchange.InspectState(Config.SourceId, Config.Environment);
    Incoming = New Array;
    For Each Kind In StrSplit("readings,work_results,work_reopened,service_acts", ",") Do
        If Kind = "service_acts" And Config.Profile = "rentestate30" Then
            If Not Remote.Property("nativeServiceActResults") Then Continue; EndIf;
            If TypeOf(Remote.nativeServiceActResults) <> Type("Boolean") Or Not Remote.nativeServiceActResults Then Continue; EndIf;
        EndIf;
        If ArrayHas(Info.incomingKinds, Kind) And ArrayHas(Remote.outgoingKinds, Kind) Then Incoming.Add(Kind); EndIf;
    EndDo;
    If Info.meterRegistrations And (Info.nativeProfile = "bp30" Or Info.nativeMeterRegistrations)
        And ArrayHas(Remote.outgoingKinds, "meter_registrations") Then Incoming.Add("meter_registrations"); EndIf;
    If DocumentOptions <> Undefined And Config.Profile = "rentestate30" Then
        If Remote.Property("reconciliation") Then
            If TypeOf(Remote.reconciliation) <> Type("Boolean") Then Raise "CAPABILITIES_MISMATCH"; EndIf;
            DocumentOptions.reconciliation = Remote.reconciliation;
        EndIf;
        If DocumentOptions.reconciliation Then
            If Not Remote.Property("reconciliationDue") Then Raise "CAPABILITIES_MISMATCH"; EndIf;
            If TypeOf(Remote.reconciliationDue) <> Type("Boolean") Then Raise "CAPABILITIES_MISMATCH"; EndIf;
            DocumentOptions.reconciliationDue = Remote.reconciliationDue;
        EndIf;
        If Remote.Property("sourceDocuments") Then
            If TypeOf(Remote.sourceDocuments) = Type("Boolean") Then DocumentOptions.enabled = Remote.sourceDocuments; EndIf;
        EndIf;
        If DocumentOptions.enabled And Remote.Property("maxPdfBytes") Then
            If TypeOf(Remote.maxPdfBytes) <> Type("Number") Or Remote.maxPdfBytes < 1 Or Int(Remote.maxPdfBytes) <> Remote.maxPdfBytes Then Raise "CAPABILITIES_MISMATCH"; EndIf;
            DocumentOptions.maxPdfBytes = Min(12000000, Remote.maxPdfBytes);
        EndIf;
    EndIf;
    Return Incoming;
EndFunction

Function SendNativeDocuments(Config, TraceId, Options, Deadline, Result, Transport)
    Sent = 0;
    If Config.Profile <> "rentestate30" Or Not Options.enabled Or CurrentDate() >= Deadline Then Return Sent; EndIf;
    // First drain cached immutable bytes, including an interrupted prior ACK.
    // Only then render a bounded number of new/changed native documents.
    For Phase = 1 To 2 Do
        If Phase = 2 Then
            If CurrentDate() >= Deadline Then Break; EndIf;
            WH_Exchange.QueueNativePrints(Config.SourceId, Config.Environment, 2, Min(Deadline, CurrentDate() + 10));
        EndIf;
        For Index = 1 To 2 Do
            If CurrentDate() >= Deadline Then Break; EndIf;
            Claimed = JSONDecode(WH_Exchange.ClaimNativePrint(Config.SourceId, Config.Environment));
            If Claimed = Undefined Then Break; EndIf;
            If Claimed.sizeBytes > Options.maxPdfBytes Then Raise "NATIVE_PRINT_REMOTE_LIMIT"; EndIf;
            Answer = Request(Config, "/documents", Claimed.body, TraceId, Transport);
            If Not Answer.Property("item") Or Not Answer.Property("duplicate") Then Raise "INVALID_NATIVE_DOCUMENT_RECEIPT"; EndIf;
            If TypeOf(Answer.item) <> Type("Structure") Or TypeOf(Answer.duplicate) <> Type("Boolean") Then Raise "INVALID_NATIVE_DOCUMENT_RECEIPT"; EndIf;
            Item = Answer.item;
            If Item.source <> "one_c" Or Item.sourceId <> Config.SourceId Or Item.sourceExternalId <> Claimed.body.externalId
                Or Item.sourceVersion <> Claimed.body.version Or Item.sha256 <> Claimed.sha256
                Or Item.sizeBytes <> Claimed.sizeBytes Or Item.mimeType <> "application/pdf" Then Raise "INVALID_NATIVE_DOCUMENT_RECEIPT"; EndIf;
            Try
                If TypeOf(Item.id) <> Type("String") Or String(New UUID(Item.id)) <> Item.id Then Raise "INVALID_NATIVE_DOCUMENT_RECEIPT"; EndIf;
            Except
                Raise "INVALID_NATIVE_DOCUMENT_RECEIPT";
            EndTry;
            WH_Exchange.ConfirmNativePrint(Config.SourceId, Config.Environment, JSONEncode(New Structure("externalId,version,sha256,documentId", Claimed.body.externalId, Claimed.body.version, Claimed.sha256, Item.id)));
            Sent = Sent + 1;
            Result.sent = Result.sent + 1;
            If Answer.duplicate Then Result.duplicates = Result.duplicates + 1; EndIf;
        EndDo;
    EndDo;
    Return Sent;
EndFunction

Procedure SendNativeReconciliation(Config, TraceId, Options, Deadline, Transport)
    If Config.Profile <> "rentestate30" Or Not Options.reconciliation Or CurrentDate() >= Deadline Then Return; EndIf;
    Body = JSONDecode(WH_Exchange.ClaimNativeReconciliation(Config.SourceId, Config.Environment, Options.reconciliationDue));
    If Body = Undefined Or CurrentDate() >= Deadline Then Return; EndIf;
    Answer = Request(Config, "/reconciliation", Body, TraceId, Transport);
    If Not Answer.Property("item") Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
    Item = Answer.item;
    If Item.sourceId <> Config.SourceId Or Item.kind <> "reconciliation" Or Item.runId <> Body.runId Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
    If Item.status <> "ok" And Item.status <> "differences" Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
    WH_Exchange.ConfirmNativeReconciliation(Config.SourceId, Config.Environment, Body.runId, Item.id);
EndProcedure

Function TakeLease(RunId)
    BeginTransaction();
    Try
        Lock = New DataLock;
        Lock.Add("InformationRegister.WH_TransportLease").SetValue("RunnerKey", "exchange");
        Lock.Lock();
        Lease = InformationRegisters.WH_TransportLease.CreateRecordManager();
        Lease.RunnerKey = "exchange";
        Lease.Read();
        If Lease.Selected() And Lease.ExpiresAt > CurrentDate() Then
            CommitTransaction();
            Return False;
        EndIf;
        Lease.RunnerKey = "exchange";
        Lease.RunId = RunId;
        Lease.ExpiresAt = CurrentDate() + 1200;
        Lease.Write();
        CommitTransaction();
    Except
        RollbackTransaction();
        Raise;
    EndTry;
    Return True;
EndFunction

Procedure ReleaseLease(RunId)
    BeginTransaction();
    Try
        Lock = New DataLock;
        Lock.Add("InformationRegister.WH_TransportLease").SetValue("RunnerKey", "exchange");
        Lock.Lock();
        Lease = InformationRegisters.WH_TransportLease.CreateRecordManager();
        Lease.RunnerKey = "exchange";
        Lease.Read();
        If Lease.Selected() And Lease.RunId = RunId Then Lease.Delete(); EndIf;
        CommitTransaction();
    Except
        RollbackTransaction();
        Raise;
    EndTry;
EndProcedure

Function PreviousRun(SourceId)
    Query = New Query("SELECT TOP 1 FailureCount, RetryAt FROM InformationRegister.WH_TransportJournal WHERE SourceId = &SourceId ORDER BY FinishedAt DESC, RunId DESC");
    Query.SetParameter("SourceId", SourceId);
    Rows = Query.Execute().Select();
    If Rows.Next() Then Return New Structure("failures,retryAt", Rows.FailureCount, Rows.RetryAt); EndIf;
    Return New Structure("failures,retryAt", 0, Date(1, 1, 1));
EndFunction

Procedure SaveRun(RunId, SourceId, Result, StartedAt, Status, Code, DocumentOnlyFailure = False)
    Row = InformationRegisters.WH_TransportJournal.CreateRecordManager();
    Row.RunId = RunId;
    Row.SourceId = SourceId;
    Row.StartedAt = StartedAt;
    Row.FinishedAt = CurrentDate();
    Row.Status = Status;
    Row.ErrorCode = Code;
    Row.Sent = Result.sent;
    Row.Received = Result.received;
    Row.Rejected = Result.rejected;
    Row.Duplicates = Result.duplicates;
    Previous = PreviousRun(SourceId);
    Row.FailureCount = ?(Status = "failed" And Not DocumentOnlyFailure, Min(Previous.failures + 1, 6), 0);
    Row.RetryAt = ?(Status = "failed" And Not DocumentOnlyFailure, CurrentDate() + Min(60 * Pow(2, Row.FailureCount - 1), 1800), Date(1, 1, 1));
    Row.Write();
    // Durable journal RunId and the HTTP trace are the same UUID identity.
    // Only fixed metadata is logged, never URLs, payloads, headers or keys.
    Try WriteLogEvent("Wirehouse.Exchange", EventLogLevel.Information,,, "trace_id=" + TraceIdForRun(RunId) + "; status=" + Status); Except EndTry;
EndProcedure

Function RunSource(SourceId, Manual = False) Export
    WH_TransportSecrets.RequireOperator();
    Config = Configuration(SourceId);
    If Not Manual And PreviousRun(SourceId).retryAt > CurrentDate() Then Return New Structure("status", "backoff"); EndIf;
    RunId = String(New UUID);
    TraceId = TraceIdForRun(RunId);
    If Not TakeLease(RunId) Then Return New Structure("status", "busy"); EndIf;
    StartedAt = CurrentDate();
    Deadline = StartedAt + 60;
    Transport = NewTransportContext(Config, TraceId, Deadline);
    Result = New Structure("sent,received,rejected,duplicates", 0, 0, 0, 0);
    Status = "ok";
    Code = "";
    DocumentOnlyFailure = False;
    DocumentOptions = New Structure("enabled,maxPdfBytes,reconciliation,reconciliationDue", False, 12000000, False, False);
    Try
        Incoming = Verify(Config, TraceId, DocumentOptions, Transport);
        // An explicit "Обменять" requests a fresh complete check after this
        // delivery pass. Scheduled runs retain the backend's 24-hour cadence.
        If Manual And DocumentOptions.reconciliation Then DocumentOptions.reconciliationDue = True; EndIf;
        WH_Exchange.QueueAll(SourceId, Config.Environment);
        For Index = 1 To 10 Do
            If CurrentDate() >= Deadline Then Break; EndIf;
            Outgoing = JSONDecode(WH_Exchange.ClaimOutgoing(SourceId, Config.Environment));
            If Outgoing = Undefined Then Break; EndIf;
            Packet = Outgoing.packet;
            If Packet.environment <> Config.Environment Or Packet.messageId <> Outgoing.messageId Or Packet.schemaVersion <> 1
                Or StrSplit("properties,units,tenants,leases,meters,accounts,statements", ",").Find(Packet.kind) = Undefined Then Raise "OUTGOING_PACKET_MISMATCH"; EndIf;
            Answer = Request(Config, "/messages", Packet, TraceId, Transport);
            If Answer.status <> "applied" And Answer.status <> "failed" Then Raise "INVALID_CRM_RECEIPT"; EndIf;
            Accepted = Answer.status = "applied";
            WH_Exchange.ConfirmOutgoing(SourceId, Config.Environment, Outgoing.messageId, Accepted);
            If Accepted Then Result.sent = Result.sent + 1; Else Result.rejected = Result.rejected + 1; EndIf;
        EndDo;
        If CurrentDate() < Deadline Then
            Claimed = Request(Config, "/outbox/claim", New Structure("limit,kinds", 20, Incoming), TraceId, Transport);
            If TypeOf(Claimed.items) <> Type("Array") Or Claimed.items.Count() > 20 Then Raise "INVALID_CLAIM_RESPONSE"; EndIf;
            For Each Message In Claimed.items Do
                If CurrentDate() >= Deadline Then Break; EndIf;
                If Message.sourceId <> SourceId Or Incoming.Find(Message.kind) = Undefined Or Not SafeMessageId(Message.id) Then Raise "INVALID_CLAIM_MESSAGE"; EndIf;
                Envelope = New Structure("messageId,kind,payload", Message.messageId, Message.kind, Message.payload);
                // An uncertain native error intentionally leaves the CRM item unacknowledged.
                // A committed native receipt replays without another native document.
                Try
                    If Message.kind = "meter_registrations" Then
                        If Config.Profile = "rentestate30" Then
                            Receipt = JSONDecode(WH_Exchange.RegisterRentalMeter(SourceId, Config.Environment, JSONEncode(Message.payload)));
                        Else
                            Receipt = RegisterBPMeter(Config, Message.payload);
                        EndIf;
                    Else
                        Receipt = JSONDecode(WH_Exchange.ApplyMessage(SourceId, Config.Environment, JSONEncode(Envelope)));
                    EndIf;
                Except
                    Rejection = SemanticCode(ErrorInfo());
                    If Rejection = "" Then Raise; EndIf;
                    Request(Config, "/outbox/" + Message.id + "/ack", New Structure("accepted,error", False, Rejection), TraceId, Transport);
                    Result.rejected = Result.rejected + 1;
                    Continue;
                EndTry;
                If Not Receipt.accepted Then Raise "INVALID_ONE_C_RECEIPT"; EndIf;
                Acknowledgement = New Structure("accepted", True);
                If Config.Profile = "rentestate30" And Message.kind = "readings" Then
                    // ApplyMessage already committed. Read the SAME durable
                    // native document for both first delivery and replay; a
                    // failed proof read leaves the CRM message unacknowledged.
                    NativeResult = JSONDecode(WH_Exchange.GetNativeReading(SourceId, Config.Environment, Message.payload.submissionId));
                    If TypeOf(NativeResult) <> Type("Structure") Then Raise "INVALID_NATIVE_READING_RESULT"; EndIf;
                    If Not NativeResult.posted Or NativeResult.submissionId <> Message.payload.submissionId
                        Or NativeResult.meterId <> Message.payload.meterExternalId Or NativeResult.previous <> Message.payload.previous
                        Or NativeResult.value <> Message.payload.value Then Raise "INVALID_NATIVE_READING_RESULT"; EndIf;
                    Acknowledgement.Insert("result", NativeResult);
                ElsIf Config.Profile = "rentestate30" And Message.kind = "service_acts" Then
                    NativeResult = JSONDecode(WH_Exchange.GetServiceActDocument(SourceId, Config.Environment, Message.payload.actId));
                    If TypeOf(NativeResult) <> Type("Structure") Then Raise "INVALID_NATIVE_SERVICE_ACT_RESULT"; EndIf;
                    If Not NativeResult.posted Or NativeResult.actId <> Message.payload.actId Or NativeResult.total <> Message.payload.total Or NativeResult.date <> Message.payload.date Then Raise "INVALID_NATIVE_SERVICE_ACT_RESULT"; EndIf;
                    Acknowledgement.Insert("result", NativeResult);
                EndIf;
                Request(Config, "/outbox/" + Message.id + "/ack", Acknowledgement, TraceId, Transport);
                Result.received = Result.received + 1;
                If Receipt.duplicate Then Result.duplicates = Result.duplicates + 1; EndIf;
            EndDo;
        EndIf;
        If Result.rejected > 0 Then Status = "failed"; Code = "EXCHANGE_REJECTED"; EndIf;
        If Status = "ok" And DocumentOptions.reconciliation Then
            Try
                SendNativeReconciliation(Config, TraceId, DocumentOptions, Deadline, Transport);
            Except
                Status = "failed"; Code = SafeCode(ErrorInfo()); DocumentOnlyFailure = True;
            EndTry;
        EndIf;
        // A printing/locale failure is visible but must never prevent the next
        // normal catalog/reading pass or delay another configured source.
        If Status = "ok" And DocumentOptions.enabled Then
            Try
                SendNativeDocuments(Config, TraceId, DocumentOptions, Deadline, Result, Transport);
            Except
                Status = "failed"; Code = SafeCode(ErrorInfo()); DocumentOnlyFailure = True;
            EndTry;
        EndIf;
    Except
        Status = "failed";
        Code = SafeCode(ErrorInfo());
    EndTry;
    // Native journal is durable even if the optional CRM run reporter fails.
    Try
        SaveRun(RunId, SourceId, Result, StartedAt, Status, Code, DocumentOnlyFailure);
        // Reporting has its own bounded budget after the business pass. Reuse
        // its connection, never extend the business deadline or repeat a POST.
        ReportTransport = NewTransportContext(Config, TraceId, CurrentDate() + 15);
        ReportTransport.connection = Transport.connection;
        Try Request(Config, "/runs", New Structure("runId,status,error,sent,received,rejected", RunId, Status, ?(Code = "", Undefined, Code), Result.sent, Result.received, Result.rejected), TraceId, ReportTransport); Except EndTry;
    Except
        ReleaseLease(RunId);
        Raise "EXCHANGE_JOURNAL_WRITE_FAILED";
    EndTry;
    ReleaseLease(RunId);
    Result.Insert("status", Status);
    Result.Insert("error", Code);
    Result.Insert("runId", RunId);
    Result.Insert("trace_id", TraceId);
    Return Result;
EndFunction

Function RegisterBPMeter(Config, Payload)
    If TypeOf(Payload) <> Type("Structure") Or Payload.Count() <> 3 Or Not Payload.Property("schemaVersion")
        Or Not Payload.Property("catalog") Or Not Payload.Property("binding") Or Payload.schemaVersion <> 1 Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    If Payload.catalog.externalId <> Payload.binding.externalId
        Or Payload.catalog.initialValue <> Payload.binding.initialValue Or Payload.catalog.active <> Payload.binding.active Then Raise "INVALID_METER_REGISTRATION"; EndIf;
    BeginTransaction();
    Try
        // Existing BP semantics, kept atomic inside the outer transaction.
        // Each core method validates all owned fields and source identity.
        WH_Exchange.PutMeter(Config.SourceId, Config.Environment, JSONEncode(Payload.binding));
        WH_Exchange.PutCatalog(Config.SourceId, Config.Environment, "meters", JSONEncode(Payload.catalog));
        CommitTransaction();
    Except
        RollbackTransaction();
        Raise;
    EndTry;
    Return New Structure("accepted,duplicate", True, False);
EndFunction

Function SemanticCode(Error)
    Codes = "SOURCE_NOT_CONFIGURED,ENVIRONMENT_MISMATCH,UNSUPPORTED_KIND,UNSUPPORTED_SCHEMA,INVALID_OBJECT,INVALID_FIELDS,"
        + "INVALID_TEXT,INVALID_NUMBER,INVALID_DATE,INVALID_DATE_RANGE,MESSAGE_CONFLICT,SUBMISSION_CONFLICT,METER_NOT_FOUND,"
        + "ACCOUNT_NOT_FOUND,METER_ACCOUNT_MISMATCH,ACCOUNT_NOT_ACTIVE,DECREASING_READING,PERIOD_ALREADY_RECEIVED,PREVIOUS_READING_CONFLICT,"
        + "BP_CONTRACT_NOT_FOUND,BP_CONTRACT_DELETED,BP_CONTRACT_CLOSED,INVALID_MONEY,INVALID_VERSION,INVALID_RESULT_VERSION,INVALID_ACT_LINES,"
        + "ACT_TOTAL_MISMATCH,WORK_EVENT_CONFLICT,INVALID_METER_REGISTRATION,NATIVE_REFERENCE_INVALID,NATIVE_REFERENCE_NOT_FOUND,"
        + "NATIVE_REFERENCE_DELETED,NATIVE_REFERENCE_OUTSIDE_SOURCE,NATIVE_COMMON_READING_NOT_CONFIGURED,NATIVE_METER_NOT_IN_CONTRACT,"
        + "NATIVE_READING_INTERVAL_AMBIGUOUS,NATIVE_PERIOD_ALREADY_RECORDED,NATIVE_PREVIOUS_READING_CONFLICT,NATIVE_READING_NOT_POSTED,NATIVE_READING_PRECISION_UNSUPPORTED,"
        + "NATIVE_READING_FILLING_FAILED,METER_IDENTITY_IMMUTABLE,INVALID_ACTIVE_FLAG,STALE_VERSION,VERSION_CONFLICT,"
        + "NATIVE_WORK_FINANCE_NOT_CONFIGURED,NATIVE_WORK_SERVICE_MAPPING_REQUIRED,NATIVE_WORK_MATERIAL_MAPPING_REQUIRED,"
        + "NATIVE_WORK_PRECISION_UNSUPPORTED,NATIVE_WORK_VAT_MISMATCH,NATIVE_WORK_DOCUMENT_REJECTED,NATIVE_ACCEPTED_WORK_REQUIRED,"
        + "NATIVE_WORK_UNIT_MAPPING_REQUIRED,NATIVE_RENT_SERVICE_NOT_FOUND,NATIVE_WORK_TERMS_AMBIGUOUS,"
        + "NATIVE_WORK_TERMS_SCOPE_MISMATCH,NATIVE_WORK_DATE_OUTSIDE_TERMS";
    For Each Code In StrSplit(Codes, ",") Do
        If StrFind(Error.Description, Code) > 0 Then Return Code; EndIf;
    EndDo;
    Return "";
EndFunction

Function SafeMessageId(Value)
    If TypeOf(Value) <> Type("String") Or StrLen(Value) < 1 Or StrLen(Value) > 100 Then Return False; EndIf;
    For Index = 1 To StrLen(Value) Do
        If StrFind("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-", Mid(Value, Index, 1)) = 0 Then Return False; EndIf;
    EndDo;
    Return True;
EndFunction

Procedure RunScheduled() Export
    WH_TransportSecrets.RequireOperator();
    Query = New Query("SELECT SourceId FROM InformationRegister.WH_TransportConnections WHERE Enabled ORDER BY SourceId");
    Rows = Query.Execute().Select();
    While Rows.Next() Do
        // Each source has its own native/CRM identity handshake and token.
        Try
            RunSource(Rows.SourceId);
        Except
            // Configuration/ACL/lease failures in one source cannot terminate
            // the scheduled pass over other explicitly configured sources.
            Code = SafeCode(ErrorInfo());
            Try
                SaveRun(String(New UUID), Rows.SourceId, New Structure("sent,received,rejected,duplicates", 0, 0, 0, 0), CurrentDate(), "failed", Code);
            Except
                WriteLogEvent("Wirehouse.Exchange", EventLogLevel.Error,,, "EXCHANGE_SOURCE_PASS_FAILED");
            EndTry;
        EndTry;
    EndDo;
EndProcedure

Procedure RunManual(SourceId) Export
    RunSource(SourceId, True);
EndProcedure

Procedure PrepareRetry(SourceId, Environment, MessageId) Export
    WH_TransportSecrets.RequireOperator();
    Config = Configuration(SourceId);
    If Config.Environment <> Environment Then Raise "ENVIRONMENT_MISMATCH"; EndIf;
    LeaseId = String(New UUID);
    If Not TakeLease(LeaseId) Then Raise "EXCHANGE_BUSY"; EndIf;
    Try
        WH_Exchange.RetryOutgoing(SourceId, Environment, MessageId);
    Except
        ReleaseLease(LeaseId);
        Raise;
    EndTry;
    ReleaseLease(LeaseId);
EndProcedure
