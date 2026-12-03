import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { resourcesForChanges } from '../apps/api/src/realtime/topics.js';
import { resourcesForPath } from '../packages/contracts/src/realtime.ts';
import { fixture } from './fixtures.mjs';
import { saveSource, saveExternalLink } from '../apps/api/src/domain/accounting.js';
import { saveOperation } from '../apps/api/src/operations.js';
import { saveReadingPeriod, submitReading, reviewReading, readingsWorkspace } from '../apps/api/src/domain/readings.js';
import { applyNativeReadingResult } from '../apps/api/src/domain/native-reading-result.js';
import { reportDataset, exportReport } from '../apps/api/src/domain/report-exports.js';

function deliveryFixture(t) {
  const f = fixture(); t.after(f.cleanup);
  const source = saveSource(f.db, f.admin, null, { name: 'Учёт аренды', environment: 'test', active: true });
  for (const [entityType, externalId, localId] of [['properties', 'native-property', f.property.id], ['units', 'native-unit', f.unit.id], ['leases', 'native-contract', f.lease.id]])
    saveExternalLink(f.db, { sourceId: source.id, entityType, externalId, localId, version: 1 });
  const today = new Date().toISOString().slice(0, 10);
  const period = saveReadingPeriod(f.db, f.manager, { propertyId: f.property.id, name: 'Показания', startsOn: today.slice(0, 7) + '-01', endsOn: today, photoRequired: false, thresholdPercent: 50 });
  const add = name => {
    const meter = saveOperation(f.db, f.manager, 'meters', null, { propertyId: f.property.id, unitId: null, name, scope: 'common', resource: 'water', serialNumber: name, tariff: 0, initialValue: 0, responsibleId: f.worker.id, active: true });
    saveExternalLink(f.db, { sourceId: source.id, entityType: 'meters', externalId: 'native-' + meter.id, localId: meter.id, version: 1 });
    return submitReading(f.db, f.worker, { meterId: meter.id, periodId: period.id, accountId: null, photoDocumentId: null, value: 10 });
  };
  const accept = row => {
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: 'Проверено' });
    return f.db.getById('exchange_outbox', row.outboxId);
  };
  const confirm = (row, message) => {
    const proof = { submissionId: row.id, documentId: 'native-document-' + row.id, documentKind: 'АР_АктСнятияПоказанийСчетчика', number: '000000017', date: today, posted: true, meterId: message.payload.meterExternalId, previous: 0, value: 10, registerRows: 1, allocations: [{ contractId: 'native-contract', unitId: 'native-unit', coefficient: 1, consumption: 10, amount: 50 }] };
    applyNativeReadingResult(f.db, message, proof);
    Object.assign(message, { status: 'applied', updatedAt: today + 'T12:00:00.000Z' });
  };
  const shown = (row, actor = f.manager) => readingsWorkspace(f.db, actor).submissions.find(item => item.id === row.id);
  return { ...f, source, add, accept, confirm, shown };
}

test('An authorized reviewer sees a safe own-source native rejection without exchange.manage; other readers never receive its details', t => {
  const f = deliveryFixture(t), row = f.add('Счётчик 1'), message = f.accept(row);
  const engineer = { ...f.manager, permissions: ['workspace.read', 'readings.review'] };
  Object.assign(message, { status: 'failed', error: 'NATIVE_PREVIOUS_READING_CONFLICT' });
  const before = structuredClone(f.db.data);
  assert.equal(f.shown(row, engineer).status, 'accepted');
  assert.equal(f.shown(row, engineer).accountingTransferredAt, null);
  assert.equal(f.shown(row, engineer).accountingStatus, 'failed');
  assert.equal(f.shown(row, engineer).accountingError.code, 'NATIVE_PREVIOUS_READING_CONFLICT');
  assert.equal(f.shown(row, engineer).accountingError.field, 'previous');
  assert.match(f.shown(row, engineer).accountingError.message, /предыдущее показание/i);
  for (const actor of [f.worker, { ...f.manager, permissions: ['workspace.read'] }])
    assert.equal(f.shown(row, actor).accountingError, null);
  assert.deepEqual(f.db.data, before, 'Projection must not change financial, reading, audit or transport facts');
  for (const [code, field] of [["PREVIOUS_READING_CONFLICT", "previous"], ["PERIOD_ALREADY_RECEIVED", "period"], ["ACCOUNT_NOT_ACTIVE", "accountId"], ["DECREASING_READING", "value"]]) {
    message.error = code;
    const failure = f.shown(row, engineer).accountingError;
    assert.equal(failure.code, code);
    assert.equal(failure.field, field);
    assert.equal(f.shown(row, f.worker).accountingError, null);
  }
  message.error = 'Exception: PASSWORD=PRIVATE_TOKEN\n at C:/private/bridge.js:12';
  assert.deepEqual(f.shown(row, engineer).accountingError, { code: 'NATIVE_READING_REJECTED', message: '1С отклонила показание. Проверьте настройки обмена и повторите передачу.' });
  const own = structuredClone(message);
  for (const change of [{ sourceId: 'foreign-source' }, { kind: 'service_acts' }, { payload: { ...own.payload, submissionId: 'foreign-submission' } }, { payload: { ...own.payload, value: 11 } }]) {
    Object.assign(message, own, change);
    assert.equal(f.shown(row, engineer).accountingError, null, JSON.stringify(change));
    assert.equal(f.shown(row, engineer).accountingTransferredAt, null);
  }
});

