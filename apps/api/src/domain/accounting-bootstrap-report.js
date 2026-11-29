import { parseDto } from "../http/body.js";
import { bootstrapReportInput } from "../../../../packages/contracts/src/integration-operations.ts";
import { normalizePhoneKey, activeLeaseStages } from "../database/constants.js";
import { integrationSource, saveIntegrationReport } from "./integration-shared.js";

const maskedPhone = value => value.length > 4 ? value.slice(0, 2) + '•••' + value.slice(-4) : '•••';
export function inspectAccountingBootstrap(db, sourceId, { at = new Date().toISOString() } = {}) {
  integrationSource(db, sourceId);
  const today = at.slice(0, 10), links = db.data.external_links.filter(row => row.sourceId === sourceId && row.entityType === 'tenants');
  const tenantIds = new Set(links.map(row => row.localId));
  const activeLeases = db.data.leases.filter(lease => activeLeaseStages.has(lease.stage) && lease.start_date <= today && lease.end_date >= today);
  const issues = [], byPhone = new Map();
  for (const link of links) {
    const tenant = db.data.tenants.find(row => row.id === link.localId);
    if (!tenant) { issues.push({ reason: 'canonical_tenant_missing', tenantId: link.localId, externalId: link.externalId }); continue; }
    const phone = normalizePhoneKey(link.sourceSnapshot?.phone || tenant.phone);
    if (!phone) { issues.push({ reason: 'contact_phone_missing', tenantId: tenant.id, externalId: link.externalId }); continue; }
    const entries = byPhone.get(phone) ?? []; entries.push({ tenantId: tenant.id, externalId: link.externalId }); byPhone.set(phone, entries);
  }
  for (const [phone, rows] of byPhone) {
    const distinct = [...new Set(rows.map(row => row.tenantId))];
    if (distinct.length > 1) issues.push({ reason: 'duplicate_tenant_phone', phone: maskedPhone(phone), tenantIds: distinct, externalIds: rows.map(row => row.externalId) });
    const users = db.data.users.filter(user => user.is_active && normalizePhoneKey(user.phone) === phone);
    if (users.length > 1) issues.push({ reason: 'duplicate_user_phone', phone: maskedPhone(phone), userIds: users.map(user => user.id), tenantIds: distinct });
    for (const user of users) {
      if (!user.tenant_id || !distinct.includes(user.tenant_id)) issues.push({ reason: 'phone_user_owner_mismatch', phone: maskedPhone(phone), userId: user.id, userTenantId: user.tenant_id ?? null, tenantIds: distinct });
    }
  }
  const sourceUsers = db.data.users.filter(user => user.is_active && tenantIds.has(user.tenant_id));
  for (const user of sourceUsers) {
    const assignments = db.data.user_assignments.filter(row => row.userId === user.id && row.businessRole === 'tenant' && !row.revokedAt && (!row.validFrom || row.validFrom <= today) && (!row.validTo || row.validTo >= today));
    for (const assignment of assignments) {
      let unitIds = [];
      if (assignment.scopeType === 'unit') unitIds = [assignment.scopeId];
      else if (assignment.scopeType === 'lease') unitIds = db.data.leases.filter(row => row.id === assignment.scopeId).map(row => row.unit_id);
      else if (assignment.scopeType === 'account') {
        const account = db.data.personal_accounts.find(row => row.id === assignment.scopeId);
        unitIds = account ? db.data.leases.filter(row => row.id === account.leaseId).map(row => row.unit_id) : [];
      } else if (assignment.scopeType === 'property') unitIds = db.data.units.filter(row => row.property_id === assignment.scopeId).map(row => row.id);
      for (const unitId of unitIds) {
        const holders = activeLeases.filter(lease => lease.unit_id === unitId), parties = [...new Set(holders.map(lease => lease.tenant_id))];
        if (parties.length > 1) issues.push({ reason: 'unit_multiple_active_tenants', userId: user.id, unitId, tenantIds: parties, leaseIds: holders.map(lease => lease.id), assignmentId: assignment.id });
        else if (parties.length && !parties.includes(user.tenant_id)) issues.push({ reason: 'user_unit_owner_mismatch', userId: user.id, userTenantId: user.tenant_id, unitId, tenantIds: parties, assignmentId: assignment.id, assignmentOrigin: assignment.origin });
      }
    }
  }
  // A report is advisory. Explicit manual representation can be legitimate;
  // only an administrator decides, and no user/access/phone is merged here.
  return { schemaVersion: 1, inspectedAt: at, tenantCount: links.length, userCount: sourceUsers.length, issues, automaticMerges: 0, accessChanges: 0 };
}
export function createAccountingBootstrapReport(db, sourceId, input, { actorId, at = new Date().toISOString() } = {}) {
  const body = parseDto(bootstrapReportInput, input);
  return db.transaction(() => saveIntegrationReport(db, sourceId, 'bootstrap', body.runId, body, inspectAccountingBootstrap(db, sourceId, { at }), actorId ?? null, at));
}
