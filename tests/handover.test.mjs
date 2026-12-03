import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { handoverFixture, handoverTime } from './handover-fixture.mjs';
import { createHandover, handoverDetails, handoversWorkspace, updateHandover, answerHandoverChecklist, createHandoverDefect, updateHandoverDefect, transitionHandoverDefect, notifyHandover } from '../apps/api/src/domain/handover.js';
import { canReadNotification } from '../apps/api/src/domain/notification-access.js';
import { canReadDocument, removeExistingDocument } from '../apps/api/src/domain/documents.js';
import { contextCan, saveAssignment } from '../apps/api/src/domain/context-access.js';
import { createLeasesRoutes } from '../apps/api/src/routes/leases.js';
import { readCollectionsFor } from '../apps/api/src/persistence/read-profiles.js';
import { routePermission } from '../apps/api/src/services/permissions.js';
import { hasPermission } from '../packages/contracts/src/permissions.ts';

test('HTTP handover mutations use the existing portfolio permission with the manager role ceiling', t => {
  const f = handoverFixture(t);
  for (const [method,path] of [['POST','/api/handovers'],['PUT','/api/handovers/id'],['PUT','/api/handovers/id/checklist'],['POST','/api/handovers/id/transitions'],['POST','/api/handovers/id/defects'],['PUT','/api/handovers/id/defects/id'],['POST','/api/handovers/id/defects/id/transitions']]) {
    const permission = routePermission(method,path);
    assert.equal(permission,'portfolio.write');
    assert.equal(hasPermission(f.manager,permission),true);
    assert.equal(hasPermission(f.worker,permission),false);
    assert.equal(hasPermission(f.tenantUser,permission),false);
  }
  assert.equal(routePermission('GET','/api/handovers'),'workspace.read');
  assert.equal(routePermission('POST','/api/handovers-other'),'permissions.manage');
});

test('Changing the checklist after readiness requires correction again before signing', t => {
  const f = handoverFixture(t); let item = f.plan().item;
  const answer = result => { item = answerHandoverChecklist(f.db, f.manager, item.id, {revision:item.revision, reason:'Inspection findings changed', answers:[{id:item.checklist[0].id,result}]}); };
  answer('ok'); item = f.transition(item, 'inspect'); item = f.transition(item, 'correct');
  assert.equal(item.status, 'corrected');
  answer('defect'); assert.equal(item.status, 'inspected'); assert.equal(item.correctedAt, null);
  const act = f.act(), snapshot = structuredClone(f.db.data);
  assert.throws(() => f.transition(item,'sign_act',{document:{documentId:act.id,version:1}}), error => error.code === 'HANDOVER_STATE');
  assert.throws(() => f.transition(item,'correct'), error => error.code === 'HANDOVER_DEFECT_REQUIRED');
  assert.deepEqual(f.db.data, snapshot);
  answer('ok'); item = f.transition(item,'correct');
  item = f.transition(item,'sign_act',{document:{documentId:act.id,version:1}});
  assert.equal(item.status,'act_signed');
});

