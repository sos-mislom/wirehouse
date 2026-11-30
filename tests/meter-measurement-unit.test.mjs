import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { processExchange, saveSource, saveExternalLink } from "../apps/api/src/domain/accounting.js";
import { meterIntegration } from "../apps/api/src/domain/meter-registration.js";
import { saveOperation, getOperations } from "../apps/api/src/operations.js";
import { readingsWorkspace } from "../apps/api/src/domain/readings.js";
import { encodeRow, decodeRow, tables } from "../apps/api/src/persistence/schema.js";
import { operationSchemas } from "../packages/contracts/src/requests.ts";
import { meterExchangeInput } from "../packages/contracts/src/accounting.ts";
import { meterMeasurementLabel, meterMeasurementMismatch } from "../packages/contracts/src/meter-measurements.ts";
import { operationFormDto } from "../apps/web/src/api/operation-form.ts";

const cubic = { externalId: "native-unit-113", code: "113", name: "м³" };
function setup() {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, { name: "Источник единиц", environment: "test", active: true });
  for (const [entityType, localId, externalId] of [["properties", f.property.id, "native-property"], ["units", f.unit.id, "native-room"]])
    saveExternalLink(f.db, { sourceId: source.id, entityType, localId, externalId, version: 0 });
  const item = (patch = {}) => ({ externalId: "native-meter", version: 1, propertyExternalId: "native-property", unitExternalId: "native-room", name: "Водомер", resource: "water", scope: "individual", serialNumber: "UNIT-101", initialValue: 70, tariff: 95, active: true, ...patch });
  const apply = (...items) => processExchange(f.db, source.id, { messageId: crypto.randomUUID(), environment: "test", schemaVersion: 1, kind: "meters", items }, "test");
  const link = () => f.db.data.external_links.find(x => x.sourceId === source.id && x.entityType === "meters" && x.externalId === "native-meter");
  const meter = () => f.db.getById("meters", link().localId);
  return { ...f, source, item, apply, link, meter };
}

test("Native m³ is independent of the room ID, persisted verbatim and visible in the meter read model", () => {
  const f = setup();
  try {
    const payload = f.item({ measurementUnit: cubic });
    assert.equal(f.apply(payload,
      f.item({ externalId: "native-power", resource: "electricity", measurementUnit: { externalId: "classifier-245", code: "245", name: "кВт·ч" } }),
      f.item({ externalId: "native-heat", resource: "heating", measurementUnit: { externalId: "classifier-233", code: "233", name: "Гкал" } })).status, "applied");
    assert.deepEqual(f.link().sourceSnapshot, payload);
    const stored = f.meter(), view = meterIntegration(f.db, stored);
    assert.equal(stored.unitId, f.unit.id);
    assert.notEqual(stored.unitId, cubic.externalId);
    assert.equal(Object.hasOwn(stored, "measurementUnit"), false);
    assert.deepEqual(view.measurementUnit, cubic);
    assert.equal(view.measurementUnitStatus, "verified");
    assert.equal(meterMeasurementLabel(view.measurementUnit), "м³");
    assert.deepEqual(readingsWorkspace(f.db, f.manager).meters.find(x => x.id === stored.id).measurementUnit, cubic);
    assert.deepEqual(getOperations(f.db, f.manager).meters.find(x => x.id === stored.id).measurementUnit, cubic);
    const editable = operationFormDto("meters", view);
    assert.equal(Object.hasOwn(editable, "measurementUnit"), false);
    assert.equal(Object.hasOwn(editable, "measurementUnitStatus"), false);
    assert.equal(operationSchemas.meters.safeParse(editable).success, true);
    assert.equal(f.db.data.meters.every(row => meterIntegration(f.db, row).measurementUnitStatus === "verified"), true);
    const encoded = encodeRow("external_links", f.link());
    const sqlRow = Object.fromEntries(tables.external_links.columns.map((c, i) =>
      [c.sql, c.type === "jsonb" && encoded[i] !== null ? JSON.parse(encoded[i]) : encoded[i]]));
    assert.deepEqual(decodeRow("external_links", sqlRow).sourceSnapshot, payload);
    // The ordinary SQL meter encoder still accepts exactly the existing columns.
    assert.doesNotThrow(() => encodeRow("meters", stored));
  } finally { f.cleanup(); }
});

test("A known wrong unit rolls back preceding packet mutations, mappings, money and outgoing commands", () => {
  const f = setup();
  try {
    assert.equal(f.apply(f.item({ measurementUnit: cubic })).status, "applied");
    const collections = Object.keys(f.db.data).filter(k => k !== "exchange_inbox");
    const before = Object.fromEntries(collections.map(k => [k, structuredClone(f.db.data[k])]));
    const result = f.apply(f.item({ version: 2, name: "Не должно сохраниться", measurementUnit: cubic }),
      f.item({ externalId: "bad-new-meter", measurementUnit: { ...cubic, code: "245", name: "кВт·ч" } }));
    assert.equal(result.status, "failed");
    assert.match(result.error, /Единица измерения из 1С не соответствует ресурсу/);
    for (const k of collections) assert.deepEqual(f.db.data[k], before[k], k);
    const failed = f.db.data.exchange_inbox.find(x => x.messageId === result.messageId);
    assert.equal(failed.status, "failed");
    assert.equal(failed.sourceId, f.source.id);
    assert.equal(failed.attempts, 1);
    assert.equal(failed.error, result.error);
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "verified");
  } finally { f.cleanup(); }
});

