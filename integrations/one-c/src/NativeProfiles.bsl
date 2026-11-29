// Configuration-specific native boundaries. No privileged execution or vendor
// object adoption; BP and rental profiles share the existing transport receipts.
Procedure RequireNativeMetadata(Collection, Name, AttributeNames = "")
    Item = Collection.Find(Name);
    If Item = Undefined Then Raise "ADAPTER_REQUIRED_OBJECT_MISSING"; EndIf;
    For Each AttributeName In StrSplit(AttributeNames, ",", False) Do
        If Item.Attributes.Find(AttributeName) = Undefined Then Raise "ADAPTER_REQUIRED_FIELD_MISSING"; EndIf;
    EndDo;
EndProcedure

Function NativeProfileKey()
    If Metadata.Name = "БухгалтерияПредприятия" And Metadata.Vendor = "Фирма ""1С""" Then
        If Left(Metadata.Version, 4) <> "3.0." Then Raise "ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED"; EndIf;
        Return "bp30";
    ElsIf Metadata.Name = "АрендаИУправлениеНедвижимостью" And Metadata.Vendor = "Фирма ""ЭЛИАС""" Then
        // This exact vendor release is the inspected and natively tested target.
        // A new release requires structural inspection, not a guessed fallback.
        If Metadata.Version <> "3.0.211.21/3.3.3.354" Then Raise "ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED"; EndIf;
        Return "rentestate30";
    EndIf;
    Raise "ADAPTER_CONFIGURATION_MISMATCH";
EndFunction

Procedure ValidateNativeProfile()
    Profile = NativeProfileKey();
    RequireNativeMetadata(Metadata.Catalogs, "ДоговорыКонтрагентов", "Организация,Номер,Дата,ДоговорЗакрыт,ВалютаВзаиморасчетов");
    RequireNativeMetadata(Metadata.Catalogs, "Контрагенты", "ИНН");
    RequireNativeMetadata(Metadata.Catalogs, "Организации");
    RequireNativeMetadata(Metadata.Catalogs, "Номенклатура");
    RequireNativeMetadata(Metadata.AccountingRegisters, "Хозрасчетный");
    RequireNativeMetadata(Metadata.Documents, "РеализацияТоваровУслуг");
    If Profile = "rentestate30" Then
        RequireNativeMetadata(Metadata.Catalogs, "АР_ОбъектыАренды", "НомерОбъекта,ЗначениеХарактеристики,Этаж,ЗданиеИЭтаж,ТипОбъекта");
        RequireNativeMetadata(Metadata.Catalogs, "АР_ЗданияИЭтажи", "ОбщаяПлощадь,ПолезнаяПлощадь");
        RequireNativeMetadata(Metadata.Catalogs, "АР_Счетчики", "НомерСчетчика,МаркаСчетчика");
        RequireNativeMetadata(Metadata.Catalogs, "АР_СпискиСчетчиков", "Документ");
        RequireNativeMetadata(Metadata.Catalogs, "АР_СпособыНачисленияАренднойПлаты", "Валюта,ПериодНачисления,ВариантРасчета,Формула");
        RequireNativeMetadata(Metadata.Catalogs, "АР_ГрафикиИзмененияСтавокНаУслуги");
        RequireNativeMetadata(Metadata.Documents, "АР_ЗаключениеДоговораАренды", "ДоговорКонтрагента,Организация,Контрагент,ДатаЗаключенияДоговора,ДатаОкончанияДоговора,СуммаЗалога");
        RequireNativeMetadata(Metadata.Documents, "АР_АктСнятияПоказанийСчетчика", "ДоговорКонтрагента,Организация,Контрагент,НачалоПериода,ОкончаниеПериода,СпособЗаполнения");
        RequireNativeMetadata(Metadata.Documents, "АР_ДополнительноеСоглашение", "ДокументОснование,ДоговорКонтрагента,Организация,Контрагент");
        RequireNativeMetadata(Metadata.AccumulationRegisters, "АР_ВзаиморасчетыПоАренде");
        RequireNativeMetadata(Metadata.AccumulationRegisters, "АР_НачисленияПоТарифицируемымУслугам");
        If Metadata.Documents["АР_АктСнятияПоказанийСчетчика"].TabularSections.Find("Показания") = Undefined Then Raise "ADAPTER_REQUIRED_FIELD_MISSING"; EndIf;
        For Each FieldName In StrSplit("Счетчик,ОбъектАренды,Услуга,ПоказаниеНаНачалоПериода,ПоказаниеНаКонецПериода,Цена,Сумма", ",") Do
            If Metadata.Documents["АР_АктСнятияПоказанийСчетчика"].TabularSections["Показания"].Attributes.Find(FieldName) = Undefined Then Raise "ADAPTER_REQUIRED_FIELD_MISSING"; EndIf;
        EndDo;
    EndIf;
