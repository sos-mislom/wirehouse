// The physical unit is an independent native service fact. Room/unit IDs,
// resource names and tariffs never stand in for its classifier reference.
Function RentalMeterMeasurementUnit(Service)
    MeasurementUnit = Service["ЕдиницаИзмерения"];
    If Not ValueIsFilled(MeasurementUnit) Then Return Undefined; EndIf;
    Return New Structure("externalId,code,name", NativeId(MeasurementUnit), TrimAll(String(MeasurementUnit.Code)), TrimAll(String(MeasurementUnit.Description)));
EndFunction
