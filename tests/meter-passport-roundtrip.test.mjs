import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { saveOperation } from "../apps/api/src/operations.js";
import { saveSource, saveAccount, saveExternalLink, processExchange } from "../apps/api/src/domain/accounting.js";
import { saveReadingPeriod, submitReading, reviewReading } from "../apps/api/src/domain/readings.js";
import { meterSpecification } from "../apps/api/src/domain/meter-specifications.js";

function setup(patch = {}) {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, { name: "Учёт приборов", environment: "test", active: true });
  for (const [entityType, localId, externalId] of [
    ["properties", f.property.id, "native-property"],
    ["units", f.unit.id, "native-unit"],
  ]) saveExternalLink(f.db, { sourceId: source.id, entityType, localId, externalId, version: 0 });
  const today = new Date().toISOString().slice(0, 10);
  const period = saveReadingPeriod(f.db, f.manager, { propertyId: f.property.id, name: "Текущий месяц", startsOn: today.slice(0, 7) + "-01", endsOn: today, photoRequired: false, thresholdPercent: 50 });
  const body = {
    propertyId: f.property.id, unitId: f.unit.id, name: "Водомер помещения 101",
    scope: "individual", resource: "water", serialNumber: "PASSPORT-101", tariff: 50,
    initialValue: 100, coefficient: 2, digits: 6, decimalPlaces: 3,
    commissionedOn: period.startsOn, responsibleId: f.worker.id, active: true, ...patch,
  };
  const meter = saveOperation(f.db, f.manager, "meters", null, body);
  const bind = () => saveExternalLink(f.db, { sourceId: source.id, entityType: "meters", localId: meter.id, externalId: "native-meter", version: 0 });
  const packet = (patch = {}) => ({
    messageId: crypto.randomUUID(), environment: "test", schemaVersion: 1, kind: "meters",
    items: [{ externalId: "native-meter", version: 1, propertyExternalId: "native-property", unitExternalId: "native-unit", name: meter.name, resource: "water", scope: "individual", serialNumber: meter.serialNumber, initialValue: 100, tariff: 95, active: true, ...patch }],
  });
  const apply = (message, sourceId = source.id) => processExchange(f.db, sourceId, message, "test");
  return { ...f, source, period, meter, body, bind, packet, apply };
}

test("A native catalog roundtrip preserves omitted passport fields and pending engineer review remains valid", () => {
  const f = setup({ coefficient: 1, maxConsumption: 0.5 });
  try {
    f.bind();
    const account = saveAccount(f.db, null, { sourceId: f.source.id, externalId: "native-account", leaseId: f.lease.id, number: "ЛС-101", validFrom: f.lease.start_date, validTo: null, status: "active" });
    const row = submitReading(f.db, f.manager, { meterId: f.meter.id, periodId: f.period.id, accountId: account.id, photoDocumentId: null, value: 101.125 });
    const spec = structuredClone(row.meterSpecification);
    // The actual rental producer supplies coefficient/precision, while its
    // older ABI omits commissioning date, digits and the local threshold.
    const message = f.packet({ coefficient: 1, decimalPlaces: 3 });
    const imported = f.apply(message);
    assert.equal(imported.status, "applied");
    assert.deepEqual(imported.result, { created: 0, updated: 1, skipped: 0 });
    const current = f.db.getById("meters", f.meter.id);
    assert.deepEqual(meterSpecification(current), spec);
    assert.equal(current.tariff, 95);
    assert.equal(current.responsibleId, f.worker.id);
    const sourceLink = f.db.data.external_links.find(x => x.entityType === "meters" && x.localId === current.id);
    assert.equal(sourceLink.sourceSnapshot.commissionedOn, undefined);
    assert.equal(sourceLink.sourceSnapshot.digits, undefined);
    assert.equal(Object.hasOwn(sourceLink.sourceSnapshot, "maxConsumption"), false);
    assert.deepEqual(sourceLink.sourceSnapshot, message.items[0]);
    assert.equal(sourceLink.sourceId, f.source.id);
    assert.equal(f.apply(message).duplicate, true);
    const accepted = reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Паспорт и показание проверены" });
    assert.equal(accepted.status, "accepted");
    assert.equal(accepted.reviewedBy, f.manager.id);
    assert.deepEqual(accepted.meterSpecification, spec);
    assert.equal(f.db.data.resource_readings.filter(x => x.meterId === current.id).length, 1);
    assert.equal(f.db.getById("exchange_outbox", accepted.outboxId).kind, "readings");
    assert.equal(accepted.anomaly, true);
    assert.equal(f.db.getById("meters", current.id).maxConsumption, 0.5);
    saveOperation(f.db, f.manager, "meters", current.id, { ...f.body, maxConsumption: null });
    assert.equal(f.db.getById("meters", current.id).maxConsumption, null);
    assert.equal(f.apply(f.packet({ version: 2, coefficient: 1, decimalPlaces: 3 })).status, "applied");
    assert.equal(f.db.getById("meters", current.id).maxConsumption, null);
  } finally { f.cleanup(); }
});

