import test from "node:test";
import assert from "node:assert/strict";
import { createRentalDataset } from "../scripts/rental-demo/catalog.mjs";
import { uuidV5, contentHash } from "../scripts/rental-demo/identity.mjs";
import {
  nativeIdentityIndex,
  resolveImportedIdentities,
  secondSourcePartyBindings,
} from "../scripts/rental-demo/crm-identity.mjs";
import {
  bootstrapCrm,
  verifyQaDatabase,
} from "../scripts/rental-demo/seed-crm.mjs";
import { WarehouseDatabase } from "../apps/api/src/database.js";

function receiptFixture() {
  const dataset = createRentalDataset(),
    r = dataset.records;
  const keys = [
    ...r.organizations.map((o) => `organization/${o.key}`),
    ...r.properties.map((o) => `property/${o.key}`),
    ...r.units.map((o) => `unit/${o.key}`),
    ...r.tenants.map((o) => `counterparty/${o.key}`),
    ...r.leases
      .filter((o) => o.accountingMaster === "one_c")
      .map((o) => `contract/${o.key}`),
    ...r.meters.map((o) => `meter/${o.key}`),
  ];
  const plan = {
    namespace: dataset.namespace,
    rows: keys.map((key) => ({
      key,
      logicalId: uuidV5(dataset.namespace, `native/${key}`),
      fields: {},
    })),
    meterMappings: r.meters
      .filter((m) => m.accountId && m.resource === "water")
      .map((meter) => ({ meter })),
  };
  const checkpoint = {
    namespace: dataset.namespace,
    baseIdentityHash: "f".repeat(64),
    entries: Object.fromEntries(
      plan.rows.map((row) => [
        row.key,
        {
          status: "created",
          nativeId: row.logicalId,
          definitionHash: contentHash(row),
        },
      ]),
    ),
  };
  const index = nativeIdentityIndex(dataset, plan, checkpoint);
  const sources = index.sources.map((source) => ({
    sourceLogicalId: source.logicalId,
    sourceId: uuidV5(dataset.namespace, `crm/source/${source.logicalId}`),
    organizationNativeId: source.organizationNativeId,
    baseIdentityHash: index.baseIdentityHash,
  }));
  const state = {
    accounting_sources: sources.map((source) => ({
      id: source.sourceId,
      environment: "test",
    })),
    external_links: [],
  };
  for (const entity of index.entities) {
    const id = uuidV5(
      dataset.namespace,
      `crm/${entity.collection}/${entity.logicalId}`,
    );
    (state[entity.collection] ??= []).push({ id });
    state.external_links.push({
      id: uuidV5(
        dataset.namespace,
        `link/${entity.sourceLogicalId}/${entity.nativeId}`,
      ),
      sourceId: sources.find(
        (source) => source.sourceLogicalId === entity.sourceLogicalId,
      ).sourceId,
      entityType: entity.collection,
      externalId: entity.nativeId,
      localId: id,
    });
  }
  return { dataset, plan, checkpoint, index, sources, state };
}

test("Native CRM hydration requires exact verified source/base/GUID identities", () => {
  const f = receiptFixture();
  const result = resolveImportedIdentities(f.index, f.state, f.sources);
  assert.ok(Object.keys(result.mapping).length > 60);
  assert.equal(result.missing.length, 0);
  const changed = structuredClone(f.sources);
  changed[0].baseIdentityHash = "e".repeat(64);
  assert.throws(
    () => resolveImportedIdentities(f.index, f.state, changed),
    /SOURCE_NATIVE_IDENTITY_MISMATCH/,
  );
  const wrong = structuredClone(f.checkpoint);
  wrong.entries[Object.keys(wrong.entries)[0]].definitionHash = "changed";
  assert.throws(
    () => nativeIdentityIndex(f.dataset, f.plan, wrong),
    /VERIFIED_NATIVE_RECEIPT_REQUIRED/,
  );
  f.state.external_links.shift();
  assert.throws(
    () => resolveImportedIdentities(f.index, f.state, f.sources),
    /NATIVE_IMPORT_NOT_COMPLETE/,
  );
});

test("Shared-party reference binding never merges by INN/name or splits a native GUID", () => {
  const f = receiptFixture();
  const shared = f.index.entities.find(
    (item) =>
      item.collection === "tenants" &&
      item.sourceLogicalId === f.index.sources[1].logicalId &&
      f.index.entities.some(
        (other) =>
          other.collection === "tenants" &&
          other.sourceLogicalId === f.index.sources[0].logicalId &&
          other.nativeId === item.nativeId,
      ),
  );
  assert.ok(shared);
  const link = f.state.external_links.find(
    (item) =>
      item.sourceId === f.sources[1].sourceId &&
      item.entityType === "tenants" &&
      item.externalId === shared.nativeId,
  );
  f.state.external_links.splice(f.state.external_links.indexOf(link), 1);
  const bindings = secondSourcePartyBindings(f.index, f.state, f.sources);
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].localId, link.localId);
  assert.equal(bindings[0].syncMode, "reference");
  f.state.tenants.push({ id: "wrong-party" });
  f.state.external_links.push({ ...link, localId: "wrong-party" });
  assert.throws(
    () => secondSourcePartyBindings(f.index, f.state, f.sources),
    /SHARED_NATIVE_PARTY_SPLIT/,
  );
});

test("QA bootstrap uses normal random identities, durable credentials and preserves a repeat", async () => {
  const f = receiptFixture(),
    db = new WarehouseDatabase();
  let persisted;
  const first = await bootstrapCrm(
    db,
    f.dataset,
    f.index,
    null,
    async (value) => {
      persisted = structuredClone(value);
    },
  );
  assert.equal(db.data.users.length, 1);
  assert.equal(db.data.accounting_sources.length, 2);
  assert.equal(first.admin.id, persisted.admin.id);
  assert.ok(
    first.sources.every((source) => source.sourceId !== source.sourceLogicalId),
  );
  assert.equal(first.externalDelivery, false);
  const hashes = db.data.accounting_sources.map((source) => source.tokenHash);
  const again = await bootstrapCrm(
    db,
    f.dataset,
    f.index,
    persisted,
    async () => {
      throw Error("must not rewrite credentials");
    },
  );
  assert.equal(again.preserved, true);
  assert.deepEqual(
    db.data.accounting_sources.map((source) => source.tokenHash),
    hashes,
  );
  assert.equal(db.data.users.length, 1);
  assert.equal(db.data.notification_events.length, 0);
  assert.throws(
    () =>
      verifyQaDatabase({
        databaseUrl: "postgres://a:b@127.0.0.1:5598/wirehouse",
        expectedDatabaseName: "wirehouse",
      }),
    /EXPLICIT_NEW_RENTAL_QA_DATABASE_REQUIRED/,
  );
  assert.equal(
    verifyQaDatabase({
      databaseUrl:
        "postgres://a:b@127.0.0.1:5598/wirehouse_rental_20261129_ab12",
      expectedDatabaseName: "wirehouse_rental_20261129_ab12",
    }),
    "wirehouse_rental_20261129_ab12",
  );
});