test('Reading report keeps engineer acceptance separate from native delivery and exports only requested authorized delivery states', async t => {
  const f = deliveryFixture(t);
  const pending = f.add('Ожидает проверки'), rejected = f.add('Отклонено инженером'), queued = f.add('Ожидает 1С'), failed = f.add('Ошибка 1С'), unconfirmed = f.add('Нет подтверждения проводки'), transferred = f.add('Передано 1С');
  reviewReading(f.db, f.manager, rejected.id, { updatedAt: rejected.updatedAt, accepted: false, reason: 'Требуется новое показание' });
  f.accept(queued);
  Object.assign(f.accept(failed), { status: 'failed', error: 'NATIVE_PREVIOUS_READING_CONFLICT' });
  Object.assign(f.accept(unconfirmed), { status: 'applied' });
  f.confirm(transferred, f.accept(transferred));
  const localMeter = saveOperation(f.db, f.manager, 'meters', null, { propertyId: f.property.id, unitId: null, name: 'Локальный прибор', scope: 'common', resource: 'water', tariff: 0, initialValue: 0, responsibleId: f.worker.id, active: true });
  const local = submitReading(f.db, f.worker, { meterId: localMeter.id, periodId: pending.periodId, accountId: null, photoDocumentId: null, value: 10 });
  reviewReading(f.db, f.manager, local.id, { updatedAt: local.updatedAt, accepted: true, reason: 'Локальный учёт' });
  const input = { format: 'xlsx', ids: [pending.id, rejected.id, queued.id, failed.id, unconfirmed.id, transferred.id, local.id], columns: ['meter', 'status', 'delivery'], query: '', filters: {} };
  const rows = reportDataset(f.db, f.manager, 'readings', input).rows;
  const expected = new Map([[pending.id, 'not_accepted'], [rejected.id, 'not_accepted'], [queued.id, 'pending'], [failed.id, 'failed'], [unconfirmed.id, 'unconfirmed'], [transferred.id, 'transferred'], [local.id, 'not_required']]);
  for (const row of rows) assert.equal(row.deliveryKey, expected.get(row.id));
  const waiting = reportDataset(f.db, f.manager, 'readings', { ...input, filters: { delivery: 'not_transferred' } });
  assert.deepEqual(new Set(waiting.rows.map(row => row.id)), new Set([queued.id, failed.id, unconfirmed.id]));
  await assert.rejects(exportReport(f.db, f.manager, 'readings', { ...input, filters: { delivery: 'unsupported' } }), error => error.status === 400 && error.code === 'REPORT_FILTER_INVALID');
  const file = await exportReport(f.db, f.manager, 'readings', { ...input, filters: { status: 'accepted', delivery: 'failed' } });
  const book = new ExcelJS.Workbook(); await book.xlsx.load(file.content);
  const sheet = book.worksheets[0];
  assert.equal(sheet.rowCount, 2);
  assert.ok(sheet.getRow(1).values.includes('Передача в 1С'));
  assert.ok(sheet.getRow(2).values.includes('Ошибка передачи'));
  assert.ok(sheet.getRow(2).values.includes('Принято'));
  assert.equal(sheet.getRow(2).values.some(value => String(value).includes('NATIVE_PREVIOUS_READING_CONFLICT')), true);
  const denied = f.db.createUser({ fullName: 'Другой объект', email: 'reading-delivery-other@test.invalid', password: 'test-password-123', role: 'manager', propertyId: f.other.id });
  await assert.rejects(exportReport(f.db, denied, 'readings', { ...input, ids: [failed.id] }), error => error.status === 403);
  const workerFile = await exportReport(f.db, f.worker, 'readings', { ...input, ids: [failed.id], filters: { delivery: 'failed' } });
  const workerBook = new ExcelJS.Workbook(); await workerBook.xlsx.load(workerFile.content);
  assert.equal(JSON.stringify(workerBook.worksheets[0].getRow(2).values).includes('NATIVE_PREVIOUS_READING_CONFLICT'), false);
});
test('A native delivery receipt invalidates the authorized reading view without waiting for another submission', () => {
  const nativeChange = resourcesForChanges(['exchange_outbox']);
  assert.ok(resourcesForPath('/api/readings').some(resource => nativeChange.includes(resource)));
});
