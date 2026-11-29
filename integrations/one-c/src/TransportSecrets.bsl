// Separate server-only module. Never generated as ServerCall/ExternalConnection.
// The supplier BSP requires a narrow privileged scope around its safe store.
// Fixed owner/key: this module cannot read another subsystem's credentials.
Procedure RequireAdministrator() Export
    If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then
        Raise "EXCHANGE_ADMIN_REQUIRED";
    EndIf;
EndProcedure

Procedure RequireOperator() Export
    If Not IsInRole("WH_ExchangeOperator") And Not IsInRole("WH_ExchangeAdmin")
        And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_OPERATOR_REQUIRED"; EndIf;
EndProcedure

Function Owner(SourceId)
    If TypeOf(SourceId) <> Type("String") Or StrLen(SourceId) <> 36 Then Raise "INVALID_SOURCE_ID"; EndIf;
    If String(New UUID(SourceId)) <> SourceId Then Raise "INVALID_SOURCE_ID"; EndIf;
    Return "Wirehouse.Exchange." + SourceId;
EndFunction

Function LoadToken(SourceId) Export
    RequireOperator();
    StorageOwner = Owner(SourceId);
    WasPrivileged = PrivilegedMode();
    Try
        SetPrivilegedMode(True);
        Result = ОбщегоНазначения.ПрочитатьДанныеИзБезопасногоХранилища(StorageOwner, "SourceToken");
        SetPrivilegedMode(WasPrivileged);
    Except
        SetPrivilegedMode(WasPrivileged);
        Raise "EXCHANGE_SECRET_STORAGE_FAILED";
    EndTry;
    If TypeOf(Result) <> Type("String") Or StrLen(Result) < 32 Then Raise "EXCHANGE_TOKEN_NOT_CONFIGURED"; EndIf;
    Return Result;
EndFunction
