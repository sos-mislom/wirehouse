import test from 'node:test';
import assert from 'node:assert/strict';
import { readingValidationFixture, submissionBody, readingBusinessState } from '../reading-validation-helpers.mjs';
import { startBusinessHttp } from './http-fixture.mjs';

test('HTTP and SQL reject invalid readings atomically against the imported baseline, then retain a reviewed physical anomaly for Native accounting', { timeout: 180000 }, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip('TEST_POSTGRES_URL is required');
  const f = readingValidationFixture();
  t.after(f.cleanup);
  f.db.getById('meters', f.meter.id).maxConsumption = 37.5;
  const { pg, call } = await startBusinessHttp(t, f);
  const before = readingBusinessState(await pg.readState());
  for (const value of ['125', '126x', null, false, {}, -1, 0, 100, 124.999]) {
    const result = await call('/api/readings/submissions', f.worker, 'POST', submissionBody(f, value));
    assert.equal(result.status, 400, `Invalid reading ${JSON.stringify(value)} must be rejected`);
    assert.deepEqual(readingBusinessState(await pg.readState()), before);
  }
  const send = async value => {
    const response = await call('/api/readings/submissions', f.worker, 'POST', submissionBody(f, value));
    assert.equal(response.status, 200);
    assert.equal(response.body.item.previous, 125);
    return response.body.item;
  };
  const reject = async row => {
    const result = await call(`/api/readings/submissions/${row.id}/review`, f.manager, 'POST', { updatedAt: row.updatedAt, accepted: false, reason: 'Запрошена повторная проверка' });
    assert.equal(result.status, 200);
  };
  const equal = await send(125);
  const workspace = await call('/api/readings', f.worker);
  assert.equal(workspace.status, 200);
  assert.equal(workspace.body.submissions.find(row => row.id === equal.id).consumption, 0);
  await reject(equal);
  const atMaximum = await send(162.5);
  assert.equal(atMaximum.anomaly, false);
  await reject(atMaximum);
  const aboveMaximum = await send(162.501);
  assert.equal(aboveMaximum.anomaly, true);
  const beforeBlankReason = readingBusinessState(await pg.readState());
  const noReason = await call(`/api/readings/submissions/${aboveMaximum.id}/review`, f.manager, 'POST', { updatedAt: aboveMaximum.updatedAt, accepted: true, reason: '' });
  assert.equal(noReason.status, 400);
  assert.deepEqual(readingBusinessState(await pg.readState()), beforeBlankReason);
  const reviewed = await call(`/api/readings/submissions/${aboveMaximum.id}/review`, f.manager, 'POST', { updatedAt: aboveMaximum.updatedAt, accepted: true, reason: 'Фотография проверена, расход подтверждён' });
  assert.equal(reviewed.status, 200);
  const after = await pg.readState();
  assert.equal(after.reading_submissions.find(row => row.id === aboveMaximum.id).status, 'accepted');
  assert.equal(after.exchange_outbox.filter(row => row.kind === 'readings' && row.sourceId === f.source.id && row.payload.submissionId === aboveMaximum.id).length, 1);
  assert.equal(after.resource_readings.find(row => row.meterId === f.meter.id).amount, 0);
});
