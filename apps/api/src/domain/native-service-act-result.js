import { parseDto } from "../http/body.js";
import { nativeServiceActResult } from "../../../../packages/contracts/src/accounting.ts";
import { businessError, requiredRecord, stableJson } from "./accounting.js";

// This is a posting receipt, never a command to fabricate a CRM payment or
// ledger line. The next normal source statement imports the native balance.
export function applyNativeServiceActResult(db, message, input) {
  const proof = parseDto(nativeServiceActResult, input), payload = message.payload;
  const mismatch = () => { throw businessError("Подтверждение 1С не соответствует переданному акту", 409, "NATIVE_ACT_PROOF_MISMATCH"); };
  const cents = value => Math.round(value * 100);
  if (message.kind !== "service_acts" || proof.actId !== payload.actId || proof.date !== payload.date || cents(proof.total) !== cents(payload.total) || proof.total > 0 && (!proof.registerRows || !proof.accountingRows)) mismatch();
  if (message.result && stableJson(message.result) !== stableJson(proof)) throw businessError("Подтверждение акта уже сохранено с другим содержимым", 409, "NATIVE_ACT_PROOF_CONFLICT");
  const act = requiredRecord(db, "service_acts", proof.actId), ticket = requiredRecord(db, "tickets", act.ticketId);
  const account = db.data.personal_accounts.find(row => row.sourceId === message.sourceId && row.externalId === payload.accountExternalId);
  const resolve = (kind, externalId) => {
    const link = db.data.external_links.find(row => row.sourceId === message.sourceId && row.entityType === kind && row.externalId === externalId);
    if (!link) mismatch();
    return requiredRecord(db, kind, link.localId);
  };
  const lease = resolve("leases", proof.contractId), unit = resolve("units", proof.unitId);
  if (!account || account.leaseId !== lease.id || lease.unit_id !== unit.id || ticket.unit_id !== unit.id || ticket.lease_id && ticket.lease_id !== lease.id || act.propertyId !== unit.property_id || ticket.property_id !== unit.property_id || payload.ticketId !== ticket.id || payload.number !== act.number || act.date !== proof.date || cents(act.total) !== cents(proof.total) || stableJson(act.snapshot.lines) !== stableJson(payload.lines)) mismatch();
  message.result = structuredClone(proof);
  return proof;
}
