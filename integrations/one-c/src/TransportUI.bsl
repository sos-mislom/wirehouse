// Only this role-gated facade is callable by a managed form. No token getter.
Function Sources() Export
    WH_TransportSecrets.RequireOperator();
    // Operational choices are configured connections, not every historical
    // WH_Sources receipt owner. An archived/unconfigured proof source must not
    // become the default and prevent the live console from opening.
    Query = New Query("SELECT Sources.SourceId AS SourceId, Sources.Environment AS Environment, Connections.DisplayName AS DisplayName, Connections.Enabled AS Enabled FROM InformationRegister.WH_Sources AS Sources INNER JOIN InformationRegister.WH_TransportConnections AS Connections ON Sources.SourceId = Connections.SourceId AND Sources.Environment = Connections.Environment ORDER BY Enabled DESC, SourceId");
    Return Query.Execute().Unload();
EndFunction

Function Journal(SourceId) Export
    WH_TransportSecrets.RequireOperator();
    // Native identity/profile handshake also validates the source selection.
    Rows = Sources();
    Found = Rows.Find(SourceId, "SourceId");
    If Found = Undefined Then Raise "SOURCE_NOT_CONFIGURED"; EndIf;
    If WH_Exchange.GetRentalSourceRetirement(SourceId, Found.Environment) = "null" Then WH_Exchange.SourceAdapterInfo(SourceId, Found.Environment); EndIf;
    Query = New Query("SELECT TOP 100 StartedAt, FinishedAt, Status, Sent, Received, Rejected, Duplicates, ErrorCode, RetryAt FROM InformationRegister.WH_TransportJournal WHERE SourceId = &SourceId ORDER BY StartedAt DESC, RunId DESC");
    Query.SetParameter("SourceId", SourceId);
    Return Query.Execute().Unload();
EndFunction

Function Settings(SourceId) Export
    WH_TransportSecrets.RequireAdministrator();
    Row = InformationRegisters.WH_TransportConnections.CreateRecordManager();
    Row.SourceId = SourceId;
    Row.Read();
    If Not Row.Selected() Then Return Undefined; EndIf;
    // No token or safe-storage value is ever returned to client code.
    Return New Structure("environment,host,port,secure,enabled,profile,displayName", Row.Environment, Row.Host, Row.Port, Row.Secure, Row.Enabled, Row.Profile, Row.DisplayName);
EndFunction

Function MessageJournal(SourceId) Export
    WH_TransportSecrets.RequireOperator();
    Rows = Sources();
    Found = Rows.Find(SourceId, "SourceId");
    If Found = Undefined Then Raise "SOURCE_NOT_CONFIGURED"; EndIf;
    If WH_Exchange.GetRentalSourceRetirement(SourceId, Found.Environment) = "null" Then WH_Exchange.SourceAdapterInfo(SourceId, Found.Environment); EndIf;
    Query = New Query("SELECT TOP 100 Messages.UpdatedAt AS UpdatedAt, Messages.Kind AS Kind, Messages.Status AS Status, Messages.MessageId AS MessageId, Messages.ToSite AS ToSite, Messages.Attempts AS Attempts FROM (SELECT UpdatedAt AS UpdatedAt, Kind AS Kind, Status AS Status, MessageId AS MessageId, TRUE AS ToSite, Attempts AS Attempts FROM InformationRegister.WH_Outbox WHERE SourceId = &SourceId UNION ALL SELECT ReceivedAt, Kind, ""applied"", MessageId, FALSE, 0 FROM InformationRegister.WH_Inbox WHERE SourceId = &SourceId) AS Messages ORDER BY UpdatedAt DESC, MessageId");
    Query.SetParameter("SourceId", SourceId);
    Return Query.Execute().Unload();
EndFunction

Function ScheduleSettings() Export
    WH_TransportSecrets.RequireAdministrator();
    Jobs = ScheduledJobs.GetScheduledJobs(New Structure("Metadata", Metadata.ScheduledJobs.WH_AccountingExchange));
    If Jobs.Count() <> 1 Then Raise "EXCHANGE_SCHEDULE_INSTANCE_REQUIRED"; EndIf;
    Return New Structure("enabled,interval", Jobs[0].Use, Jobs[0].Schedule.RepeatPeriodInDay);
EndFunction

Procedure Configure(SourceId, Environment, Host, Port, Secure, Token, Enabled, DisplayName = "") Export
    WH_TransportSecrets.RequireAdministrator();
    WH_TransportSetup.Configure(SourceId, Environment, Host, Port, Secure, Token, Enabled, DisplayName);
EndProcedure

Function ParseJSON(Text)
    Reader = New JSONReader;
    Reader.SetString(Text);
    Result = ReadJSON(Reader);
    Reader.Close();
    Return Result;
EndFunction

Function RequestRun(SourceId) Export
    WH_TransportSecrets.RequireOperator();
    Rows = Sources();
    Row = Rows.Find(SourceId, "SourceId");
    If Row = Undefined Or Not Row.Enabled Then Raise "EXCHANGE_DISABLED"; EndIf;
    WH_Exchange.SourceAdapterInfo(SourceId, Row.Environment);
    Parameters = New Array;
    Parameters.Add(SourceId);
    // Native background execution is hosted by the existing platform client/
    // cluster; it never creates a second COM client or launches an OS process.
    Job = BackgroundJobs.Execute("WH_Transport.RunManual", Parameters, "Wirehouse.Exchange", "Обмен с сайтом");
    Return String(Job.UUID);
EndFunction

Function ManualIsActive(JobId) Export
    WH_TransportSecrets.RequireOperator();
    Job = BackgroundJobs.FindByUUID(New UUID(JobId));
    If Job = Undefined Then Return False; EndIf;
    If Job.Key <> "Wirehouse.Exchange" Then Raise "EXCHANGE_JOB_OUTSIDE_SCOPE"; EndIf;
    // State is the actual 8.3.27 property, re-read through FindByUUID above.
    Return Job.State = BackgroundJobState.Active;
EndFunction

Function IsRunning() Export
    WH_TransportSecrets.RequireOperator();
    Lease = InformationRegisters.WH_TransportLease.CreateRecordManager();
    Lease.RunnerKey = "exchange";
    Lease.Read();
    Return Lease.Selected() And Lease.ExpiresAt > CurrentDate();
EndFunction

Function RetryMessage(SourceId, MessageId) Export
    WH_TransportSecrets.RequireOperator();
    Rows = Sources();
    Connection = Rows.Find(SourceId, "SourceId");
    If Connection = Undefined Or Not Connection.Enabled Then Raise "EXCHANGE_DISABLED"; EndIf;
    WH_Exchange.SourceAdapterInfo(SourceId, Connection.Environment);
    // The core rechecks source ownership/non-applied status under its source
    // lock while the same global lease excludes an active delivery pass.
    // No incoming receipt or old history is removed by a retry.
    WH_Transport.PrepareRetry(SourceId, Connection.Environment, MessageId);
    Return RequestRun(SourceId);
EndFunction

Procedure EnableSchedule(Enabled, IntervalSeconds = 60) Export
    WH_TransportSecrets.RequireAdministrator();
    WH_TransportSetup.EnableSchedule(Enabled, IntervalSeconds);
EndProcedure
