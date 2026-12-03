import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fixture } from '../fixtures.mjs';
import { postgresFixture } from './helpers.mjs';
import { startBusinessHttp } from './http-fixture.mjs';
import { migrate } from '../../apps/api/src/persistence/migrate.js';
import { saveOperation } from '../../apps/api/src/operations.js';

test('Migration035 preserves existing service and expense facts without inferring codes, units or analytic periods', { timeout: 180000 }, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip('TEST_POSTGRES_URL is required');
  const pg = await postgresFixture(undefined, { applyMigration: false, authenticatedSessions: false }); t.after(pg.cleanup);
  await pg.pool.query("CREATE SCHEMA warehouse; CREATE TABLE warehouse.schema_migrations(name text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())");
  const manifest = await fs.readFile(new URL('../../apps/api/src/persistence/migrate.js', import.meta.url), 'utf8');
  const oldNames = [...new Set([...manifest.matchAll(/["'](\d{3}-[^"']+\.sql)["']/g)].map(m => m[1]))].filter(name => name < '035-');
  assert.equal(oldNames.length, 34);
  for (const name of oldNames) {
    const sql = await fs.readFile(new URL(`../../apps/api/src/persistence/migrations/${name}`, import.meta.url), 'utf8');
    await pg.pool.query(sql);
    await pg.pool.query('INSERT INTO warehouse.schema_migrations(name,checksum) VALUES($1,$2)', [name, crypto.createHash('sha256').update(sql).digest('hex')]);
  }
  await pg.pool.query("INSERT INTO warehouse.properties(id,name,address,total_area,rentable_area) VALUES('legacy-property','Объект','Адрес',100,90)");
  await pg.pool.query("INSERT INTO warehouse.service_catalog(id,property_id,name,hourly_rate,base_price,created_at,updated_at) VALUES('legacy-service','legacy-property','Старая услуга',75,20,'2026-10-01T00:00:00Z','2026-10-02T00:00:00Z')");
  await pg.pool.query("INSERT INTO warehouse.operating_expenses(id,property_id,name,amount,date,category,note) VALUES('legacy-expense','legacy-property','Прежний расход',55,'2026-10-03','Материалы','Комментарий')");
  const before = {
    service: (await pg.pool.query('SELECT to_jsonb(s) AS value FROM warehouse.service_catalog s')).rows[0].value,
    expense: (await pg.pool.query('SELECT to_jsonb(e) AS value FROM warehouse.operating_expenses e')).rows[0].value,
    audit: (await pg.pool.query('SELECT count(*)::int AS n FROM warehouse.audit_log')).rows[0].n,
  };
  await migrate(pg.pool);
  assert.deepEqual((await pg.pool.query("SELECT to_jsonb(s)-ARRAY['code','parent_id','unit'] AS value FROM warehouse.service_catalog s")).rows[0].value, before.service);
  assert.deepEqual((await pg.pool.query("SELECT to_jsonb(e)-ARRAY['service_id','cost_article','period'] AS value FROM warehouse.operating_expenses e")).rows[0].value, before.expense);
  assert.deepEqual((await pg.pool.query('SELECT code,parent_id,unit FROM warehouse.service_catalog')).rows[0], { code: null, parent_id: null, unit: null });
  assert.deepEqual((await pg.pool.query('SELECT service_id,cost_article,period FROM warehouse.operating_expenses')).rows[0], { service_id: null, cost_article: null, period: null });
  assert.equal((await pg.pool.query('SELECT count(*)::int AS n FROM warehouse.audit_log')).rows[0].n, before.audit);
  assert.equal((await migrate(pg.pool)).status, 'already-migrated');
});

