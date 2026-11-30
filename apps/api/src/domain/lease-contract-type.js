import crypto from "node:crypto";
import { leaseExchangeInput } from "../../../../packages/contracts/src/accounting.ts";
import { stableJson } from "./accounting.js";

/** Read from the accepted current master packet, not a writable lease field. */
export function leaseContractType(db, lease) {
  if (!db) return null;
  const links = db.data.external_links.filter(link => link.entityType === "leases" &&
    link.localId === lease.id && (link.syncMode ?? "master") === "master");
  if (links.length !== 1) return null;
  const link = links[0], snapshot = link.sourceSnapshot;
  const source = db.data.accounting_sources.find(row => row.id === link.sourceId);
  if (!source?.active || link.sourceDeleted || !snapshot || snapshot.deleted ||
      link.version < 1 || snapshot.version !== link.version || snapshot.externalId !== link.externalId ||
      crypto.createHash("sha256").update(stableJson(snapshot)).digest("hex") !== link.payloadHash)
    return null;
  const parsed = leaseExchangeInput.safeParse(snapshot);
  if (!parsed.success || !linked("tenants", parsed.data.tenantExternalId, lease.tenant_id) ||
      !linked("units", parsed.data.unitExternalId, lease.unit_id)) return null;
  return parsed.data.contractType ?? null;

  function linked(kind, externalId, localId) {
    return db.data.external_links.some(row => row.sourceId === link.sourceId && row.entityType === kind &&
      row.externalId === externalId && row.localId === localId && !row.sourceDeleted);
  }
}
