import test from 'node:test';
import assert from 'node:assert/strict';
import { submitReading, reviewReading } from '../apps/api/src/domain/readings.js';
import { readingValidationFixture, submissionBody, readingBusinessState, addPriorConsumptionFact } from './reading-validation-helpers.mjs';

test('Reading validation rejects malformed, nonfinite, negative and below-native-baseline values without changing any reading or exchange fact', () => {
  const f = readingValidationFixture();
  try {
    const before = readingBusinessState(f.db.data);
    for (const value of ['125', '126x', null, false, {}, NaN, Infinity, -Infinity, -1, 0, 100, 124.999]) {
      assert.throws(() => submitReading(f.db, f.worker, submissionBody(f, value)), e => e.status === 400);
      assert.deepEqual(readingBusinessState(f.db.data), before);
    }
  } finally { f.cleanup(); }
});

test('The last imported value is an inclusive boundary and the physical maximum is strict; failed acceptance preserves an anomaly', () => {
  const f = readingValidationFixture();
  try {
    const reject = row => reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: false, reason: 'Запрошена повторная проверка' });
    const equal = submitReading(f.db, f.worker, submissionBody(f, 125));
    assert.equal(equal.previous, 125);
    assert.equal(equal.value - equal.previous, 0);
    reject(equal);
    const atThreshold = submitReading(f.db, f.worker, submissionBody(f, 162.5));
    // Native baseline has no consumption fact, so a relative threshold cannot
    // be invented. An explicit physical maximum supplies an independent bound.
    assert.equal(atThreshold.anomaly, false);
    reject(atThreshold);
    f.db.getById('meters', f.meter.id).maxConsumption = 37.5;
    const atMaximum = submitReading(f.db, f.worker, submissionBody(f, 162.5));
    assert.equal(atMaximum.anomaly, false);
    reject(atMaximum);
    const aboveMaximum = submitReading(f.db, f.worker, submissionBody(f, 162.501));
    assert.equal(aboveMaximum.previous, 125);
    assert.equal(aboveMaximum.anomaly, true);
    const beforeBlankReason = readingBusinessState(f.db.data);
    assert.throws(() => reviewReading(f.db, f.manager, aboveMaximum.id, { updatedAt: aboveMaximum.updatedAt, accepted: true, reason: '' }), /обоснование/);
    assert.deepEqual(readingBusinessState(f.db.data), beforeBlankReason);
    reviewReading(f.db, f.manager, aboveMaximum.id, { updatedAt: aboveMaximum.updatedAt, accepted: true, reason: 'Фотография проверена, расход подтверждён' });
    assert.equal(f.db.data.reading_submissions.find(row => row.id === aboveMaximum.id).status, 'accepted');
    assert.equal(f.db.data.exchange_outbox.filter(row => row.kind === 'readings' && row.sourceId === f.source.id && row.payload.submissionId === aboveMaximum.id).length, 1);
    assert.equal(f.db.data.resource_readings.find(row => row.meterId === f.meter.id).amount, 0, 'Native-owned money waits for Native ACK');
  } finally { f.cleanup(); }
});

test('Relative anomaly uses the last accepted consumption; exactly fifty percent is allowed and a value above it requires review', () => {
  const f = readingValidationFixture();
  try {
    addPriorConsumptionFact(f);
    const atThreshold = submitReading(f.db, f.worker, submissionBody(f, 162.5));
    assert.equal(atThreshold.previous, 125);
    assert.equal(atThreshold.anomaly, false);
    reviewReading(f.db, f.manager, atThreshold.id, { updatedAt: atThreshold.updatedAt, accepted: false, reason: 'Запрошена повторная проверка' });
    const aboveThreshold = submitReading(f.db, f.worker, submissionBody(f, 162.501));
    assert.equal(aboveThreshold.previous, 125);
    assert.equal(aboveThreshold.anomaly, true);
    assert.equal(f.db.data.exchange_outbox.length, 0);
  } finally { f.cleanup(); }
});