EndProcedure

Function NativeAdapterInfo()
    ValidateNativeProfile();
    Profile = NativeProfileKey();
    Result = New Structure("adapterVersion,schemaVersion,autoExport", "0.4.0", 1, True);
    Result.Insert("outgoingKinds", StrSplit("properties,units,tenants,leases,meters,accounts,statements", ","));
    Result.Insert("incomingKinds", StrSplit("readings,work_results,work_reopened,service_acts", ","));
    Result.Insert("supportsSourceProfiles", True);
    Result.Insert("nativeProfile", Profile);
    Result.Insert("nativeProfileReady", True);
    Result.Insert("meterRegistrations", Profile = "bp30" Or Profile = "rentestate30");
    // Native catalog/addendum/list/first-reading and replay/history acceptance
    // passed on the inspected copied rental release before enabling this ABI.
    Result.Insert("nativeMeterRegistrations", Profile = "rentestate30");
    Result.Insert("nativeCommonMeterReadings", Profile = "rentestate30");
    Result.Insert("nativeCommonPropertyScope", Profile = "rentestate30");
    If Profile = "rentestate30" Then
        Result.Insert("supportedCurrencies", StrSplit("RUB", ","));
        Result.Insert("baseRentPeriod", "month");
        Result.Insert("leaseUnitScope", "single_unit");
        Result.Insert("nativeReadingCalculation", "vendor_formula");
    EndIf;
    Result.Insert("configuration", New Structure("name,vendor,version", Metadata.Name, Metadata.Vendor, Metadata.Version));
    Return Result;
EndFunction

Function SourceAdapterInfo(SourceId, Environment) Export
    SourceRecord(SourceId, Environment);
    If RentalSourceIsRetired(SourceId) Then Raise "SOURCE_RETIRED"; EndIf;
    Result = NativeAdapterInfo();
    If Result.nativeProfile = "rentestate30" Then RequireRentalContractAnalytics(); RentalSettings(SourceId, Environment); EndIf;
    Return Encode(Result);
EndFunction

Procedure RequireRentalContractAnalytics()
    If Not GetFunctionalOption("ВестиУчетПоДоговорам") Then Raise "NATIVE_CONTRACT_ANALYTICS_REQUIRED"; EndIf;
EndProcedure

Function NativeReference(CatalogName, ExternalId, AllowDeleted = False)
    CheckText(ExternalId);
    Try
        Reference = Catalogs[CatalogName].GetRef(New UUID(ExternalId));
    Except
        Raise "NATIVE_REFERENCE_INVALID";
    EndTry;
    Item = Reference.GetObject();
    If Item = Undefined Then Raise "NATIVE_REFERENCE_NOT_FOUND"; EndIf;
    If Not AllowDeleted And Item.DeletionMark Then Raise "NATIVE_REFERENCE_DELETED"; EndIf;
    Return Item;
EndFunction

Function NativeDocument(DocumentName, ExternalId)
    CheckText(ExternalId);
    Try
        Document = Documents[DocumentName].GetRef(New UUID(ExternalId)).GetObject();
    Except
        Raise "NATIVE_REFERENCE_INVALID";
    EndTry;
    If Document = Undefined Or Document.DeletionMark Then Raise "NATIVE_DOCUMENT_NOT_FOUND"; EndIf;
    Return Document;
EndFunction

Function RentalSettings(SourceId, Environment)
    SourceRecord(SourceId, Environment);
    If NativeProfileKey() <> "rentestate30" Then Raise "ADAPTER_CONFIGURATION_MISMATCH"; EndIf;
    Row = Record("WH_RentalProfiles", SourceId);
    If Not Row.Selected() Then Raise "ADAPTER_SOURCE_NOT_CONFIGURED"; EndIf;
    If Row.Environment <> Environment Then Raise "ENVIRONMENT_MISMATCH"; EndIf;
    If Row.ConfigurationName <> Metadata.Name Or Row.ConfigurationVersion <> Metadata.Version Then Raise "ADAPTER_CONFIGURATION_VERSION_UNSUPPORTED"; EndIf;
    Return Decode(Row.Payload);
EndFunction

Function RentalSetting(Items, ExternalId)
    For Each Item In Items Do
        If Item.externalId = ExternalId Then Return Item; EndIf;
    EndDo;
    Raise "NATIVE_REFERENCE_OUTSIDE_SOURCE";
EndFunction

Procedure NativePositiveArea(Value)
    CheckNumber(Value);
    If Value = 0 Then Raise "NATIVE_AREA_REQUIRED"; EndIf;
EndProcedure

Function NativeId(Reference)
    Return String(Reference.UUID());
EndFunction