test('Handover records inspection, immutable defects and reinspection, pins the native act version and records manager signing/key facts', t => {
  const f = handoverFixture(t), planned = f.plan(); let item = planned.item;
  assert.equal(createHandover(f.db, f.manager, planned.body).id, item.id);
  assert.equal(f.db.data.handover_inspections.length, 1);
  assert.throws(() => createHandover(f.db, f.manager, { ...planned.body, title: 'Другое содержимое' }), error => error.code === 'HANDOVER_REPLAY_CONFLICT');
  const photo = f.photo();
  const defectBody = { revision: item.revision, requestId: crypto.randomUUID(), title: 'Повреждение отделки', description: 'На стене царапина', checklistItemId: item.checklist[0].id, responsibleId: f.worker.id, dueAt: new Date(Date.now() + 86400000).toISOString(), documents: [{ documentId: photo.id, version: 1 }] };
  item = createHandoverDefect(f.db, f.manager, item.id, defectBody);
  const defect = item.defects[0];
  assert.equal(createHandoverDefect(f.db, f.manager, item.id, defectBody).defects.length, 1);
  item = answerHandoverChecklist(f.db, f.manager, item.id, { revision: item.revision, reason: 'Осмотрено', answers: [{ id: item.checklist[0].id, result: 'defect', comment: 'Зафиксировано замечание' }] });
  item = f.transition(item, 'inspect'); assert.equal(item.status, 'defects');
  const before = structuredClone(f.db.data);
  assert.throws(() => f.transition(item, 'correct'), error => error.code === 'HANDOVER_DEFECTS_OPEN');
  assert.deepEqual(f.db.data, before);
  const ticket = f.db.createTicket({ unitId: f.unit.id, leaseId: f.lease.id, tenantId: f.tenant.id, createdBy: f.manager.id, assignedTo: f.worker.id, category: 'damage', priority: 'medium', title: 'Восстановить отделку', description: 'Заявка создана штатным механизмом' });
  item = updateHandoverDefect(f.db, f.manager, item.id, defect.id, { revision: item.revision, reason: 'Назначено устранение', title: defect.title, description: defect.description, responsibleId: f.worker.id, dueAt: defect.dueAt, ticketId: ticket.id, documents: [] });
  assert.equal(item.defects[0].ticketId, ticket.id);
  const change = action => { item = transitionHandoverDefect(f.db, f.manager, item.id, defect.id, { revision: item.revision, reason: 'Результат проверен на месте', occurredAt: handoverTime(), action }); };
  change('resolve'); change('verify'); change('reopen');
  assert.equal(item.defects[0].createdBy, f.manager.id);
  assert.equal(item.defects[0].status, 'open');
  change('resolve'); change('verify'); item = f.transition(item, 'correct');
  const act = f.act();
  assert.throws(() => f.transition(item, 'sign_act', { document: { documentId: act.id, version: 2 } }), error => error.code === 'HANDOVER_DOCUMENT_VERSION');
  item = f.transition(item, 'sign_act', { document: { documentId: act.id, version: 1 } });
  assert.equal(item.actSnapshot.source, 'one_c'); assert.equal(item.actSnapshot.sourceVersion, 1);
  f.act(f.lease, 2);
  assert.equal(handoverDetails(f.db, f.manager, item.id).actSnapshot.documentId, act.id);
  assert.equal(handoverDetails(f.db, f.manager, item.id).actSnapshot.sourceVersion, 1);
  item = f.transition(item, 'transfer_keys', { comment: 'Передан комплект ключей по описи' });
  assert.equal(item.status, 'keys_transferred'); assert.equal(item.signedBy, f.manager.id); assert.equal(item.keysTransferredBy, f.manager.id);
  assert.equal(item.defects.length, 1); assert.equal(item.defects[0].documents.length, 1);
  assert.ok(item.history.some(event => event.type === 'handover_defect_reopen'));
  assert.ok(item.history.some(event => event.changes.toStatus === 'inspected'));
  assert.equal(new Set(item.history.map(event => event.revision)).size, item.history.length);
  assert.throws(() => removeExistingDocument(f.db, act.id), error => error.code === 'HANDOVER_DOCUMENT_PINNED');
  assert.throws(() => removeExistingDocument(f.db, photo.id), error => error.code === 'HANDOVER_DOCUMENT_PINNED');
  assert.throws(() => updateHandover(f.db, f.manager, item.id, { revision: item.revision, title: item.title, plannedAt: item.plannedAt, participantIds: item.participantIds, reason: 'Правка после передачи' }), error => error.code === 'HANDOVER_LOCKED');
});

test('Unit visibility never grants another lease handover or financial act; tenants/workers cannot mutate and all edits use current CAS', t => {
  const f = handoverFixture(t), first = f.plan().item;
  const party = f.db.createTenant({ name: 'Другой арендатор', inn: '9876543210', contactName: 'Анна', phone: '+79990000999', email: 'handover-other@test.invalid', riskLevel: 'low' });
  const otherLease = f.db.createLease({ tenantId: party.id, unitId: f.unit.id, contractNumber: 'OLD-101', stage: 'terminated', startDate: f.lease.start_date, endDate: f.lease.end_date, ratePerSqm: 1, deposit: 0, indexationPct: 0 });
  const otherTenant = f.db.getTenantPortalUser(party.id);
  if (!contextCan(f.db, otherTenant, 'workspace.read', 'leases', otherLease.id)) saveAssignment(f.db, f.admin, null, { userId: otherTenant.id, businessRole: 'tenant', scopeType: 'lease', scopeId: otherLease.id, validFrom: f.lease.start_date, validTo: null, retainHistory: true, reason: 'История своего договора', permissions: ['workspace.read', 'documents.read', 'finance.read'] });
  const second = f.plan({ leaseId: otherLease.id, participantIds: [f.manager.id, otherTenant.id], title: 'Передача по другому договору' }).item;
  assert.equal(contextCan(f.db, f.tenantUser, 'workspace.read', 'units', f.unit.id), true);
  assert.equal(handoversWorkspace(f.db, f.tenantUser).items.length, 1);
  assert.throws(() => handoverDetails(f.db, f.tenantUser, second.id), error => error.status === 403);
  const act = f.act(otherLease);
  assert.equal(canReadDocument(f.db, f.tenantUser, act.id), false);
  assert.throws(() => createHandover(f.db, f.manager, { ...f.plan().body, requestId: crypto.randomUUID(), leaseId: otherLease.id, participantIds: [f.tenantUser.id] }), error => error.code === 'HANDOVER_PARTICIPANT_SCOPE');
  for (const actor of [f.worker, f.tenantUser]) assert.throws(() => updateHandover(f.db, actor, first.id, { revision: first.revision, reason: 'Изменить', title: first.title, plannedAt: first.plannedAt, participantIds: first.participantIds }), error => error.status === 403);
  assert.throws(() => updateHandover(f.db, f.manager, first.id, { revision: first.revision + 1, reason: 'Устаревшая версия', title: first.title, plannedAt: first.plannedAt, participantIds: first.participantIds }), error => error.code === 'VERSION_CONFLICT');
  const minimal = { ...f.manager, permissions: ['workspace.read', 'portfolio.write'] };
  let own = answerHandoverChecklist(f.db, f.manager, first.id, { revision: first.revision, reason: 'Проверено', answers: [{ id: first.checklist[0].id, result: 'ok' }] });
  own = f.transition(own, 'inspect'); own = f.transition(own, 'correct'); const ownAct = f.act();
  own = f.transition(own, 'sign_act', { document: { documentId: ownAct.id, version: 1 } });
  const safe = handoverDetails(f.db, minimal, own.id);
  assert.equal(safe.actRecorded, true); assert.equal(safe.actSnapshot, null);
  assert.equal(safe.documents.some(link => link.documentId === ownAct.id), false);
  assert.equal(JSON.stringify(safe).includes(ownAct.name), false);
});

