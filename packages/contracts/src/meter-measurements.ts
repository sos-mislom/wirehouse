import { z } from "zod";

/** A physical unit supplied by the measured native service, never a room ID. */
export const meterMeasurementUnitInput = z.strictObject({
  externalId: z.string().trim().min(1).max(100),
  code: z.string().trim().max(32),
  name: z.string().trim().max(300),
});
export type MeterMeasurementUnit = z.infer<typeof meterMeasurementUnitInput>;
export type MeterMeasurement = {
  measurementUnit: MeterMeasurementUnit | null;
  measurementUnitStatus: "verified" | "unknown" | "legacy";
};

// Codes already used by the rental native integration. No name matching or
// conversion: another code is an unverified source fact, not an inferred unit.
const knownUnits: Readonly<Record<string, { resource: string; label: string }>> = Object.freeze({
  "113": { resource: "water", label: "м³" },
  "245": { resource: "electricity", label: "кВт·ч" },
  "233": { resource: "heating", label: "Гкал" },
});
export function meterMeasurementMismatch(resource: string, unit: MeterMeasurementUnit | null | undefined) {
  const expected = unit && Object.hasOwn(knownUnits, unit.code) ? knownUnits[unit.code].resource : undefined;
  return expected !== undefined && expected !== resource;
}
export function meterMeasurementLabel(unit: MeterMeasurementUnit | null | undefined) {
  return unit?.name || (unit && Object.hasOwn(knownUnits, unit.code) ? knownUnits[unit.code].label : "Не указана в 1С");
}
