import { fixture } from './fixtures.mjs';
import { saveOperation } from '../apps/api/src/operations.js';
import { saveSource, saveExternalLink } from '../apps/api/src/domain/accounting.js';
import { saveReadingPeriod } from '../apps/api/src/domain/readings.js';
import crypto from 'node:crypto';

export function readingValidationFixture() {
  const f = fixture();
  const meter = saveOperation(f.db, f.manager, 'meters', null, {
    propertyId: f.property.id, unitId: null, name: 'Водомер котельной', scope: 'common',
    resource: 'water', serialNumber: '26049353', tariff: 95, initialValue: 100,
    coefficient: 1, digits: 6, decimalPlaces: 3, maxConsumption: null,
    responsibleId: f.worker.id, active: true,
  });
  const source = saveSource(f.db, f.admin, null, { name: 'Учёт аренды', environment: 'test', active: true });
  saveExternalLink(f.db, { sourceId: source.id, entityType: 'properties', externalId: 'native-property', localId: f.property.id, version: 1 });
  const mapping = saveExternalLink(f.db, { sourceId: source.id, entityType: 'meters', externalId: 'native-meter', localId: meter.id, version: 1 });
  const day = new Date().toISOString().slice(0, 10);
  const priorMonth = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
  // This is an explicit imported-fact fixture, not an actual Native capture.
  // Its value differs from initialValue so falling back to the initial value fails.
  mapping.sourceSnapshot = { confirmedReading: { period: priorMonth, value: 125, documentId: 'native-previous-reading' } };
  const period = saveReadingPeriod(f.db, f.manager, { propertyId: f.property.id, name: 'Текущий месяц', startsOn: day.slice(0, 7) + '-01', endsOn: day, photoRequired: false, thresholdPercent: 50 });
  return { ...f, meter, source, mapping, period };
}

export const submissionBody = (f, value) => ({ meterId: f.meter.id, periodId: f.period.id, accountId: null, photoDocumentId: null, value });
export function readingBusinessState(data) {
  return structuredClone(Object.fromEntries(['reading_submissions', 'resource_readings', 'exchange_outbox', 'external_links'].map(key => [key, data[key]])));
}

export function addPriorConsumptionFact(f) {
  const baseline = f.mapping.sourceSnapshot.confirmedReading;
  f.db.data.resource_readings.push({ id: crypto.randomUUID(), meterId: f.meter.id, propertyId: f.property.id,
    period: baseline.period, previous: 100, value: baseline.value, consumption: 25,
    coefficient: 1, rawConsumption: 25, tariff: 0, amount: 0, unallocated: 0, allocations: [],
    createdBy: f.manager.id, createdAt: new Date().toISOString() });
}
