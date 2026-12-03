import { hasPermission } from "../../../../packages/contracts/src/permissions.ts";
import { assignmentAllows, contextCan } from "./context-access.js";

export function canImport(db, actor) {
  if (!actor || actor.is_active === 0 || !hasPermission(actor, "imports.write")) return false;
  if (actor.role === "admin") return true;
  const today = new Date().toISOString().slice(0, 10);
  return actor.role === "manager" && db.data.user_assignments.some(a =>
    a.userId === actor.id && assignmentAllows(db, a, "imports.write", today));
}

export function importTargetAllowed(db, actor, type, id) {
  if (actor.role === "admin") return true;
  if (!id) return false;
  if (type === "tenants") {
    const leases = db.data.leases.filter(lease => lease.tenant_id === id);
    // Tenant contacts are shared across leases; editing updates the same record everywhere.
    return leases.length > 0 && leases.every(lease => contextCan(db, actor, "imports.write", "leases", lease.id));
  }
  if (type === "billing_payments") {
    const invoice = db.getById("billing_payments", id)?.invoice_id;
    return importTargetAllowed(db, actor, "billing_invoices", invoice);
  }
  if (type === "billing_invoices") {
    const lease = db.getById("billing_invoices", id)?.lease_id;
    return Boolean(lease && contextCan(db, actor, "imports.write", "leases", lease));
  }
  return contextCan(db, actor, "imports.write", type, id);
}

export function importHistoryScope(db, actor) {
  const enabled = canImport(db, actor);
  const admin = enabled && actor.role === "admin";
  const ownsApproval = record => admin || (enabled && record.requested_by === actor.id);
  const approvedBatchIds = new Set(db.data.import_approvals
    .filter(record => ownsApproval(record) && record.status === "approved" && record.batch_id)
    .map(record => record.batch_id));
  const ownsBatch = record => Boolean(record && (admin ||
    (enabled && (record.created_by === actor.id || approvedBatchIds.has(record.id)))));
  return { ownsApproval, ownsBatch };
}

export function canLinkImportedTenant(db, actor, tenantId) {
  if (actor.role === "admin") return true;
  const leases = db.data.leases.filter(lease => lease.tenant_id === tenantId);
  if (leases.length) return leases.some(lease => importTargetAllowed(db, actor, "leases", lease.id));
  return db.data.import_batches.some(batch => batch.created_by === actor.id &&
    batch.operations?.some(op => op.entity_type === "tenant" && op.action === "create" &&
      op.entity_id === tenantId && importTargetAllowed(db, actor, "properties", op.propertyId)));
}

const operationTables = { tenant: "tenants", unit: "units", lease: "leases", payment: "billing_payments" };
export function canAccessImportOperations(db, actor, batch) {
  if (!canImport(db, actor)) return false;
  if (actor.role === "admin") return true;
  return batch.operations?.length > 0 && batch.operations.every(operation => {
    const table = operationTables[operation.entity_type];
    if (!table || !operation.entity_id) return false;
    if (batch.status === "rolled_back" && operation.action === "create" && !db.getById(table, operation.entity_id)) {
      return importTargetAllowed(db, actor, "properties", operation.propertyId);
    }
    if (importTargetAllowed(db, actor, table, operation.entity_id)) {
      // Restoring a previous relationship must stay within the current grant too.
      if (operation.before?.unitId && !importTargetAllowed(db, actor, "units", operation.before.unitId)) return false;
      if (operation.before?.propertyId && !importTargetAllowed(db, actor, "properties", operation.before.propertyId)) return false;
      if (operation.before?.tenantId && table === "leases" && !canLinkImportedTenant(db, actor, operation.before.tenantId)) return false;
      if (operation.before?.invoiceId && !importTargetAllowed(db, actor, "billing_invoices", operation.before.invoiceId)) return false;
      return true;
    }
    // A tenant imported on its own has no lease yet. Only the original stamped
    // property can authorize rolling it back while it is still unattached.
    return table === "tenants" && operation.action === "create" && db.getById(table, operation.entity_id) &&
      !db.data.leases.some(lease => lease.tenant_id === operation.entity_id) &&
      importTargetAllowed(db, actor, "properties", operation.propertyId);
  });
}
