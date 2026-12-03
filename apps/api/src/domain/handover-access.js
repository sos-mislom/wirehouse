import { contextCan } from "./context-access.js";

export function canReadHandover(db, actor, row) {
  return Boolean(row && contextCan(db, actor, "workspace.read", "units", row.unitId) &&
    contextCan(db, actor, "workspace.read", "leases", row.leaseId) &&
    (["admin", "manager"].includes(actor.role) || row.participantIds.includes(actor.id)));
}
