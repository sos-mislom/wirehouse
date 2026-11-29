import { integrationError } from "./integration-shared.js";

export function sourceEntityDeactivated(db, entityType, id) {
  return (db.data.external_links ?? []).some(link => link.entityType === entityType && link.localId === id && (link.syncMode ?? 'master') === 'master' && link.sourceDeleted === true);
}
export function sourceContextDeactivated(db, { propertyId = null, unitId = null, tenantId = null, leaseId = null, meterId = null } = {}) {
  const lease = leaseId ? db.data.leases.find(row => row.id === leaseId) : null;
  const meter = meterId ? db.data.meters.find(row => row.id === meterId) : null;
  const actualUnitId = unitId ?? lease?.unit_id ?? meter?.unitId;
  const unit = actualUnitId ? db.data.units.find(row => row.id === actualUnitId) : null;
  const context = [['properties', propertyId], ['properties', unit?.property_id], ['properties', meter?.propertyId], ['units', actualUnitId], ['tenants', tenantId], ['tenants', lease?.tenant_id], ['leases', leaseId], ['meters', meterId]];
  return context.some(([kind, id]) => id && sourceEntityDeactivated(db, kind, id));
}
export function assertSourceContextActive(db, context = {}) {
  if (sourceContextDeactivated(db, context)) throw integrationError('SOURCE_ENTITY_DEACTIVATED', 'Запись деактивирована в 1С. История сохранена');
}
export function applySourceLifecycle(link, payload, at = new Date().toISOString()) {
  const deleted = payload.deleted === true;
  if (deleted !== Boolean(link.sourceDeleted)) link.sourceDeletedAt = deleted ? at : null;
  link.sourceDeleted = deleted;
  return link;
}
