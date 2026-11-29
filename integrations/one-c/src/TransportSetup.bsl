// Server + ExternalConnection; no ServerCall and no privileged-module flag.
// ONLY administrator write/setup methods are exported. There is no token getter.
Procedure RequireAdministrator()
    If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_ADMIN_REQUIRED"; EndIf;
EndProcedure

Function Owner(SourceId)
    If TypeOf(SourceId) <> Type("String") Or StrLen(SourceId) <> 36 Then Raise "INVALID_SOURCE_ID"; EndIf;
    If String(New UUID(SourceId)) <> SourceId Then Raise "INVALID_SOURCE_ID"; EndIf;
    Return "Wirehouse.Exchange." + SourceId;
EndFunction

Procedure CheckEndpoint(Host, Port, Secure, Environment)
    If TypeOf(Port) <> Type("Number") Or Int(Port) <> Port Or TypeOf(Secure) <> Type("Boolean") Then Raise "INVALID_EXCHANGE_ORIGIN"; EndIf;
    If Environment = "test" Then
        If Host <> "127.0.0.1" Or Port <> 5499 Or Secure Then Raise "EXCHANGE_TEST_LOOPBACK_REQUIRED"; EndIf;
    ElsIf Environment = "production" Then
        If Host <> "sklad-kontur.92.118.115.96.nip.io" Or Port <> 443 Or Not Secure Then Raise "EXCHANGE_PRODUCTION_ORIGIN_REQUIRED"; EndIf;
    Else
        Raise "INVALID_ENVIRONMENT";
    EndIf;
EndProcedure

Procedure StoreAndCheckToken(SourceId, Token, Enabled, FailureCode)
    // This private routine is unreachable as an external/client method.
    FailureCode = "EXCHANGE_SECRET_INPUT";
    StorageOwner = Owner(SourceId);
    If TypeOf(Token) <> Type("String") Then Raise "INVALID_SOURCE_TOKEN"; EndIf;
    If Token <> "" And (StrLen(Token) < 32 Or StrLen(Token) > 1000
        Or StrFind(Token, " ") > 0 Or StrFind(Token, Chars.Tab) > 0
        Or StrFind(Token, Chars.LF) > 0 Or StrFind(Token, Chars.CR) > 0) Then Raise "INVALID_SOURCE_TOKEN"; EndIf;
    WasPrivileged = PrivilegedMode();
    Try
        FailureCode = "EXCHANGE_SECRET_PRIVILEGE";
        SetPrivilegedMode(True);
        If Not PrivilegedMode() Then
            FailureCode = "EXCHANGE_SECRET_PRIVILEGE_UNAVAILABLE";
            Raise FailureCode;
        EndIf;
        If Token <> "" Then
            FailureCode = "EXCHANGE_SECRET_WRITE";
            ОбщегоНазначения.ЗаписатьДанныеВБезопасноеХранилище(StorageOwner, Token, "SourceToken");
        EndIf;
        If Enabled Then
            FailureCode = "EXCHANGE_SECRET_READ";
            Stored = ОбщегоНазначения.ПрочитатьДанныеИзБезопасногоХранилища(StorageOwner, "SourceToken");
            TokenPresent = TypeOf(Stored) = Type("String") And StrLen(Stored) >= 32;
            Stored = Undefined;
        Else
            TokenPresent = True;
        EndIf;
        FailureCode = "EXCHANGE_SECRET_RESTORE";
        SetPrivilegedMode(WasPrivileged);
    Except
        Try
            SetPrivilegedMode(WasPrivileged);
        Except
            FailureCode = "EXCHANGE_SECRET_RESTORE";
        EndTry;
        Raise FailureCode;
    EndTry;
    If Not TokenPresent Then
        FailureCode = "EXCHANGE_TOKEN_NOT_CONFIGURED";
        Raise FailureCode;
    EndIf;
EndProcedure

Procedure Configure(SourceId, Environment, Host, Port, Secure, Token, Enabled, DisplayName = "") Export
    RequireAdministrator();
    StorageOwner = Owner(SourceId);
    CheckEndpoint(Host, Port, Secure, Environment);
    If TypeOf(Enabled) <> Type("Boolean") Then Raise "INVALID_EXCHANGE_ENABLED"; EndIf;
    If TypeOf(DisplayName) <> Type("String") Or StrLen(DisplayName) > 100 Or TrimAll(DisplayName) <> DisplayName Then Raise "INVALID_EXCHANGE_NAME"; EndIf;
    Reader = New JSONReader;
    Reader.SetString(WH_Exchange.SourceAdapterInfo(SourceId, Environment));
    Info = ReadJSON(Reader);
    Reader.Close();
    Phase = "EXCHANGE_CONFIG_BEGIN";
    Try
        BeginTransaction();
        Phase = "EXCHANGE_CONFIG_LOCK";
        Lock = New DataLock;
        Lock.Add("InformationRegister.WH_TransportConnections").SetValue("SourceId", SourceId);
        Lock.Lock();
        Phase = "EXCHANGE_CONFIG_READ";
        Row = InformationRegisters.WH_TransportConnections.CreateRecordManager();
        Row.SourceId = SourceId;
        Row.Read();
        If Row.Selected() And (Row.Environment <> Environment Or Row.Profile <> Info.nativeProfile) Then Raise "EXCHANGE_CONNECTION_IDENTITY_IMMUTABLE"; EndIf;
        Phase = "EXCHANGE_CONFIG_IDENTITY";
        StoreAndCheckToken(SourceId, Token, Enabled, Phase);
        Phase = "EXCHANGE_CONFIG_FIELDS";
        Row.SourceId = SourceId;
        Row.Environment = Environment;
        Row.Profile = Info.nativeProfile;
        Row.Host = Host;
        Row.Port = Port;
        Row.Secure = Secure;
        Row.Enabled = Enabled;
        Row.DisplayName = DisplayName;
        Phase = "EXCHANGE_CONFIG_WRITE";
        Row.Write();
        Phase = "EXCHANGE_CONFIG_COMMIT";
        CommitTransaction();
    Except
        Try RollbackTransaction(); Except EndTry;
        // Phase is one of our fixed constants; never an exception description,
        // input value, URL, response body, authorization header or token.
        Try WriteLogEvent("Wirehouse.Exchange.Setup", EventLogLevel.Error,,, Phase); Except EndTry;
        Raise Phase;
    EndTry;
EndProcedure

Procedure EnableSchedule(Enabled, IntervalSeconds = 60) Export
    RequireAdministrator();
    If TypeOf(Enabled) <> Type("Boolean") Or TypeOf(IntervalSeconds) <> Type("Number")
        Or Int(IntervalSeconds) <> IntervalSeconds Or IntervalSeconds < 60 Or IntervalSeconds > 3600 Then Raise "INVALID_EXCHANGE_SCHEDULE"; EndIf;
    Filter = New Structure("Metadata", Metadata.ScheduledJobs.WH_AccountingExchange);
    Jobs = ScheduledJobs.GetScheduledJobs(Filter);
    If Jobs.Count() <> 1 Then Raise "EXCHANGE_SCHEDULE_INSTANCE_REQUIRED"; EndIf;
    Job = Jobs[0];
    Schedule = New JobSchedule;
    Schedule.RepeatPeriodInDay = IntervalSeconds;
    Schedule.DaysRepeatPeriod = 1;
    Job.Schedule = Schedule;
    Job.UserName = UserName();
    Job.Use = Enabled;
    Job.Write();
EndProcedure
