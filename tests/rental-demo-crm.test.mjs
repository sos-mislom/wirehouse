import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { createRentalDataset } from "../scripts/rental-demo/catalog.mjs";
import { uuidV5, contentHash } from "../scripts/rental-demo/identity.mjs";
import {
  nativeIdentityIndex,
  resolveImportedIdentities,
  secondSourcePartyBindings,
  withUtilityIdentities,
  mergeUtilityProfiles,
} from "../scripts/rental-demo/crm-identity.mjs";
import {
  bootstrapCrm,
  verifyQaDatabase,
} from "../scripts/rental-demo/seed-crm.mjs";
import { WarehouseDatabase } from "../apps/api/src/database.js";
import {
  processExchange,
  saveExternalLink,
} from "../apps/api/src/domain/accounting.js";
import {
  hydrateCrm,
  createPrivatePersonInputs,
} from "../scripts/rental-demo/hydrate-crm.mjs";
import { attachCrmDocuments } from "../scripts/rental-demo/attach-crm-documents.mjs";
import { initializeTicketConditions } from "../scripts/rental-demo/initial-workflow.mjs";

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

test("Utility identity/profile additions require complete receipts and the same source account/unit", () => {
  const f = receiptFixture();
  const meter = f.dataset.records.meters.find(
    (meter) => meter.resource === "electricity" && meter.accountId,
  );
  const property = f.index.entities.find(
    (item) =>
      item.collection === "properties" && item.logicalId === meter.propertyId,
  );
  const nativeReference = {
    logicalId: f.plan.rows.find((row) => row.key === `meter/${meter.key}`)
      .logicalId,
  };
  const row = {
    key: "utility/agreement",
    logicalId: uuidV5(f.index.namespace, "utility-agreement"),
    fields: {},
  };
  const plan = {
    namespace: f.index.namespace,
    baseIdentityHash: f.index.baseIdentityHash,
    parentPlanHash: contentHash(f.plan),
    parentAliases: Object.fromEntries(
      f.plan.rows.map((row) => [row.logicalId, row.logicalId]),
    ),
    rows: [row],
    meterMappings: [
      { sourceLogicalId: property.sourceLogicalId, meter, nativeReference },
    ],
    additionalFictionalMeters: [],
  };
  const checkpoint = {
    namespace: f.index.namespace,
    baseIdentityHash: f.index.baseIdentityHash,
    entries: {
      [row.key]: {
        status: "created",
        definitionHash: contentHash(row),
        nativeId: row.logicalId,
      },
    },
  };
  const extended = withUtilityIdentities(f.index, plan, checkpoint, f.plan);
  assert.ok(
    extended.entities.some(
      (item) => item.collection === "meters" && item.logicalId === meter.id,
    ),
  );
  assert.ok(!extended.unconnectedMeters.includes(meter.id));
  assert.ok(
    f.index.unconnectedMeters.includes(meter.id),
    "Pure extension must not mutate the water index",
  );
  checkpoint.entries[row.key].status = "write_outcome_unknown";
  assert.throws(
    () => withUtilityIdentities(f.index, plan, checkpoint, f.plan),
    /VERIFIED_COMPLETE_UTILITY_RECEIPT_REQUIRED/,
  );
  const account = f.dataset.records.accounts.find(
    (account) => account.id === meter.accountId,
  );
  const lease = f.index.entities.find(
    (item) =>
      item.collection === "leases" && item.logicalId === account.leaseId,
  );
  const unit = f.index.entities.find(
    (item) => item.collection === "units" && item.logicalId === meter.unitId,
  );
  const core = {
    configured: false,
    queueStarted: false,
    profiles: [
      {
        sourceLogicalId: property.sourceLogicalId,
        mapping: {
          profile: {
            properties: [{ externalId: property.nativeId }],
            units: [
              {
                externalId: unit.nativeId,
                propertyExternalId: property.nativeId,
              },
            ],
            leases: [
              { externalId: lease.nativeId, unitExternalId: unit.nativeId },
            ],
            meters: [],
          },
          accounts: [
            { externalId: account.externalId, leaseExternalId: lease.nativeId },
          ],
          meters: [],
        },
      },
    ],
  };
  const additions = {
    configured: false,
    queueStarted: false,
    meters: [
      {
        sourceLogicalId: property.sourceLogicalId,
        logicalId: meter.id,
        externalId: nativeReference.logicalId,
        propertyExternalId: property.nativeId,
        unitExternalId: unit.nativeId,
        accountExternalId: account.externalId,
        serviceId: row.logicalId,
        resource: "electricity",
        scope: "individual",
        initialValue: 18050,
        active: true,
      },
    ],
  };
  const merged = mergeUtilityProfiles(core, additions);
  assert.equal(merged.profiles[0].mapping.profile.meters.length, 1);
  assert.equal(
    mergeUtilityProfiles(merged, additions).profiles[0].mapping.meters.length,
    1,
  );
  assert.equal(core.profiles[0].mapping.profile.meters.length, 0);
  additions.meters[0].accountExternalId = "foreign-account";
  assert.throws(
    () => mergeUtilityProfiles(core, additions),
    /UTILITY_PROFILE_CONTEXT_MISMATCH/,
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

test("Post-import local hydration uses normal domain paths, preserves work and cannot fabricate native finance", async (t) => {
  const f = receiptFixture(),
    db = new WarehouseDatabase(),
    r = f.dataset.records;
  const bootstrap = await bootstrapCrm(
    db,
    f.dataset,
    f.index,
    null,
    async () => {},
  );
  const nativeId = (collection, id) =>
    f.index.entities.find(
      (item) => item.collection === collection && item.logicalId === id,
    ).nativeId;
  for (const [sourceIndex, source] of bootstrap.sources.entries()) {
    const expected = f.index.sources[sourceIndex];
    const properties = r.properties.filter(
      (property) => property.organizationId === expected.organizationId,
    );
    const propertyIds = new Set(properties.map((property) => property.id));
    const send = (kind, items) => {
      const event = processExchange(
        db,
        source.sourceId,
        {
          messageId: crypto.randomUUID(),
          environment: "test",
          schemaVersion: 1,
          kind,
          items,
        },
        "test",
      );
      assert.equal(event.status, "applied", event.error);
    };
    send(
      "properties",
      properties.map((p) => ({
        externalId: nativeId("properties", p.id),
        version: 1,
        name: p.name,
        address: p.address,
        totalArea: p.totalArea,
        rentableArea: p.rentableArea,
        warehouseClass: p.warehouseClass,
      })),
    );
    send(
      "units",
      r.units
        .filter((unit) => propertyIds.has(unit.propertyId))
        .map((unit) => ({
          externalId: nativeId("units", unit.id),
          version: 1,
          propertyExternalId: nativeId("properties", unit.propertyId),
          number: unit.number,
          floor: unit.floor,
          area: unit.area,
          type: unit.type,
          building: r.buildings.find(
            (building) => building.id === unit.buildingId,
          ).name,
          entrance: r.entrances.find(
            (entrance) => entrance.id === unit.entranceId,
          ).name,
        })),
    );
    if (sourceIndex)
      for (const binding of secondSourcePartyBindings(
        f.index,
        db.data,
        bootstrap.sources,
      ))
        saveExternalLink(db, binding);
    const parties = f.index.entities.filter(
      (item) =>
        item.collection === "tenants" &&
        item.sourceLogicalId === expected.logicalId,
    );
    send(
      "tenants",
      parties.map((item) => {
        const party = r.tenants.find((tenant) => tenant.id === item.logicalId);
        return {
          externalId: item.nativeId,
          version: 1,
          name: party.name,
          inn: party.inn,
          contactName: "",
          phone: "",
          email: "",
        };
      }),
    );
    send(
      "leases",
      r.leases
        .filter(
          (lease) =>
            lease.accountingMaster === "one_c" &&
            propertyIds.has(lease.propertyId),
        )
        .map((lease) => ({
          externalId: nativeId("leases", lease.id),
          version: 1,
          tenantExternalId: nativeId("tenants", lease.tenantId),
          unitExternalId: nativeId("units", lease.unitId),
          contractNumber: lease.contractNumber,
          startDate: lease.startDate,
          endDate: lease.endDate,
          stage: lease.stage,
          ratePerSqm: lease.ratePerSqmMinor / 100,
          deposit: lease.depositMinor / 100,
          indexationPct: lease.indexationPct,
        })),
    );
    send(
      "meters",
      r.meters
        .filter(
          (meter) =>
            propertyIds.has(meter.propertyId) &&
            f.index.entities.some(
              (item) =>
                item.collection === "meters" && item.logicalId === meter.id,
            ),
        )
        .map((meter) => ({
          externalId: nativeId("meters", meter.id),
          version: 1,
          propertyExternalId: nativeId("properties", meter.propertyId),
          unitExternalId: nativeId("units", meter.unitId),
          name: meter.name,
          resource: meter.resource,
          scope: meter.scope,
          serialNumber: meter.serialNumber,
          initialValue:
            Math.max(
              ...r.readings
                .filter(
                  (reading) =>
                    reading.meterId === meter.id &&
                    reading.status === "accepted",
                )
                .map((reading) => reading.valueMilli),
            ) / 1000,
          tariff: meter.tariffMinor / 100,
          active: meter.active,
        })),
    );
    send(
      "accounts",
      r.accounts
        .filter((account) => account.sourceId === source.sourceLogicalId)
        .map((account) => ({
          externalId: account.externalId,
          version: 1,
          leaseExternalId: nativeId("leases", account.leaseId),
          number: account.number,
          validFrom: account.validFrom,
          validTo: account.validTo,
          status: account.status,
        })),
    );
  }
  // Unit occupancy is recomputed normally when the four local contracts are
  // created. Their geometry and all imported source fields stay untouched.
  const unitSourceFields = () =>
    db.data.units.map(({ status, updated_at, ...unit }) => unit);
  const beforeNative = contentHash({
    properties: db.data.properties,
    units: unitSourceFields(),
    tenants: db.data.tenants,
    accounts: db.data.personal_accounts,
    nativeLeases: db.data.leases,
    nativeMeters: db.data.meters,
  });
  const inputs = createPrivatePersonInputs(f.dataset);
  const result = await hydrateCrm(db, f.dataset, f.index, bootstrap, inputs);
  assert.equal(result.credentials.length, 23);
  assert.ok(
    db.data.tenants.every(
      (tenant) => tenant.phone === "" && tenant.contact_name === "",
    ),
  );
  assert.equal(
    result.credentials.find(
      (credential) => credential.persona === "tenant_representative",
    ).phone,
    r.people.find((person) => person.persona === "tenant_representative").phone,
  );
  assert.equal(db.data.tickets.length, 36);
  assert.equal(db.data.equipment.length, 18);
  assert.equal(db.data.maintenance_plans.length, 12);
  assert.equal(db.data.ticket_comments.length, 72);
  assert.equal(db.data.account_statements.length, 0);
  assert.equal(db.data.billing_invoices.length, 9);
  assert.equal(db.data.billing_payments.length, 6);
  const localLeaseIds = new Set(
    r.leases
      .filter((lease) => lease.accountingMaster === "local")
      .map((lease) => result.identities[`leases/${lease.id}`]),
  );
  assert.ok(
    db.data.billing_invoices.every((invoice) =>
      localLeaseIds.has(invoice.lease_id),
    ),
  );
  assert.equal(result.nativeFinancialBalancesSeeded, false);
  assert.equal(db.data.notification_events.length, 0);
  assert.equal(result.wholeRequirementsPassed, false);
  assert.equal(
    beforeNative,
    contentHash({
      properties: db.data.properties,
      units: unitSourceFields(),
      tenants: db.data.tenants,
      accounts: db.data.personal_accounts,
      nativeLeases: db.data.leases.filter(
        (lease) =>
          !r.leases
            .filter((item) => item.accountingMaster !== "one_c")
            .some(
              (item) => result.identities[`leases/${item.id}`] === lease.id,
            ),
      ),
      nativeMeters: db.data.meters,
    }),
  );
  db.data.tickets[0].title = "Сохранено во время показа";
  const repeated = await hydrateCrm(db, f.dataset, f.index, bootstrap, inputs);
  assert.equal(repeated.created, 0);
  assert.equal(db.data.tickets[0].title, "Сохранено во время показа");
  assert.equal(db.data.users.length, 23);
  assert.equal(db.data.tickets.length, 36);
  const parent = path.resolve(".local");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "rental-crm-docs-"));
  t.after(async () => {
    if (
      !path.resolve(directory).startsWith(parent + path.sep) ||
      !path.basename(directory).startsWith("rental-crm-docs-")
    )
      throw Error("UNSAFE_TEST_CLEANUP");
    await fs.rm(directory, { recursive: true });
  });
  const documents = await attachCrmDocuments(
    db,
    f.dataset,
    result,
    bootstrap,
    directory,
  );
  assert.ok(documents.created > 80);
  assert.equal(documents.created + documents.pending.length, 89);
  assert.equal(documents.signedNativeDocumentsClaimed, false);
  const stored = db.getById(
    "entity_documents",
    documents.documents[0].documentId,
  );
  const bytes = await fs.readFile(path.join(directory, stored.storedName));
  assert.equal(
    crypto.createHash("sha256").update(bytes).digest("hex"),
    stored.sha256,
  );
  assert.match(stored.name, /\.(pdf|docx)$/);
  const repeatDocuments = await attachCrmDocuments(
    db,
    f.dataset,
    result,
    bootstrap,
    directory,
  );
  assert.equal(repeatDocuments.created, 0);
  assert.equal(repeatDocuments.preserved, documents.created);
  const conditions = await initializeTicketConditions(
    db,
    f.dataset,
    result,
    bootstrap,
  );
  assert.ok(
    conditions.outcomes.some(
      (outcome) =>
        outcome.paid && outcome.approvedVersion === outcome.termsVersion,
    ),
  );
  assert.ok(
    conditions.outcomes.some(
      (outcome) => outcome.state === "awaiting_approval",
    ),
  );
  assert.equal(
    conditions.outcomes.filter((outcome) => outcome.status === "rejected")
      .length,
    2,
  );
  assert.equal(
    conditions.outcomes.filter((outcome) => outcome.status === "waiting_tenant")
      .length,
    4,
  );
  assert.ok(
    conditions.outcomes.every(
      (outcome) =>
        !["in_progress", "completed", "closed"].includes(outcome.status),
    ),
  );
  assert.equal(conditions.performedWorkClaimed, false);
  const decisions = db.data.ticket_decisions.length;
  const againConditions = await initializeTicketConditions(
    db,
    f.dataset,
    result,
    bootstrap,
  );
  assert.equal(againConditions.applied, 0);
  assert.equal(db.data.ticket_decisions.length, decisions);
});