test("Explicit native passport values and null are honored without rewriting accepted facts or money", () => {
  const f = setup();
  try {
    const row = submitReading(f.db, f.manager, { meterId: f.meter.id, periodId: f.period.id, accountId: null, photoDocumentId: null, value: 110.125 });
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Проверено" });
    const history = structuredClone(f.db.data.resource_readings);
    const accepted = structuredClone(f.db.getById("reading_submissions", row.id));
    f.bind();
    assert.equal(f.apply(f.packet()).status, "applied");
    assert.deepEqual(meterSpecification(f.db.getById("meters", f.meter.id)), accepted.meterSpecification);
    const message = f.packet({ version: 2, commissionedOn: null, coefficient: 3, digits: 4, decimalPlaces: 1 });
    assert.equal(f.apply(message).status, "applied");
    assert.deepEqual(meterSpecification(f.db.getById("meters", f.meter.id)), { commissionedOn: null, coefficient: 3, digits: 4, decimalPlaces: 1, maxConsumption: null });
    // Accepted facts retain their own historical specification; current rules
    // are not retroactively imposed on old values or financial amounts.
    assert.deepEqual(f.db.data.resource_readings, history);
    assert.deepEqual(f.db.getById("reading_submissions", row.id), accepted);
    const meterBefore = structuredClone(f.db.getById("meters", f.meter.id));
    const conflict = f.apply({ ...message, messageId: crypto.randomUUID(), items: [{ ...message.items[0], digits: 5 }] });
    assert.equal(conflict.status, "failed");
    assert.match(conflict.error, /Та же версия справочника/);
    assert.deepEqual(f.db.getById("meters", f.meter.id), meterBefore);
    assert.deepEqual(f.db.data.resource_readings, history);
  } finally { f.cleanup(); }
});

test("Explicit dates and initial-value limits keep ordinary validation and rollback", () => {
  const f = setup();
  try {
    const row = submitReading(f.db, f.manager, { meterId: f.meter.id, periodId: f.period.id, accountId: null, photoDocumentId: null, value: 110.125 });
    reviewReading(f.db, f.manager, row.id, { updatedAt: row.updatedAt, accepted: true, reason: "Проверено" });
    f.bind();
    const before = structuredClone(f.db.getById("meters", f.meter.id));
    const history = structuredClone(f.db.data.resource_readings);
    const nextMonth = new Date(f.period.startsOn + "T00:00:00Z");
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    for (const patch of [
      { commissionedOn: nextMonth.toISOString().slice(0, 10) },
      { digits: 2 },
      { initialValue: 99 },
      { digits: null },
    ]) {
      assert.equal(f.apply(f.packet(patch)).status, "failed");
      assert.deepEqual(f.db.getById("meters", f.meter.id), before);
      assert.deepEqual(f.db.data.resource_readings, history);
    }
    const date = f.period.startsOn.slice(0, 8) + "01";
    assert.equal(f.apply(f.packet({ commissionedOn: date, digits: 7 })).status, "applied");
    assert.equal(f.db.getById("meters", f.meter.id).commissionedOn, date);
    assert.equal(f.db.getById("meters", f.meter.id).digits, 7);
  } finally { f.cleanup(); }
});

test("Legacy new catalogs retain defaults and a foreign source cannot borrow the meter mapping", () => {
  const f = setup();
  try {
    const created = f.apply(f.packet({ externalId: "new-native-meter", name: "Новый нативный прибор" }));
    assert.equal(created.status, "applied");
    const link = f.db.data.external_links.find(x => x.sourceId === f.source.id && x.externalId === "new-native-meter");
    const imported = f.db.getById("meters", link.localId);
    assert.deepEqual(meterSpecification(imported), { coefficient: 1, digits: 12, decimalPlaces: 10, commissionedOn: null, maxConsumption: null });
    f.bind();
    const other = saveSource(f.db, f.admin, null, { name: "Другой источник", environment: "test", active: true });
    const before = structuredClone(f.db.getById("meters", f.meter.id));
    const result = f.apply(f.packet(), other.id);
    assert.equal(result.status, "failed");
    assert.match(result.error, /Не сопоставлена запись properties/);
    assert.deepEqual(f.db.getById("meters", f.meter.id), before);
    assert.equal(f.db.data.external_links.filter(x => x.entityType === "meters" && x.localId === f.meter.id).length, 1);
  } finally { f.cleanup(); }
});
