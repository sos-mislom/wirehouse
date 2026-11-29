import {businessError} from "./accounting.js";
export function meterSpecification(meter) {
 return {coefficient:meter.coefficient??1,digits:meter.digits??12,decimalPlaces:meter.decimalPlaces??10,commissionedOn:meter.commissionedOn??null,maxConsumption:meter.maxConsumption??null};
}
export function validateMeterValue(meter,value) {
 const spec=meterSpecification(meter);
 if(!Number.isFinite(value)||value<0||value>=10**spec.digits)throw businessError(`Показание должно содержать не более ${spec.digits} цифр до запятой`,400,"METER_DIGITS_EXCEEDED");
 if(Number(value.toFixed(spec.decimalPlaces))!==value)throw businessError(`Допустимо знаков после запятой: ${spec.decimalPlaces}`,400,"METER_PRECISION_EXCEEDED");
 return spec;
}
export function meterConsumption(meter,value,previous) {
 return Math.round((value-previous)*(meter.coefficient??1)*1e10)/1e10;
}
