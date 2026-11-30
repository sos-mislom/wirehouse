import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { processExchange, saveSource, saveExternalLink } from "../apps/api/src/domain/accounting.js";
import { createNormalizersService } from "../apps/api/src/services/normalizers.js";
import { leaseContractType } from "../apps/api/src/domain/lease-contract-type.js";
import { leaseExchangeInput } from "../packages/contracts/src/accounting.ts";
import { leaseCreate } from "../packages/contracts/src/requests.ts";
import { leaseContractTypeLabel } from "../packages/contracts/src/lease-contract-type.ts";
import { encodeRow, decodeRow, tables } from "../apps/api/src/persistence/schema.js";

const customer = { code: "СПокупателем", name: "С покупателем", refType: "EnumRef.ВидыДоговоровКонтрагентов" };
function setup() {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, { name: "Учёт договоров", environment: "test", active: true });
  for (const [entityType, localId, externalId] of [["tenants", f.tenant.id, "party"], ["units", f.unit.id, "room"], ["leases", f.lease.id, "contract"]])
    saveExternalLink(f.db, { sourceId: source.id, entityType, localId, externalId, version: 0 });
  const item = (patch = {}) => ({ externalId: "contract", version: 1, tenantExternalId: "party", unitExternalId: "room",
    contractNumber: f.lease.contract_number, startDate: f.lease.start_date, endDate: f.lease.end_date,
    stage: f.lease.stage, ratePerSqm: f.lease.rate_per_sqm, deposit: f.lease.deposit, indexationPct: f.lease.indexation_pct, ...patch });
  const apply = (patch = {}) => processExchange(f.db, source.id, { messageId: crypto.randomUUID(), environment: "test", schemaVersion: 1, kind: "leases", items: [item(patch)] }, "test");
  const link = () => f.db.data.external_links.find(row => row.sourceId === source.id && row.entityType === "leases");
  const view = () => createNormalizersService({ db: f.db }).normalizeLease(f.db.getById("leases", f.lease.id));
  return { ...f, source, item, apply, link, view };
}

test("Native enum survives the existing snapshot SQL codec and read model without classifying it as rental", () => {
  const f = setup();
  try {
    const original = structuredClone(f.lease);
    assert.equal(f.apply({ contractType: customer }).status, "applied");
    assert.deepEqual(f.view().contractType, customer);
    assert.equal(leaseContractTypeLabel(f.view().contractType), "С покупателем");
    assert.deepEqual(f.link().sourceSnapshot, f.item({ contractType: customer }));
    assert.equal(Object.hasOwn(f.db.getById("leases", f.lease.id), "contractType"), false);
    for (const key of ["tenant_id", "unit_id", "contract_number", "start_date", "end_date", "stage", "rate_per_sqm", "deposit", "indexation_pct"])
      assert.deepEqual(f.db.getById("leases", f.lease.id)[key], original[key], key);
    const encoded = encodeRow("external_links", f.link()), sql = Object.fromEntries(tables.external_links.columns.map((c, i) =>
      [c.sql, c.type === "jsonb" && encoded[i] !== null ? JSON.parse(encoded[i]) : encoded[i]]));
    assert.deepEqual(decodeRow("external_links", sql).sourceSnapshot.contractType, customer);
  } finally { f.cleanup(); }
});

test("Legacy omission and explicit null erase the old type projection without guessing from the contract number", () => {
  const f = setup();
  try {
    assert.equal(f.apply().status, "applied");
    assert.equal(f.view().contractType, null);
    assert.equal(leaseContractTypeLabel(f.view().contractType), "Не передан");
    assert.equal(f.apply({ version: 2, contractType: customer }).status, "applied");
    assert.deepEqual(f.view().contractType, customer);
    for (const patch of [{ version: 3 }, { version: 4, contractType: null }]) {
      assert.equal(f.apply(patch).status, "applied");
      assert.equal(f.view().contractType, null);
    }
  } finally { f.cleanup(); }
});

test("Only a unique active master with an exact current accepted snapshot and same source parents supplies the enum", () => {
  const mutations = [f => { f.db.getById("accounting_sources", f.source.id).active = false; }, f => { f.link().sourceDeleted = true; },
    f => { f.link().payloadHash = "0".repeat(64); }, f => { f.link().sourceSnapshot.version++; },
    f => { f.link().sourceSnapshot.externalId = "another"; }, f => { f.db.data.external_links.find(row => row.entityType === "units").sourceId = "foreign"; },
    f => { f.link().syncMode = "reference"; },
    f => { f.db.data.external_links.push({ ...structuredClone(f.link()), id: crypto.randomUUID(), sourceId: "other" }); }];
  for (const mutate of mutations) {
    const f = setup();
    try { f.apply({ contractType: customer }); mutate(f); assert.equal(leaseContractType(f.db, f.lease), null); }
    finally { f.cleanup(); }
  }
});

test("Independent sources preserve their own enum; reference packets and local lease writes cannot forge it", () => {
  const f = setup();
  try {
    f.apply({ contractType: customer });
    const second = saveSource(f.db, f.admin, null, { name: "Второй учёт", environment: "test", active: true });
    for (const [entityType, localId, externalId] of [["tenants", f.tenant.id, "party2"], ["units", f.otherUnit.id, "room2"], ["leases", f.otherLease.id, "contract2"]])
      saveExternalLink(f.db, { sourceId: second.id, entityType, localId, externalId, version: 0, syncMode: entityType === "tenants" ? "reference" : "master" });
    const supplier = { ...customer, code: "СПоставщиком", name: "С поставщиком" };
    assert.equal(processExchange(f.db, second.id, { messageId: crypto.randomUUID(), environment: "test", schemaVersion: 1, kind: "leases", items: [f.item({ externalId: "contract2", tenantExternalId: "party2", unitExternalId: "room2", contractNumber: f.otherLease.contract_number, contractType: supplier })] }, "test").status, "applied");
    assert.deepEqual(leaseContractType(f.db, f.otherLease), supplier);
    assert.deepEqual(f.view().contractType, customer);
    const local = { tenantId: f.tenant.id, unitId: f.unit.id, contractNumber: "Локальный договор аренды", stage: "active", startDate: f.lease.start_date, endDate: f.lease.end_date, ratePerSqm: 1, contractType: supplier };
    assert.equal(leaseCreate.safeParse(local).success, false);
    f.db.updateLease(f.lease.id, { contractType: supplier });
    assert.deepEqual(f.view().contractType, customer);
    assert.equal(Object.hasOwn(f.db.getById("leases", f.lease.id), "contractType"), false);
  } finally { f.cleanup(); }
});

test("Machine type fields are strict, nullable and optional; arbitrary names never change their meaning", () => {
  const f = setup();
  try {
    for (const contractType of [null, customer, { ...customer, code: "CustomNativeValue", name: "Прочее" }])
      assert.equal(leaseExchangeInput.safeParse(f.item({ contractType })).success, true);
    for (const contractType of ["Аренда", {}, { ...customer, name: "" }, { ...customer, refType: "CatalogRef.ВидыДоговоров" }, { ...customer, guessed: true }])
      assert.equal(leaseExchangeInput.safeParse(f.item({ contractType })).success, false);
  } finally { f.cleanup(); }
});
