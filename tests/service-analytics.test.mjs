import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
import { saveOperation, addWorkLog } from '../apps/api/src/operations.js';
import { operationSchemas, workLogCreate } from '../packages/contracts/src/requests.ts';
import { serviceUnits } from '../packages/contracts/src/service-analytics.ts';
import { presentTicket } from '../apps/api/src/domain/ticket-view.js';
import { createNormalizersService } from '../apps/api/src/services/normalizers.js';

const service = (f, name, extra = {}) => saveOperation(f.db, f.manager, 'services', null, { propertyId: f.property.id, name, ...extra });
const update = (f, row, patch) => saveOperation(f.db, f.manager, 'services', row.id, { propertyId: row.propertyId, name: row.name, updatedAt: row.updatedAt, ...patch });

test('Optional analytic DTOs preserve legacy payloads and reject invalid units, codes, periods and forged rate provenance', () => {
  const legacy = { propertyId: 'property', name: 'Уборка' };
  assert.equal(operationSchemas.services.safeParse(legacy).success, true);
  assert.equal(operationSchemas.services.parse({ ...legacy, unit: 'шт' }).unit, 'piece');
  for (const unit of serviceUnits) assert.equal(operationSchemas.services.safeParse({ ...legacy, unit }).success, true);
  for (const value of [{ unit: 'м2' }, { code: 'bad code' }, { code: '' }, { parentId: '../other' }])
    assert.equal(operationSchemas.services.safeParse({ ...legacy, ...value }).success, false);
  const expense = { ...legacy, amount: 10, date: '2026-12-03' };
  assert.equal(operationSchemas.expenses.safeParse(expense).success, true);
  assert.equal(operationSchemas.expenses.safeParse({ ...expense, serviceId: null, costArticle: null, period: null }).success, true);
  for (const period of ['2026-00', '2026-13', '2026-1', 'December'])
    assert.equal(operationSchemas.expenses.safeParse({ ...expense, period }).success, false);
  assert.equal(workLogCreate.safeParse({ description: 'Осмотр', hours: 2, serviceId: 'service' }).success, true);
  assert.equal(workLogCreate.safeParse({ description: 'Осмотр', rateServiceId: 'forged' }).success, false);
});

test('Services retain explicit stable codes and nullable legacy units, reject cycles and keep object-local uniqueness', t => {
  const f = fixture(); t.after(f.cleanup);
  const old = service(f, 'Старая услуга', { hourlyRate: 150 });
  assert.equal(service(f, 'Поштучная услуга', { unit: 'шт' }).unit, 'piece');
  assert.equal(old.code, null); assert.equal(old.unit, null); assert.equal(old.parentId, null);
  const root = service(f, 'Эксплуатация', { code: 'OPS', unit: 'fixed' });
  const child = service(f, 'Обход', { code: 'ROUTE', parentId: root.id, unit: 'hour' });
  const grandchild = service(f, 'Технический обход', { parentId: child.id });
  const before = JSON.stringify(f.db.data);
  for (const [run, code] of [
    [() => service(f, 'Повтор кода', { code: 'ops' }), 'SERVICE_CODE_CONFLICT'],
    [() => update(f, root, { code: null }), 'SERVICE_CODE_IMMUTABLE'],
    [() => update(f, root, { code: 'RENAMED' }), 'SERVICE_CODE_IMMUTABLE'],
    [() => update(f, root, { parentId: root.id }), 'SERVICE_HIERARCHY_CYCLE'],
    [() => update(f, root, { parentId: grandchild.id }), 'SERVICE_HIERARCHY_CYCLE'],
  ]) {
    assert.throws(run, error => error.code === code);
    assert.equal(JSON.stringify(f.db.data), before);
  }
  const foreign = saveOperation(f.db, f.admin, 'services', null, { propertyId: f.other.id, name: 'Другой объект', code: 'OPS' });
  assert.throws(() => update(f, child, { parentId: foreign.id }), error => error.code === 'SERVICE_CONTEXT_MISMATCH');
  const named = update(f, old, { code: 'LEGACY', name: 'Уточнённая услуга' });
  assert.equal(named.unit, null); assert.equal(named.code, 'LEGACY');
  const renamed = update(f, named, { name: 'Новое название' });
  assert.equal(renamed.code, 'LEGACY');
  assert.throws(() => saveOperation(f.db, f.worker, 'services', null, { propertyId: f.property.id, name: 'Запрещено' }), error => error.status === 403);
});

