import { parseDto } from "../http/body.js";
import { nativeReadingResult } from "../../../../packages/contracts/src/accounting.ts";
import { businessError, requiredRecord, stableJson } from "./accounting.js";

/** The authenticated accounting source supplies posting facts after native COMMIT. */
export function applyNativeReadingResult(db, message, input) {
  const proof = parseDto(nativeReadingResult, input);
  const mismatch = () => { throw businessError("Подтверждение 1С не соответствует переданному показанию", 409, "NATIVE_READING_PROOF_MISMATCH"); };
  const payload = message.payload;
  if (message.kind !== "readings" || proof.submissionId !== payload.submissionId ||
      proof.meterId !== payload.meterExternalId || proof.previous !== payload.previous ||
      proof.value !== payload.value || proof.date.slice(0, 7) !== payload.period) mismatch();
  if (message.result && stableJson(message.result) !== stableJson(proof))
    throw businessError("Подтверждение проводки уже сохранено с другим содержимым", 409, "NATIVE_READING_PROOF_CONFLICT");
  const submission = requiredRecord(db, "reading_submissions", proof.submissionId);
  const meter = requiredRecord(db, "meters", submission.meterId);
  if (submission.sourceId !== message.sourceId || submission.outboxId !== message.id || submission.status !== "accepted") mismatch();
  const resolve = (kind, externalId) => {
    const link = db.data.external_links.find(item => item.sourceId === message.sourceId && item.entityType === kind && item.externalId === externalId);
    if (!link) mismatch();
    return requiredRecord(db, kind, link.localId);
  };
  if (resolve("meters", proof.meterId).id !== meter.id) mismatch();
  const common = "allocations" in proof;
  if (common !== (meter.scope === "common") || common && (meter.unitId !== null || submission.accountId !== null || payload.accountExternalId !== null)) mismatch();
  const allocations = common ? proof.allocations : [proof];
  const seen = new Set();
  const delta = proof.value - proof.previous;
  const quantityTolerance = proof.quantityDecimalPlaces === undefined ? 0.000001 : 0.5 * 10 ** -proof.quantityDecimalPlaces + 1e-10;
  const periodEnd = new Date(Date.UTC(Number(payload.period.slice(0, 4)), Number(payload.period.slice(5)), 0)).toISOString().slice(0, 10);
  const projected = allocations.map(item => {
    const lease = resolve("leases", item.contractId), unit = resolve("units", item.unitId);
    const key = lease.id + ":" + unit.id;
    if (seen.has(key) || lease.unit_id !== unit.id || unit.property_id !== meter.propertyId ||
        lease.start_date > periodEnd || lease.end_date < payload.period + "-01" ||
        Math.abs(delta * item.coefficient - item.consumption) > quantityTolerance) mismatch();
    seen.add(key);
    if (!common) {
      const account = requiredRecord(db, "personal_accounts", submission.accountId);
      if (unit.id !== meter.unitId || account.sourceId !== message.sourceId || account.leaseId !== lease.id || account.externalId !== payload.accountExternalId) mismatch();
    }
    return { leaseId: lease.id, unitId: unit.id, tenantId: lease.tenant_id, coefficient: item.coefficient, consumption: item.consumption, amount: item.amount };
  });
  const reading = db.data.resource_readings.find(item => item.meterId === meter.id && item.period === payload.period);
  if (!reading || reading.value !== proof.value || reading.previous !== proof.previous) mismatch();
  const nativeConsumption = projected.reduce((sum, item) => sum + item.consumption, 0);
  reading.allocations = projected.map(item => ({ ...item, share: nativeConsumption ? item.consumption / nativeConsumption : 0 }));
  reading.amount = Math.round(projected.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  reading.unallocated = 0;
  if (!common) {
    reading.coefficient = proof.coefficient;
    reading.consumption = proof.consumption;
  }
  message.result = structuredClone(proof);
  return proof;
}