test('HTTP/SQL enforce service hierarchy and work-log provenance without changing pricing, history or financial access', { timeout: 180000 }, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip('TEST_POSTGRES_URL is required');
  const f = fixture(); t.after(f.cleanup);
  const pricing = saveOperation(f.db, f.manager, 'services', null, { propertyId: f.property.id, name: 'Электрика', code: 'ELEC', unit: 'hour', hourlyRate: 100 });
  const analytic = saveOperation(f.db, f.manager, 'services', null, { propertyId: f.property.id, name: 'Обслуживание', code: 'OPS', hourlyRate: 900 });
  const foreign = saveOperation(f.db, f.admin, 'services', null, { propertyId: f.other.id, name: 'Другой объект', code: 'OPS' });
  const ticket = f.db.createTicket({ unitId: f.unit.id, tenantId: f.tenant.id, leaseId: f.lease.id, serviceId: pricing.id, assignedTo: f.worker.id, createdBy: f.manager.id, category: 'electrical', priority: 'medium', title: 'Осмотр', description: 'Проверка' });
  const legacy = { id: 'legacy', description: 'Старая работа', hours: 1, hourlyRate: 50, materialCost: 0, cost: 50, createdBy: f.worker.id, createdByName: f.worker.full_name, createdAt: '2026-10-01T10:00:00.000Z' };
  f.db.getById('tickets', ticket.id).work_logs.push(legacy);
  const { call, pg } = await startBusinessHttp(t, f);
  const created = await call('/api/operations/services', f.manager, 'POST', { propertyId: f.property.id, name: 'Осмотр', code: 'CHECK', parentId: pricing.id, unit: 'equipment_unit' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const child = created.body.item;
  const before = await pg.readState();
  assert.equal((await call(`/api/operations/services/${pricing.id}`, f.manager, 'PUT', { propertyId: f.property.id, name: pricing.name, parentId: child.id })).status, 409);
  assert.equal((await call('/api/operations/services', f.manager, 'POST', { propertyId: f.property.id, name: 'Дубль', code: 'elec' })).status, 409);
  assert.equal((await call('/api/operations/expenses', f.manager, 'POST', { propertyId: f.property.id, name: 'Чужая услуга', amount: 10, date: '2026-12-03', serviceId: foreign.id })).status, 400);
  assert.deepEqual(await pg.readState(), before);
  const expense = await call('/api/operations/expenses', f.manager, 'POST', { propertyId: f.property.id, name: 'Подряд', amount: 300, date: '2026-12-03', period: '2026-11', costArticle: 'Подрядчик', serviceId: analytic.id });
  assert.equal(expense.status, 201, JSON.stringify(expense.body));
  const logged = await call(`/api/operations/tickets/${ticket.id}/work`, f.worker, 'POST', { description: 'Осмотр', hours: 2, materialCost: 5, serviceId: analytic.id });
  assert.equal(logged.status, 201, JSON.stringify(logged.body));
  const stored = (await pg.readState()).tickets.find(row => row.id === ticket.id).work_logs;
  assert.deepEqual(stored[0], legacy);
  assert.equal(stored[1].serviceId, analytic.id); assert.equal(stored[1].rateServiceId, pricing.id);
  assert.equal(stored[1].cost, 205); assert.equal(stored[1].hourlyRate, 100);
  const workerTicket = await call(`/api/tickets/${ticket.id}`, f.worker);
  assert.equal(workerTicket.status, 200);
  assert.equal(workerTicket.body.item.financialAccess, false);
  assert.equal('cost' in workerTicket.body.item.workLogs[1], false);
  assert.equal((await call('/api/operations/expenses', f.worker, 'POST', { propertyId: f.property.id, name: 'Запрещено', amount: 1, date: '2026-12-03' })).status, 403);
  // Direct SQL cannot bypass scope, uniqueness, immutable codes or graph checks.
  await assert.rejects(pg.pool.query('UPDATE warehouse.service_catalog SET code=$1 WHERE id=$2', ['OTHER', pricing.id]), error => error.code === '23514');
  await assert.rejects(pg.pool.query('UPDATE warehouse.service_catalog SET parent_id=$1 WHERE id=$2', [foreign.id, child.id]), error => error.code === '23503');
  await assert.rejects(pg.pool.query('UPDATE warehouse.service_catalog SET parent_id=$1 WHERE id=$2', [child.id, pricing.id]), error => error.code === '23514');
  await assert.rejects(pg.pool.query('UPDATE warehouse.operating_expenses SET service_id=$1 WHERE id=$2', [foreign.id, expense.body.item.id]), error => error.code === '23503');
  await assert.rejects(pg.pool.query('UPDATE warehouse.tickets SET work_logs=$1 WHERE id=$2', [JSON.stringify([{ serviceId: foreign.id }]), ticket.id]), error => error.code === '23514');
  // Two concurrent reparentings must not commit an A<->B cycle.
  const a = await pg.pool.connect(), b = await pg.pool.connect();
  try {
    await a.query('BEGIN'); await b.query('BEGIN');
    await a.query("SET LOCAL lock_timeout='5000ms'"); await b.query("SET LOCAL lock_timeout='5000ms'");
    await a.query('UPDATE warehouse.service_catalog SET parent_id=$1 WHERE id=$2', [analytic.id, pricing.id]);
    await b.query('UPDATE warehouse.service_catalog SET parent_id=$1 WHERE id=$2', [pricing.id, analytic.id]);
    const results = await Promise.allSettled([a.query('COMMIT'), b.query('COMMIT')]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === '23514').length, 1);
  } finally { await a.query('ROLLBACK'); await b.query('ROLLBACK'); a.release(); b.release(); }
  // An old transaction snapshot cannot safely recheck a tree after waiting.
  // Reject unsupported hierarchy-write isolation instead of accepting write skew.
  const repeatable = await pg.pool.connect();
  const treeBefore = (await pg.pool.query('SELECT id,parent_id FROM warehouse.service_catalog ORDER BY id')).rows;
  try {
    await repeatable.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await repeatable.query('UPDATE warehouse.service_catalog SET parent_id=NULL WHERE id=$1', [pricing.id]);
    await assert.rejects(repeatable.query('COMMIT'), error => error.code === '0A000');
  } finally { await repeatable.query('ROLLBACK'); repeatable.release(); }
  assert.deepEqual((await pg.pool.query('SELECT id,parent_id FROM warehouse.service_catalog ORDER BY id')).rows, treeBefore);
});
