import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRentalDataset } from "../scripts/rental-demo/catalog.mjs";
import {
  contentHash,
  DNS_NAMESPACE,
  uuidV5,
} from "../scripts/rental-demo/identity.mjs";
import { validateRentalDataset } from "../scripts/rental-demo/validate.mjs";
import {
  createDatasetManifest,
  planReconciliation,
} from "../scripts/rental-demo/manifest.mjs";
import {
  createRepeatableMeterRecipe,
  createScenarios,
} from "../scripts/rental-demo/scenarios.mjs";
import { createNativeSeedPlan } from "../scripts/rental-demo/native-plan.mjs";
import { exportPackage } from "../scripts/rental-demo/export.mjs";

const fresh = () => createRentalDataset();
test("UUIDv5 has the published DNS namespace result", () => {
  assert.equal(
    uuidV5(DNS_NAMESPACE, "www.widgets.com"),
    "21f7f8de-8051-5b89-8680-0195ef798b6a",
  );
});
test("Medium dataset is deterministic, ordinary named, and internally coherent", () => {
  const a = fresh(),
    b = fresh(),
    validation = validateRentalDataset(a);
  assert.equal(contentHash(a), contentHash(b));
  assert.equal(validation.totalRecords, 581);
  assert.equal(validation.counts.accountingSources, 2);
  assert.equal(validation.counts.units, 30);
  assert.deepEqual(validation.readingStatuses, {
    accepted: 49,
    pending: 5,
    rejected: 2,
  });
  assert.equal(a.records.people.filter((p) => p.password !== null).length, 0);
  assert.equal(
    a.records.documents.every((d) => !d.signed && !d.nativeDocumentClaimed),
    true,
  );
});
test("Create-only receipts preserve all presentation progress and detect conflicts", () => {
  const manifest = createDatasetManifest(fresh());
  const first = planReconciliation(manifest);
  assert.equal(first.create.length, 581);
  assert.equal(first.executionAllowed, false);
  const receipts = {
    namespace: manifest.namespace,
    entries: manifest.entries.map((e) => ({
      ...e,
      localId: uuidV5(DNS_NAMESPACE, e.key),
      currentStatus: "changed_in_presentation",
    })),
  };
  const next = planReconciliation(manifest, receipts);
  assert.equal(next.create.length, 0);
  assert.equal(next.conflicts.length, 0);
  assert.equal(next.preserve.length, 581);
  receipts.entries[0].sha256 = "changed";
  assert.equal(
    planReconciliation(manifest, receipts).conflicts[0].code,
    "CREATION_RECEIPT_CONTENT_CONFLICT",
  );
  assert.throws(
    () =>
      planReconciliation(manifest, { ...receipts, namespace: DNS_NAMESPACE }),
    /NAMESPACE/,
  );
});
test("Wrong cross-organization source, tenant scope and reviewer cannot validate", () => {
  let d = fresh();
  d.records.accounts[0].sourceId = d.records.accountingSources[1].id;
  assert.throws(() => validateRentalDataset(d), /mix organizations/);
  d = fresh();
  const tenant = d.records.assignments.find((a) => a.businessRole === "tenant");
  tenant.personId = d.records.people.find((p) => p.persona === "owner").id;
  assert.throws(() => validateRentalDataset(d), /another tenant/);
  d = fresh();
  d.records.tickets[0].reviewerId = d.records.tickets[0].assignedTo;
  assert.throws(() => validateRentalDataset(d));
  d = fresh();
  d.records.assignments
    .find((a) => a.businessRole === "owner")
    .permissions.push("finance.read");
  assert.throws(() => validateRentalDataset(d), /disclose tenant finances/);
});
test("Native financial master, carry-forward and local payment invariants reject corruption", () => {
  let d = fresh();
  d.records.statements[0].closingMinor++;
  assert.throws(() => validateRentalDataset(d), /balance mismatch/);
  d = fresh();
  d.records.statements[1].openingMinor++;
  d.records.statements[1].closingMinor++;
  assert.throws(() => validateRentalDataset(d), /carry previous closing/);
  d = fresh();
  d.records.invoices[0].leaseId = d.records.accounts[0].leaseId;
  assert.throws(() => validateRentalDataset(d), /1C master/);
  d = fresh();
  d.records.payments[0].amountMinor = Number.MAX_SAFE_INTEGER;
  assert.throws(() => validateRentalDataset(d), /exceeds balance/);
});
test("Accepted meter baseline, required real reference and duplicate-month guards hold", () => {
  let d = fresh();
  d.records.readings[1].previousMilli++;
  assert.throws(() => validateRentalDataset(d), /last accepted/);
  d = fresh();
  d.records.readings.find((r) => r.photoAssetKey).photoAssetKey = "missing";
  assert.throws(() => validateRentalDataset(d), /photograph must exist/);
  d = fresh();
  d.records.readings.find((r) => r.photoAssetKey).valueMilli++;
  assert.throws(() => validateRentalDataset(d), /show the actual reading/);
  d = fresh();
  const second = d.records.readings[1];
  second.periodId = d.records.readings[0].periodId;
  assert.throws(() => validateRentalDataset(d), /submission month/);
});
test("Repeated demonstrations create a new meter per explicit run without bypassing month uniqueness", () => {
  const d = fresh(),
    a = createRepeatableMeterRecipe(d, "01"),
    again = createRepeatableMeterRecipe(d, "01"),
    b = createRepeatableMeterRecipe(d, "02");
  assert.deepEqual(a, again);
  assert.notEqual(a.logicalId, b.logicalId);
  assert.equal(a.initialValueMilli, 216492);
  assert.equal(a.month, "2026-11");
  assert.throws(() => createRepeatableMeterRecipe(d));
});
test("Native plan uses actual rental contract/document and disjoint source scopes", () => {
  const d = fresh(),
    plan = createNativeSeedPlan(d);
  assert.equal(plan.executionAllowed, false);
  assert.equal(plan.runtimeVerified, false);
  const contracts = plan.rows.filter(
      (r) => r.metadata === "Catalog.ДоговорыКонтрагентов",
    ),
    documents = plan.rows.filter(
      (r) => r.metadata === "Document.АР_ЗаключениеДоговораАренды",
    );
  assert.equal(contracts.length, 14);
  assert.equal(documents.length, 14);
  for (const contract of contracts) {
    const lease = d.records.leases.find(
      (item) => `contract/${item.key}` === contract.key,
    );
    assert.ok(lease);
    assert.equal(
      contract.fields.ДоговорПодписан,
      ["active", "signed", "prolongation"].includes(lease.stage),
    );
  }
  assert.ok(d.records.leases.some((lease) => lease.stage === "prolongation"));
  for (const doc of documents) {
    assert.equal(doc.initializeWithFill, true);
    assert.equal(doc.writeMode, "Posting");
    assert.equal(doc.tabularSections.ПостояннаяЧастьАренднойПлаты.length, 1);
  }
  assert.equal(plan.exchangeScopes.length, 2);
  const ids = plan.exchangeScopes.flatMap((s) =>
    s.properties.map((p) => p.externalId.logicalId),
  );
  assert.equal(new Set(ids).size, 3);
  assert.equal(
    createScenarios(d).scenarios.every((s) => s.execution === "not_run"),
    true,
  );
});
test("Dates at a year boundary remain coherent, invalid calendar dates fail", () => {
  assert.equal(
    validateRentalDataset(createRentalDataset({ asOf: "2027-01-09" })).valid,
    true,
  );
  assert.throws(
    () => createRentalDataset({ asOf: "2026-02-30" }),
    /valid ISO date/,
  );
});
test("Asset-verified offline package is immutable and never claims executed integration", async () => {
  const output = await mkdtemp(
    path.join(os.tmpdir(), "wirehouse-rental-pure-"),
  );
  try {
    const a = await exportPackage({ output }),
      b = await exportPackage({ output });
    assert.deepEqual(a, b);
    const assets = JSON.parse(
      await readFile(path.join(output, "assets.json"), "utf8"),
    );
    assert.ok(assets.assets.length > 10);
    assert.equal(assets.actualRuntimeOpenClaimed, false);
    await assert.rejects(
      exportPackage({ output, asOf: "2026-11-30" }),
      /Immutable package differs/,
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
