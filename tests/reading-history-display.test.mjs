import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { saveSource, saveExternalLink } from "../apps/api/src/domain/accounting.js";
import { getOperations, saveOperation } from "../apps/api/src/operations.js";
import { saveReadingPeriod, submitReading, reviewReading } from "../apps/api/src/domain/readings.js";
import { applyNativeReadingResult } from "../apps/api/src/domain/native-reading-result.js";
import { hasKnownReadingTariff } from "../apps/web/src/features/operations/reading-tariff.ts";
import { personalAccountTitle } from "../apps/web/src/features/billing/personal-account-title.ts";

function setup(f, { native, tariff = 95 }) {
  const meter = saveOperation(f.db, f.manager, "meters", null, {
    propertyId: f.property.id, unitId: null, name: "История водомера", scope: "common",
    resource: "water", serialNumber: "26049311", tariff, initialValue: 0,
    responsibleId: f.worker.id, active: true,
  });
  const linkSource = () => {
    const source = saveSource(f.db, f.admin, null, { name: "Источник истории", environment: "test", active: true });
    for (const [entityType, externalId, localId] of [["properties", "native-property", f.property.id], ["units", "native-unit", f.unit.id], ["leases", "native-contract", f.lease.id], ["meters", "native-meter", meter.id]])
      saveExternalLink(f.db, { sourceId: source.id, entityType, externalId, localId, version: 1 });
    return source;
  };
  if (native) linkSource();
  const today = new Date().toISOString().slice(0, 10);
  const period = saveReadingPeriod(f.db, f.manager, { propertyId: f.property.id, name: "Показания истории", startsOn: today.slice(0, 7) + "-01", endsOn: today, photoRequired: false, thresholdPercent: 50 });
  const submission = submitReading(f.db, f.worker, { meterId: meter.id, periodId: period.id, accountId: null, photoDocumentId: null, value: 226.492 });
  reviewReading(f.db, f.manager, submission.id, { updatedAt: submission.updatedAt, accepted: true, reason: "Показание проверено" });
  if (native) {
    const message = f.db.getById("exchange_outbox", submission.outboxId);
    applyNativeReadingResult(f.db, message, {
      submissionId: submission.id, documentId: "native-history-document", documentKind: "АР_АктСнятияПоказанийСчетчика",
      number: "000000029", date: today, posted: true, meterId: "native-meter", previous: 0, value: 226.492,
      registerRows: 1, allocations: [{ contractId: "native-contract", unitId: "native-unit", coefficient: 1, consumption: 226.492, amount: 21516.74 }],
    });
  }
  return { meter, submission, linkSource, reading: f.db.data.resource_readings.find(r => r.meterId === meter.id) };
}

test("Native confirmed money remains exact while the unprovided zero tariff placeholder is hidden", () => {
  const f = fixture();
  try {
    const { meter, reading } = setup(f, { native: true });
    const stored = structuredClone(reading);
    const projected = getOperations(f.db, f.admin).readings.find(r => r.id === reading.id);
    assert.equal(meter.tariff, 95);
    assert.equal(projected.tariff, 0);
    assert.equal(projected.accountingOwned, true);
    assert.equal(hasKnownReadingTariff(projected.tariff, projected.accountingOwned), false);
    assert.equal(projected.amount, 21516.74);
    assert.equal(projected.consumption, 226.492);
    assert.deepEqual(reading, stored);
    assert.equal(Object.hasOwn(reading, "accountingOwned"), false);
  } finally { f.cleanup(); }
});

test("A genuine local zero tariff remains visible after that same meter is later mapped to native accounting", () => {
  const f = fixture();
  try {
    const { meter, reading, linkSource } = setup(f, { native: false, tariff: 0 });
    linkSource();
    const data = getOperations(f.db, f.admin);
    assert.ok(data.meters.find(m => m.id === meter.id).sourceId);
    const projected = data.readings.find(r => r.id === reading.id);
    assert.equal(projected.accountingOwned, false);
    assert.equal(projected.tariff, 0);
    assert.equal(projected.amount, 0);
    assert.equal(hasKnownReadingTariff(projected.tariff, projected.accountingOwned), true);
  } finally { f.cleanup(); }
});

test("An existing known native tariff remains visible without replacing or recomputing it", () => {
  const f = fixture();
  try {
    const { reading } = setup(f, { native: true });
    // A stored positive historical fact is distinct from today's unprovided
    // native-ACK tariff; the UI must preserve it rather than deriving a rate.
    reading.tariff = 95;
    const projected = getOperations(f.db, f.admin).readings.find(r => r.id === reading.id);
    assert.equal(projected.accountingOwned, true);
    assert.equal(projected.tariff, 95);
    assert.equal(hasKnownReadingTariff(projected.tariff, projected.accountingOwned), true);
    assert.equal(projected.amount, 21516.74);
  } finally { f.cleanup(); }
});

test("Personal account titles preserve an existing LS prefix and add it only to bare numbers", () => {
  assert.equal(personalAccountTitle("ЛС-000101"), "ЛС-000101");
  assert.equal(personalAccountTitle("ЛС 000101"), "ЛС 000101");
  assert.equal(personalAccountTitle("000101"), "ЛС 000101");
  assert.equal(personalAccountTitle("ЛСТ-000101"), "ЛС ЛСТ-000101");
});