test('Expenses keep existing accounting fields while explicit analytic period and service stay in their object', t => {
  const f = fixture(); t.after(f.cleanup);
  const selected = service(f, 'Вентиляция');
  const old = saveOperation(f.db, f.manager, 'expenses', null, { propertyId: f.property.id, name: 'Выезд', amount: 500, date: '2026-12-03', category: 'Обслуживание' });
  assert.equal(old.serviceId, null); assert.equal(old.costArticle, null); assert.equal(old.period, null);
  const row = saveOperation(f.db, f.manager, 'expenses', old.id, { propertyId: f.property.id, name: old.name, updatedAt: old.updatedAt, serviceId: selected.id, costArticle: 'Подрядчик', period: '2026-11' });
  assert.equal(row.amount, 500); assert.equal(row.date, '2026-12-03'); assert.equal(row.category, 'Обслуживание');
  assert.equal(row.period, '2026-11'); assert.equal(row.serviceId, selected.id);
  const foreign = saveOperation(f.db, f.admin, 'services', null, { propertyId: f.other.id, name: 'Чужая услуга' });
  const before = JSON.stringify(f.db.data);
  for (const patch of [{ serviceId: foreign.id }, { period: '2026-99' }, { costArticle: '' }]) {
    assert.throws(() => saveOperation(f.db, f.manager, 'expenses', row.id, { propertyId: row.propertyId, name: row.name, updatedAt: row.updatedAt, ...patch }));
    assert.equal(JSON.stringify(f.db.data), before);
  }
});

test('New work logs retain explicit analytic and pricing service provenance without repricing or rewriting previous logs', t => {
  const f = fixture(); t.after(f.cleanup);
  const pricing = service(f, 'Выезд электрика', { code: 'ELEC', hourlyRate: 100 });
  const analytic = service(f, 'Обслуживание здания', { code: 'BUILD', hourlyRate: 900 });
  const ticket = f.db.createTicket({ unitId: f.unit.id, tenantId: f.tenant.id, leaseId: f.lease.id, serviceId: pricing.id, assignedTo: f.worker.id, createdBy: f.manager.id, category: 'electrical', priority: 'medium', title: 'Осмотр', description: 'Задача' });
  const raw = f.db.getById('tickets', ticket.id);
  const legacy = { id: 'legacy', description: 'Прежняя работа', hours: 1, hourlyRate: 50, materialCost: 0, cost: 50, createdBy: f.worker.id, createdByName: f.worker.full_name, createdAt: '2026-12-01T10:00:00.000Z' };
  raw.work_logs.push(legacy);
  const row = addWorkLog(f.db, f.worker, ticket.id, { description: 'Осмотр', hours: 2, materialCost: 5, serviceId: analytic.id });
  assert.equal(row.serviceId, analytic.id); assert.equal(row.rateServiceId, pricing.id);
  assert.equal(row.hourlyRate, 100); assert.equal(row.cost, 205);
  assert.deepEqual(raw.work_logs[0], legacy);
  const inherited = addWorkLog(f.db, f.worker, ticket.id, { description: 'Проверка', hours: 1 });
  assert.equal(inherited.serviceId, pricing.id); assert.equal(inherited.rateServiceId, pricing.id);
  const unlabeled = addWorkLog(f.db, f.worker, ticket.id, { description: 'Без аналитики', hours: 1, serviceId: null });
  assert.equal(unlabeled.serviceId, null); assert.equal(unlabeled.rateServiceId, pricing.id); assert.equal(unlabeled.cost, 100);
  const foreign = saveOperation(f.db, f.admin, 'services', null, { propertyId: f.other.id, name: 'Чужая услуга' });
  const before = JSON.stringify(f.db.data);
  assert.throws(() => addWorkLog(f.db, f.worker, ticket.id, { description: 'Чужая аналитика', hours: 1, serviceId: foreign.id }), error => error.code === 'SERVICE_CONTEXT_MISMATCH');
  assert.equal(JSON.stringify(f.db.data), before);
  const visible = presentTicket(f.db, f.worker, createNormalizersService({ db: f.db }).normalizeTicket(f.db.getTicket(ticket.id)));
  assert.equal(visible.financialAccess, false);
  assert.equal('cost' in visible.workLogs.at(-1), false);
  assert.equal('hourlyRate' in visible.workLogs.at(-1), false);
});
