// Retirement releases only future authority. All declarations, receipts,
// native links, catalog snapshots and historical documents remain intact.
Function RentalSourceIsRetired(SourceId)
    Event = Record("WH_WorkEvents", SourceId, "EventKey", "source-retirement");
    If Not Event.Selected() Then Return False; EndIf;
    If Event.Kind <> "source_retirement" Then Raise "SOURCE_RETIREMENT_RECORD_CONFLICT"; EndIf;
    Return True;
EndFunction

Procedure RentalLifecycleRequireOperator(Administrator = False)
    If Administrator Then
        If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_ADMIN_REQUIRED"; EndIf;
    ElsIf Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("WH_ExchangeOperator") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_OPERATOR_REQUIRED";
    EndIf;
EndProcedure

Function GetRentalSourceRetirement(SourceId, Environment) Export
    RentalLifecycleRequireOperator(); SourceRecord(SourceId, Environment);
    If Not RentalSourceIsRetired(SourceId) Then Return "null"; EndIf;
    Event = Record("WH_WorkEvents", SourceId, "EventKey", "source-retirement");
    If Event.Environment <> Environment Then Raise "ENVIRONMENT_MISMATCH"; EndIf;
    Return Event.Payload;
EndFunction

Function RentalSourceState(SourceId, Environment)
    SourceRecord(SourceId, Environment);
    Profile = Record("WH_RentalProfiles", SourceId);
    If Not Profile.Selected() Then Raise "RENTAL_PROFILE_NOT_CONFIGURED"; EndIf;
    State = New Structure("sourceId,environment,configuration,profileHash,registers,pendingOutgoing,pendingNativeDocuments", SourceId, Environment, Metadata.Version, Digest(Decode(Profile.Payload)), New Array, 0, 0);
    Names = "WH_Sources,WH_RentalProfiles,WH_NativeReadings,WH_Catalog,WH_Snapshots,WH_Streams,WH_Finance,WH_ActDocuments,WH_Demos,WH_MeterBindings,WH_Accounts,WH_Meters,WH_Readings,WH_Inbox,WH_Outbox,WH_WorkEvents,WH_TransportConnections,WH_TransportJournal";
    For Each RegisterName In StrSplit(Names, ",") Do
        Definition = Metadata.InformationRegisters.Find(RegisterName);
        If Definition = Undefined Then Continue; EndIf;
        OrderFields = "";
        For Each Dimension In Definition.Dimensions Do
            OrderFields = OrderFields + ?(OrderFields = "", "", ", ") + Dimension.Name;
        EndDo;
        Query = New Query("SELECT TOP 10001 * FROM InformationRegister." + RegisterName + " WHERE SourceId = &SourceId ORDER BY " + OrderFields);
        Query.SetParameter("SourceId", SourceId); Table = Query.Execute().Unload();
        If Table.Count() > 10000 Then Raise "SOURCE_RETIREMENT_SCOPE_LIMIT"; EndIf;
        Records = New Array;
        For Each TableRow In Table Do
            If RegisterName = "WH_Outbox" Then
                If TableRow.Status <> "applied" Then State.pendingOutgoing = State.pendingOutgoing + 1; EndIf;
            ElsIf RegisterName = "WH_Snapshots" Then
                If TableRow.Kind = "native_pdf" Then
                    If Not Decode(TableRow.Payload).acknowledged Then State.pendingNativeDocuments = State.pendingNativeDocuments + 1; EndIf;
                EndIf;
            EndIf;
            Fields = New Structure;
            // Preserve exact native types and dates without depending on the
            // JSON writer's optional date serialization mode or session locale.
            For Each Column In Table.Columns Do Fields.Insert(Column.Name, ValueToStringInternal(TableRow[Column.Name])); EndDo;
            Records.Add(Fields);
        EndDo;
        State.registers.Add(New Structure("name,count,hash", RegisterName, Table.Count(), Digest(Records)));
    EndDo;
    Return State;
EndFunction

Function GetRentalSourceRetirementState(SourceId, Environment) Export
    RentalLifecycleRequireOperator(True);
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    State = RentalSourceState(SourceId, Environment);
    Return Encode(New Structure("retired,stateHash,state", RentalSourceIsRetired(SourceId), Digest(State), State));
EndFunction

Function RetireRentalSource(SourceId, Environment, JSON) Export
    RentalLifecycleRequireOperator(True);
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    Request = Decode(JSON); CheckKeys(Request, "expectedStateHash,reason,successorSourceId");
    CheckText(Request.expectedStateHash); CheckText(Request.reason, 500);
    If Request.successorSourceId <> Undefined Then
        CheckText(Request.successorSourceId);
        If String(New UUID(Request.successorSourceId)) <> Request.successorSourceId Or Request.successorSourceId = SourceId Then Raise "INVALID_SUCCESSOR_SOURCE"; EndIf;
    EndIf;
    RequestHash = Digest(Request);
    BeginTransaction();
    Try
        ScopeLock = New DataLock;
        ScopeLock.Add("InformationRegister.WH_RentalProfiles").Mode = DataLockMode.Exclusive;
        If Metadata.InformationRegisters.Find("WH_TransportLease") <> Undefined Then
            LeaseLock = ScopeLock.Add("InformationRegister.WH_TransportLease");
            LeaseLock.SetValue("RunnerKey", "exchange"); LeaseLock.Mode = DataLockMode.Exclusive;
        EndIf;
        ScopeLock.Lock();
        Existing = Record("WH_WorkEvents", SourceId, "EventKey", "source-retirement");
        If Existing.Selected() Then
            If Existing.Environment <> Environment Or Existing.Kind <> "source_retirement" Or Existing.PayloadHash <> RequestHash Then Raise "SOURCE_RETIREMENT_CONFLICT"; EndIf;
            CommitTransaction(); Return Existing.Payload;
        EndIf;
        SourceRecord(SourceId, Environment, True);
        If Metadata.InformationRegisters.Find("WH_TransportLease") <> Undefined Then
            Lease = InformationRegisters["WH_TransportLease"].CreateRecordManager(); Lease.RunnerKey = "exchange"; Lease.Read();
            If Lease.Selected() And Lease.ExpiresAt > CurrentDate() Then Raise "EXCHANGE_BUSY"; EndIf;
        EndIf;
        Before = RentalSourceState(SourceId, Environment);
        If Digest(Before) <> Request.expectedStateHash Then Raise "SOURCE_RETIREMENT_STATE_CHANGED"; EndIf;
        If Metadata.InformationRegisters.Find("WH_TransportConnections") <> Undefined Then
            Connection = Record("WH_TransportConnections", SourceId);
            If Connection.Selected() Then Connection.Enabled = False; Connection.Write(); EndIf;
        EndIf;
        Receipt = New Structure("sourceId,environment,retired,reason,successorSourceId,retiredAt,actor,beforeStateHash,beforeState", SourceId, Environment, True, Request.reason, Request.successorSourceId, Format(CurrentDate(), "DF=yyyy-MM-dd'T'HH:mm:ss"), UserName(), Digest(Before), Before);
        Existing.Environment = Environment; Existing.Kind = "source_retirement";
        Existing.AccountExternalId = ""; Existing.PayloadHash = RequestHash;
        Existing.Payload = Encode(Receipt); Existing.ReceivedAt = CurrentDate(); Existing.Write();
        CommitTransaction(); Return Encode(Receipt);
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndFunction
