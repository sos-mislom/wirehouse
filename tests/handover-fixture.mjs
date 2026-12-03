import crypto from 'node:crypto';
import { fixture } from './fixtures.mjs';
import { saveSource, saveExternalLink } from '../apps/api/src/domain/accounting.js';
import { registerDocument, registerSourceDocument } from '../apps/api/src/domain/documents.js';
import { createHandover, transitionHandover } from '../apps/api/src/domain/handover.js';

export const handoverTime = () => new Date(Date.now() + 1000).toISOString();
export function handoverFixture(t) {
  const f = fixture(); t.after(f.cleanup);
  const tenantUser = f.db.getTenantPortalUser(f.tenant.id);
  const source = saveSource(f.db, f.admin, null, { name: 'Учёт аренды', environment: 'test', active: true });
  const plan = (extra = {}) => {
    const body = { requestId: crypto.randomUUID(), unitId: f.unit.id, leaseId: f.lease.id, title: 'Передача помещения 101', plannedAt: new Date(Date.now() + 3600000).toISOString(), participantIds: [f.manager.id, tenantUser.id, f.worker.id], checklist: [{ label: 'Осмотреть отделку', required: true }], ...extra };
    return { body, item: createHandover(f.db, f.manager, body) };
  };
  const act = (lease = f.lease, version = 1) => {
    const externalId = 'lease-' + lease.id;
    if (!f.db.data.external_links.some(link => link.sourceId === source.id && link.entityType === 'leases' && link.externalId === externalId))
      saveExternalLink(f.db, { sourceId: source.id, entityType: 'leases', externalId, localId: lease.id, version: 1 });
    return registerSourceDocument(f.db, source, { externalId: 'handover-act-' + lease.id, version, issuedOn: new Date().toISOString().slice(0, 10), name: `Акт передачи ${lease.contract_number} v${version}.pdf`, category: 'act', mimeType: 'application/pdf', accessLevel: 'context', links: [{ entityType: 'leases', externalId }] }, `act-${lease.id}-${version}.pdf`, 20, String(version).repeat(64)).item;
  };
  const photo = (unit = f.unit) => registerDocument(f.db, f.admin, { name: 'Отделка помещения.jpg', category: 'photo', mimeType: 'image/jpeg', accessLevel: 'context', links: [{ entityType: 'units', entityId: unit.id, phase: 'general' }] }, crypto.randomUUID() + '.jpg', 50, { sha256: 'a'.repeat(64) });
  const transition = (item, action, extra = {}) => transitionHandover(f.db, f.manager, item.id, { revision: item.revision, reason: 'Факт проверен управляющим', occurredAt: handoverTime(), action, ...extra });
  return { ...f, tenantUser, source, plan, act, photo, transition };
}
