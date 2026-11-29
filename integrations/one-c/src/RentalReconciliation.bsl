// A complete immutable source manifest detects changes missed by delta delivery.
// It reports discrepancies; it never edits CRM authority or infers deletion.
Function ClaimNativeReconciliation(SourceId, Environment, Due) Export
    If TypeOf(Due) <> Type("Boolean") Then Raise "INVALID_RECONCILIATION_REQUEST"; EndIf;
    BeginTransaction();
    Try
        SourceRecord(SourceId, Environment, True);
        Query = New Query("SELECT EventKey, Payload, PayloadHash FROM InformationRegister.WH_WorkEvents WHERE SourceId = &SourceId AND Kind = &Kind ORDER BY ReceivedAt, EventKey");
        Query.SetParameter("SourceId", SourceId); Query.SetParameter("Kind", "reconciliation");
        Rows = Query.Execute().Select(); Count = 0;
        While Rows.Next() Do
            Count = Count + 1; If Count > 10000 Then Raise "NATIVE_RECONCILIATION_HISTORY_LIMIT"; EndIf;
            Saved = Decode(Rows.Payload);
            If Digest(Saved.body) <> Rows.PayloadHash Then Raise "NATIVE_RECONCILIATION_CACHE_MISMATCH"; EndIf;
            If Not Saved.acknowledged Then CommitTransaction(); Return Encode(Saved.body); EndIf;
        EndDo;
        If Not Due Then CommitTransaction(); Return "null"; EndIf;
        CompleteKinds = StrSplit("properties,units,tenants,leases,meters,accounts,statements", ","); Items = New Array;
        For Each Kind In CompleteKinds Do
            For Each Item In BuildItems(SourceId, Kind) Do
                Items.Add(New Structure("kind,payload", Kind, Item));
                If Items.Count() > 5000 Then Raise "NATIVE_RECONCILIATION_SCOPE_LIMIT"; EndIf;
            EndDo;
        EndDo;
        Body = New Structure("schemaVersion,runId,capturedAt,completeKinds,items", 1, String(New UUID), Format(CurrentUniversalDate(), "DF=yyyy-MM-dd'T'HH:mm:ss'Z'"), CompleteKinds, Items);
        // Conservative UTF-16 bound remains below the API's 8 MB UTF-8 limit.
        If StrLen(Encode(Body)) > 2000000 Then Raise "NATIVE_RECONCILIATION_SCOPE_LIMIT"; EndIf;
        Saved = New Structure("body,acknowledged", Body, False);
        Row = Record("WH_WorkEvents", SourceId, "EventKey", "reconciliation:" + Body.runId);
        Row.Environment = Environment; Row.Kind = "reconciliation"; Row.AccountExternalId = "";
        Row.Payload = Encode(Saved); Row.PayloadHash = Digest(Body); Row.ReceivedAt = CurrentDate(); Row.Write();
        CommitTransaction(); Return Encode(Body);
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndFunction

Procedure ConfirmNativeReconciliation(SourceId, Environment, RunId, ReportId) Export
    CheckText(RunId); CheckText(ReportId);
    If String(New UUID(RunId)) <> RunId Or String(New UUID(ReportId)) <> ReportId Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
    BeginTransaction();
    Try
        SourceRecord(SourceId, Environment, True);
        Row = Record("WH_WorkEvents", SourceId, "EventKey", "reconciliation:" + RunId);
        If Not Row.Selected() Or Row.Kind <> "reconciliation" Or Row.Environment <> Environment Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
        Saved = Decode(Row.Payload);
        If Digest(Saved.body) <> Row.PayloadHash Or Saved.body.runId <> RunId Then Raise "NATIVE_RECONCILIATION_CACHE_MISMATCH"; EndIf;
        If Saved.acknowledged Then
            If Saved.reportId <> ReportId Then Raise "INVALID_RECONCILIATION_RECEIPT"; EndIf;
            CommitTransaction(); Return;
        EndIf;
        Saved.acknowledged = True; Saved.Insert("reportId", ReportId);
        Row.Payload = Encode(Saved); Row.Write(); CommitTransaction();
    Except
        RollbackTransaction(); Raise;
    EndTry;
EndProcedure
