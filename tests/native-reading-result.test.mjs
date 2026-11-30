import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { saveSource, saveExternalLink } from "../apps/api/src/domain/accounting.js";
import { saveOperation } from "../apps/api/src/operations.js";
import { saveReadingPeriod, submitReading, reviewReading, readingsWorkspace } from "../apps/api/src/domain/readings.js";
import { applyNativeReadingResult } from "../apps/api/src/domain/native-reading-result.js";
import { meterReadingBaseline } from "../apps/api/src/domain/meter-baseline.js";

function setup(f) {
  const source = saveSource(f.db, f.admin, null, { name: "Учёт аренды", environment: "test", active: true });
  const unit = f.db.createUnit({ propertyId: f.property.id, number: "102", floor: 1, area: 50, type: "office", status: "vacant" });
  const lease = f.db.createLease({ tenantId: f.tenant.id, unitId: unit.id, contractNumber: "A-2", stage: "active", startDate: f.lease.start_date, endDate: f.lease.end_date, ratePerSqm: 100, deposit: 0, indexationPct: 0 });
  const meter = saveOperation(f.db, f.manager, "meters", null, { propertyId: f.property.id, unitId: null, name: "Общий водомер", scope: "common", resource: "water", serialNumber: "26049139", tariff: 999, initialValue: 0, responsibleId: f.worker.id, active: true });
  for (const [entityType, externalId, localId] of [["properties", "property-native", f.property.id], ["units", "unit-native-1", f.unit.id], ["units", "unit-native-2", unit.id], ["leases", "contract-native-1", f.lease.id], ["leases", "contract-native-2", lease.id], ["meters", "meter-native", meter.id]])
    saveExternalLink(f.db, { sourceId: source.id, entityType, externalId, localId, version: 1 });
  const today = new Date().toISOString().slice(0, 10);
  const period = saveReadingPeriod(f.db, f.manager, { propertyId: f.property.id, name: "Показания", startsOn: today.slice(0, 7) + "-01", endsOn: today, photoRequired: false, thresholdPercent: 50 });
  const body = { meterId: meter.id, periodId: period.id, accountId: null, photoDocumentId: null, value: 10 };
  return { source, meter, period, body, today };
}

test("A source-owned common physical meter has no account and queues native calculation without local pricing", () => {
  const f = fixture();
  try {
    const { source, meter, body } = setup(f);
    const row = submitReading(f.db, f.worker, body);
    assert.equal(row.sourceId, source.id);
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Показание сверено с прибором" });
    const message = f.db.getById("exchange_outbox", row.outboxId);
    assert.equal(message.payload.accountExternalId, null);
    assert.equal(message.payload.meterExternalId, "meter-native");
    const reading = f.db.data.resource_readings.find(item => item.meterId === meter.id);
    assert.equal(reading.amount, 0);
    assert.deepEqual(reading.allocations, []);
    assert.equal(reading.tariff, 0);
  } finally { f.cleanup(); }
});

test("Native allocation facts preserve scope and exact replay while rejecting foreign contracts and changed posting receipts", () => {
  const f = fixture();
  try {
    const { body, today, meter } = setup(f);
    const row = submitReading(f.db, f.worker, body);
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Проверено" });
    const message = f.db.getById("exchange_outbox", row.outboxId);
    const proof = { submissionId: row.id, documentId: "native-document-1", documentKind: "АР_АктСнятияПоказанийСчетчика", number: "000000017", date: today, posted: true, meterId: "meter-native", previous: 0, value: 10, registerRows: 2, allocations: [
      { contractId: "contract-native-1", unitId: "unit-native-1", coefficient: 0.6, consumption: 6, amount: 375 },
      { contractId: "contract-native-2", unitId: "unit-native-2", coefficient: 0.4, consumption: 4, amount: 250 },
    ] };
    const before = structuredClone(f.db.data.resource_readings);
    const foreign = structuredClone(proof); foreign.allocations[1].contractId = "foreign-contract";
    assert.throws(() => applyNativeReadingResult(f.db, message, foreign), error => error.code === "NATIVE_READING_PROOF_MISMATCH");
    assert.deepEqual(f.db.data.resource_readings, before);
    assert.equal(message.result, null);
    applyNativeReadingResult(f.db, message, proof);
    const reading = f.db.data.resource_readings.find(item => item.meterId === meter.id);
    assert.equal(reading.amount, 625);
    assert.deepEqual(reading.allocations.map(item => [item.coefficient, item.consumption, item.amount]), [[0.6, 6, 375], [0.4, 4, 250]]);
    applyNativeReadingResult(f.db, message, structuredClone(proof));
    assert.equal(f.db.data.resource_readings.length, 1);
    assert.equal(f.db.data.exchange_outbox.length, 1);
    const changed = structuredClone(proof); changed.allocations[0].amount = 400;
    assert.throws(() => applyNativeReadingResult(f.db, message, changed), error => error.code === "NATIVE_READING_PROOF_CONFLICT");
    assert.equal(reading.amount, 625);
  } finally { f.cleanup(); }
});

