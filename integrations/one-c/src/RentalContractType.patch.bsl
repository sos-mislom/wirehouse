// Exact native enum metadata and presentation; no lease-name classification.
Function RentalContractType(Contract)
    Value = Contract["ВидДоговора"];
    If Not ValueIsFilled(Value) Then Return Undefined; EndIf;
    If TypeOf(Value) <> Type("EnumRef.ВидыДоговоровКонтрагентов") Then Raise "NATIVE_CONTRACT_TYPE_UNSUPPORTED"; EndIf;
    EnumMetadata = Metadata.Enums["ВидыДоговоровКонтрагентов"];
    Index = Enums["ВидыДоговоровКонтрагентов"].IndexOf(Value);
    If Index < 0 Then Raise "NATIVE_CONTRACT_TYPE_UNSUPPORTED"; EndIf;
    ValueMetadata = EnumMetadata.EnumValues.Get(Index);
    Return New Structure("code,name,refType", ValueMetadata.Name, TrimAll(String(Value)), "EnumRef." + EnumMetadata.Name);
EndFunction
