import { businessError } from "./accounting.js";

export function nativeConfirmedReading(db, meterId) {
  const link = db.data.external_links.find(item => item.entityType === "meters" && item.localId === meterId && (item.syncMode ?? "master") === "master");
  return link?.sourceSnapshot?.confirmedReading ?? null;
}

/** A cumulative value is one physical fact; an older website row cannot reset it. */
export function meterReadingBaseline(db, meter) {
  const site = db.data.resource_readings.filter(item => item.meterId === meter.id).sort((a, b) => b.period.localeCompare(a.period))[0];
  const native = nativeConfirmedReading(db, meter.id);
  if (native && site && native.period === site.period && native.value !== site.value)
    throw businessError("Последнее показание сайта отличается от 1С. Требуется сверка прибора", 409, "READING_SOURCE_CONFLICT");
  if (native && (!site || native.period > site.period))
    return { period: native.period, value: native.value, native: true, documentId: native.documentId };
  return site ?? { period: null, value: meter.initialValue };
}
