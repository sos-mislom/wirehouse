// Included in WH_Exchange only with the native transport feature.
// These are one-time administrator installers, never a runtime connection loop.
Procedure ConfigureNativeTransport(SourceId, Environment, Host, Port, Secure, Token, Enabled, DisplayName = "") Export
    If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_ADMIN_REQUIRED"; EndIf;
    SourceAdapterInfo(SourceId, Environment);
    WH_TransportSetup.Configure(SourceId, Environment, Host, Port, Secure, Token, Enabled, DisplayName);
EndProcedure

Procedure EnableNativeSchedule(Enabled, IntervalSeconds = 60) Export
    If Not IsInRole("WH_ExchangeAdmin") And Not IsInRole("ПолныеПрава") Then Raise "EXCHANGE_ADMIN_REQUIRED"; EndIf;
    WH_TransportSetup.EnableSchedule(Enabled, IntervalSeconds);
EndProcedure