test("Legacy omission, explicit null and unknown codes never invent a native physical unit", () => {
  const f = setup();
  try {
    assert.equal(f.apply(f.item()).status, "applied");
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "legacy");
    assert.equal(meterMeasurementLabel(meterIntegration(f.db, f.meter()).measurementUnit), "Не указана в 1С");
    assert.equal(f.apply(f.item({ version: 2, measurementUnit: cubic })).status, "applied");
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "verified");
    assert.equal(f.apply(f.item({ version: 3 })).status, "applied");
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnit, null);
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "legacy");
    assert.equal(f.apply(f.item({ version: 4, measurementUnit: null })).status, "applied");
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "unknown");
    const other = { externalId: "custom-native-unit", code: "custom", name: "Единица источника" };
    assert.equal(f.apply(f.item({ version: 5, measurementUnit: other })).status, "applied");
    assert.deepEqual(meterIntegration(f.db, f.meter()).measurementUnit, other);
    assert.equal(meterIntegration(f.db, f.meter()).measurementUnitStatus, "unknown");
    assert.equal(meterMeasurementLabel(other), other.name);
    assert.equal(meterMeasurementLabel({ ...cubic, name: "" }), "м³");
    assert.equal(meterMeasurementLabel({ ...other, name: "" }), "Не указана в 1С");
    assert.equal(meterMeasurementMismatch("water", { ...other, code: "constructor" }), false);
  } finally { f.cleanup(); }
});

test("Only the unique active current master supplies a unit, never a foreign reference or obsolete snapshot", () => {
  const f = setup();
  try {
    assert.equal(f.apply(f.item({ measurementUnit: cubic })).status, "applied");
    const master = f.link(), meter = f.meter();
    const foreign = saveSource(f.db, f.admin, null, { name: "Другой источник", environment: "test", active: true });
    const ref = { ...structuredClone(master), id: crypto.randomUUID(), sourceId: foreign.id, syncMode: "reference", sourceSnapshot: { ...f.item(), measurementUnit: { ...cubic, code: "245", name: "кВт·ч" } } };
    f.db.data.external_links.push(ref);
    assert.deepEqual(meterIntegration(f.db, meter).measurementUnit, cubic);
    ref.syncMode = "master";
    assert.equal(meterIntegration(f.db, meter).measurementUnit, null);
    master.syncMode = "reference";
    assert.equal(meterIntegration(f.db, meter).measurementUnit, null);
    master.syncMode = "master"; ref.syncMode = "reference";
    const sourceRow = f.db.getById("accounting_sources", f.source.id);
    for (const mutate of [() => { sourceRow.active = false; }, () => { master.sourceDeleted = true; },
      () => { master.payloadHash = "0".repeat(64); },
      () => { master.sourceSnapshot.version++; }, () => { master.sourceSnapshot.propertyExternalId = "foreign-property"; }]) {
      const oldSource = sourceRow.active, old = structuredClone(master);
      mutate(); assert.equal(meterIntegration(f.db, meter).measurementUnit, null);
      sourceRow.active = oldSource; Object.assign(master, old);
    }
  } finally { f.cleanup(); }
});

test("The machine contract is optional and strict; a local meter write cannot forge source unit facts", () => {
  const f = setup();
  try {
    for (const resource of ["water", "electricity", "heating"]) {
      for (const [code, expected] of [["113", "water"], ["245", "electricity"], ["233", "heating"]])
        assert.equal(meterMeasurementMismatch(resource, { ...cubic, code }), expected !== resource);
    }
    assert.equal(meterExchangeInput.safeParse(f.item()).success, true);
    for (const unit of ["м³", {}, { ...cubic, roomId: f.unit.id }, { ...cubic, code: 113 }])
      assert.equal(meterExchangeInput.safeParse(f.item({ measurementUnit: unit })).success, false);
    const local = { propertyId: f.property.id, unitId: f.unit.id, name: "Локальный водомер", resource: "water", tariff: 1, initialValue: 0, active: true, measurementUnit: cubic };
    assert.equal(operationSchemas.meters.safeParse(local).success, false);
    // The public strict route DTO refuses the key; the reused domain function
    // also never copies an extra input key into storage or source authority.
    const result = saveOperation(f.db, f.manager, "meters", null, local);
    assert.equal(Object.hasOwn(f.db.getById("meters", result.id), "measurementUnit"), false);
    assert.equal(result.measurementUnit, null);
    assert.equal(f.db.data.external_links.filter(x => x.entityType === "meters").length, 0);
  } finally { f.cleanup(); }
});
