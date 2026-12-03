// Keep the last enqueued identity and version separately from the native
// projection. Reconciliation may advance the projection before a delta runs.
Function RentalChangedRows(SourceId, Kind, Items, RecordOnly)
    CheckpointKind = "delta_" + Kind;
    Query = New Query("SELECT ExternalId, PayloadHash FROM InformationRegister.WH_Snapshots WHERE SourceId = &SourceId AND Kind = &Kind");
    Query.SetParameter("SourceId", SourceId);
    Query.SetParameter("Kind", CheckpointKind);
    Rows = Query.Execute().Select();
    Known = New Map;
    While Rows.Next() Do Known.Insert(Rows.ExternalId, Rows.PayloadHash); EndDo;
    Changed = New Array;
    For Each Item In Items Do
        Hash = Digest(Item);
        If Known.Get(Item.externalId) = Hash Then Continue; EndIf;
        Row = InformationRegisters.WH_Snapshots.CreateRecordManager();
        Row.SourceId = SourceId; Row.Kind = CheckpointKind; Row.ExternalId = Item.externalId;
        Row.PayloadHash = Hash; Row.Version = Item.version; Row.Write();
        If Not RecordOnly Then Changed.Add(Item); EndIf;
    EndDo;
    Return Changed;
EndFunction

Function RentalRetrySeconds(Attempts)
    Delay = 60;
    For Step = 2 To Attempts Do
        Delay = Min(3600, Delay * 2);
    EndDo;
    Return Delay;
EndFunction

Procedure RentalExpireClaims(SourceId)
    Query = New Query("SELECT TOP 50 MessageId FROM InformationRegister.WH_Outbox WHERE SourceId = &SourceId AND Status = ""pending"" AND Attempts >= 8 AND NextAttemptAt <= &Now ORDER BY NextAttemptAt, MessageId");
    Query.SetParameter("SourceId", SourceId); Query.SetParameter("Now", CurrentDate());
    Rows = Query.Execute().Select();
    While Rows.Next() Do
        Row = Record("WH_Outbox", SourceId, "MessageId", Rows.MessageId);
        Row.Status = "failed"; Row.LastError = "ACCOUNTING_ACK_TIMEOUT";
        Row.UpdatedAt = CurrentDate(); Row.Write();
    EndDo;
EndProcedure