test("Reading delivery is an exact applied native ACK, never acceptance, a queued ID, or another submission's proof", () => {
  const f = fixture();
  try {
    const { body, today } = setup(f);
    const row = submitReading(f.db, f.worker, body);
    const view = () => readingsWorkspace(f.db, f.manager).submissions.find(item => item.id === row.id);
    assert.equal(view().accountingTransferredAt, null);
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Проверено" });
    const message = f.db.getById("exchange_outbox", row.outboxId);
    assert.equal(view().accountingTransferredAt, null, "Acceptance and queue creation do not confirm delivery");
    const proof = { submissionId: row.id, documentId: "native-document-1", documentKind: "АР_АктСнятияПоказанийСчетчика", number: "000000017", date: today, posted: true, meterId: "meter-native", previous: 0, value: 10, registerRows: 2, allocations: [
      { contractId: "contract-native-1", unitId: "unit-native-1", coefficient: 0.6, consumption: 6, amount: 375 },
      { contractId: "contract-native-2", unitId: "unit-native-2", coefficient: 0.4, consumption: 4, amount: 250 },
    ] };
    applyNativeReadingResult(f.db, message, proof);
    assert.equal(view().accountingTransferredAt, null, "Posting facts without an applied ACK are not delivery");
    Object.assign(message, { status: "applied", updatedAt: today + "T12:00:00.000Z" });
    const confirmed = structuredClone(message), facts = structuredClone(f.db.data.resource_readings);
    assert.equal(view().accountingTransferredAt, message.updatedAt);
    const invalid = [
      { status: "pending" }, { status: "failed" }, { result: null }, { sourceId: "foreign-source" }, { id: "foreign-message" }, { kind: "service_acts" },
      { payload: { ...confirmed.payload, submissionId: "foreign-submission" } },
      { payload: { ...confirmed.payload, value: 11 } },
      { payload: { ...confirmed.payload, previous: 1 } },
      { payload: { ...confirmed.payload, period: "2000-01" } },
      { result: { ...proof, submissionId: "foreign-submission" } },
      { result: { ...proof, meterId: "foreign-meter" } },
      { result: { ...proof, value: 11 } }, { result: { ...proof, previous: 1 } },
      { result: { ...proof, date: "2000-01-01" } }, { result: { ...proof, posted: false } },
      { result: { ...proof, registerRows: 0 } }, { updatedAt: "not-a-date" },
    ];
    for (const change of invalid) {
      Object.assign(message, structuredClone(confirmed), change);
      assert.equal(view().accountingTransferredAt, null, JSON.stringify(change));
    }
    Object.assign(message, confirmed);
    row.status = "rejected";
    assert.equal(view().accountingTransferredAt, null, "A rejected row cannot borrow a month's accepted proof");
    row.status = "accepted"; row.outboxId = null;
    assert.equal(view().accountingTransferredAt, null, "A missing queue row must not be inferred from native meter/month facts");
    assert.deepEqual(f.db.data.resource_readings, facts, "Status projection never changes native amounts or readings");
    assert.equal("result" in view(), false);
    assert.equal("payload" in view(), false);
  } finally { f.cleanup(); }
});

test("Common meters reject anchor accounts and linked individual meters require their genuine account", () => {
  const f = fixture();
  try {
    const { body, meter } = setup(f);
    assert.throws(() => submitReading(f.db, f.worker, { ...body, accountId: "anchor" }), error => error.code === "COMMON_METER_ACCOUNT_FORBIDDEN");
    Object.assign(f.db.getById("meters", meter.id), { scope: "individual", unitId: f.unit.id });
    assert.throws(() => submitReading(f.db, f.worker, body), error => error.code === "METER_ACCOUNT_REQUIRED");
    assert.equal(f.db.data.reading_submissions.length, 0);
  } finally { f.cleanup(); }
});

test("A newer confirmed native observation supplies the real baseline and a later import invalidates pending review", () => {
  const f = fixture();
  try {
    const { body, meter, today } = setup(f);
    const monthStart = new Date(today.slice(0, 7) + "-01T00:00:00Z");
    const previousMonth = new Date(monthStart.getTime() - 86400000).toISOString().slice(0, 7);
    const link = f.db.data.external_links.find(item => item.entityType === "meters" && item.localId === meter.id);
    link.sourceSnapshot = { confirmedReading: { period: previousMonth, value: 250, documentId: "posted-native-act" } };
    const pending = submitReading(f.db, f.worker, { ...body, value: 260 });
    assert.equal(pending.previous, 250);
    assert.equal(f.db.data.resource_readings.length, 0);
    link.sourceSnapshot.confirmedReading.value = 255;
    assert.throws(() => reviewReading(f.db, f.manager, pending.id, { updatedAt: pending.updatedAt, accepted: true, reason: "Проверено" }), error => error.status === 409);
    assert.equal(f.db.getById("reading_submissions", pending.id).status, "pending");
    assert.equal(f.db.data.exchange_outbox.length, 0);
    link.sourceSnapshot.confirmedReading.period = today.slice(0, 7);
    assert.equal(meterReadingBaseline(f.db, meter).value, 255);
  } finally { f.cleanup(); }
});

test("An already confirmed native month and contradictory native/site facts cannot be submitted again", () => {
  const f = fixture();
  try {
    const { body, meter, today } = setup(f);
    const period = today.slice(0, 7);
    const link = f.db.data.external_links.find(item => item.entityType === "meters" && item.localId === meter.id);
    link.sourceSnapshot = { confirmedReading: { period, value: 250, documentId: "posted-native-act" } };
    assert.throws(() => submitReading(f.db, f.worker, { ...body, value: 260 }), error => error.status === 409);
    f.db.data.resource_readings.push({ id: "accepted-site-reading", meterId: meter.id, period, value: 249 });
    assert.throws(() => meterReadingBaseline(f.db, meter), error => error.code === "READING_SOURCE_CONFLICT");
    assert.equal(f.db.data.reading_submissions.length, 0);
  } finally { f.cleanup(); }
});