test('Handover inbox uses valid lease links, never schedules external deliveries, and rechecks removed participants without revoking their lease', async t => {
  const f = handoverFixture(t); let item = f.plan().item;
  await notifyHandover(f.db, f.manager, item); await notifyHandover(f.db, f.manager, item);
  assert.equal(f.db.data.notification_events.filter(event => event.type === 'handover_scheduled').length, 1);
  assert.ok(f.db.data.notification_deliveries.length > 0);
  assert.ok(f.db.data.notification_deliveries.every(delivery => delivery.channel === 'in_app'));
  const event = f.db.data.notification_events.find(event => event.type === 'handover_scheduled');
  const receipt = f.db.data.notification_deliveries.find(delivery => delivery.notification_id === event.id && delivery.recipient_user_id === f.worker.id);
  const notification = { id: receipt.id, type: event.type, entityType: event.entity_type, entityId: event.entity_id };
  assert.equal(canReadNotification(f.db, f.worker, notification), true);
  item = updateHandover(f.db, f.manager, item.id, { revision: item.revision, reason: 'Участник заменён', title: item.title, plannedAt: item.plannedAt, participantIds: [f.manager.id, f.tenantUser.id] });
  assert.equal(contextCan(f.db, f.worker, 'workspace.read', 'leases', f.lease.id), true);
  assert.equal(canReadNotification(f.db, f.worker, notification), false);
  assert.throws(() => handoverDetails(f.db, f.worker, item.id), error => error.status === 403);
  for (const path of ['/api/notifications', '/api/handovers/example', '/api/documents']) {
    const collections = readCollectionsFor(path);
    for (const dependency of ['handover_inspections', 'handover_documents', 'users', 'leases', 'units', 'user_assignments']) assert.ok(collections.includes(dependency), `${path}: ${dependency}`);
  }
  const listCollections = readCollectionsFor('/api/handovers');
  for (const name of ['handover_inspections', 'handover_defects', 'users', 'leases', 'units', 'user_assignments'])
    assert.ok(listCollections.includes(name));
  for (const name of ['handover_documents', 'floor_plans', 'exchange_outbox'])
    assert.equal(listCollections.includes(name), false);
});

test('A pinned lease photo is rejected before the existing DELETE route can remove its physical file', async t => {
  const f = handoverFixture(t); let item = f.plan().item;
  const photo = f.db.createLeaseDocument({ leaseId: f.lease.id, uploadedBy: f.manager.id, fileName: 'Осмотр.jpg', storedName: 'handover-kept.jpg', category: 'photo', mimeType: 'image/jpeg', sizeBytes: 50 });
  item = createHandoverDefect(f.db, f.manager, item.id, { revision: item.revision, requestId: crypto.randomUUID(), title: 'Замечание с фото', documents: [{ documentId: photo.id, version: 1 }] });
  const calls = [];
  const handler = createLeasesRoutes({ db: f.db, requireLeaseDocumentAccess: () => ({ user: f.manager }), documentPathFor: name => 'documents/' + name, ensureDocumentWithinStorage: () => true,
    forbidden: () => assert.fail('Unexpected authorization failure'), notFound: () => assert.fail('Pinned file must exist'), fileStorage: { delete: async input => calls.push(input) } });
  const request = Readable.from([]); request.method = 'DELETE'; request.url = `/api/leases/${f.lease.id}/documents/${photo.id}`; request.headers = {};
  await assert.rejects(handler(request, {}, new URL(request.url, 'http://localhost')), error => error.code === 'HANDOVER_DOCUMENT_PINNED');
  assert.deepEqual(calls, []); assert.ok(f.db.getLeaseDocument(photo.id)); assert.ok(f.db.getById('entity_documents', photo.id));
});
