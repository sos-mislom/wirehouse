// Deletion is an explicit source fact. Preserve the last typed identity and
// relationships; a missing unexported reference is never invented as an object.
Function RentalCatalogName(Kind)
    If Kind = "properties" Or Kind = "units" Then Return "АР_ОбъектыАренды";
    ElsIf Kind = "tenants" Then Return "Контрагенты";
    ElsIf Kind = "leases" Then Return "ДоговорыКонтрагентов";
    ElsIf Kind = "meters" Then Return "АР_Счетчики";
    Else Raise "UNSUPPORTED_KIND"; EndIf;
EndFunction

Function RentalLastCatalogSnapshot(SourceId, Kind, ExternalId)
    Row = InformationRegisters.WH_Snapshots.CreateRecordManager();
    Row.SourceId = SourceId; Row.Kind = Kind; Row.ExternalId = ExternalId; Row.Read();
    If Not Row.Selected() Then Raise "NATIVE_TOMBSTONE_SNAPSHOT_REQUIRED"; EndIf;
    Data = Decode(Row.Payload);
    If Data.externalId <> ExternalId Then Raise "NATIVE_TOMBSTONE_SNAPSHOT_MISMATCH"; EndIf;
    Return Data;
EndFunction

Function RentalCatalogTombstone(SourceId, Kind, ExternalId)
    CheckText(ExternalId);
    Reference = Catalogs[RentalCatalogName(Kind)].GetRef(New UUID(ExternalId));
    Object = Reference.GetObject();
    If Object <> Undefined Then
        If Not Object.DeletionMark Then Return Undefined; EndIf;
    EndIf;
    Data = RentalLastCatalogSnapshot(SourceId, Kind, ExternalId);
    Data.Insert("deleted", True);
    If Kind = "meters" Then Data.active = False; EndIf;
    Return Data;
EndFunction

Function RentalHistoricalLeaseDocument(Lease, Settings)
    // A historical register/PDF read is not permission to submit new work.
    // Deletion/unposting cannot change the bound org/owner/unit authority.
    Return RentalLeaseDocument(Lease, Settings, True);
EndFunction

Function RentalHistoricalUnitArea(SourceId, ExternalId)
    Native = Catalogs["АР_ОбъектыАренды"].GetRef(New UUID(ExternalId)).GetObject();
    If Native = Undefined Then Area = RentalLastCatalogSnapshot(SourceId, "units", ExternalId).area;
    Else Area = Native["ЗначениеХарактеристики"]; EndIf;
    NativePositiveArea(Area); Return Area;
EndFunction
