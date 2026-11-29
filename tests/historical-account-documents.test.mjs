import test from "node:test";
import assert from "node:assert/strict";
import { WarehouseDatabase } from "../apps/api/src/database.js";
import { contextCan } from "../apps/api/src/domain/context-access.js";
import {
  canReadDocument,
  listDocuments,
  registerDocument,
  registerDocumentVersion,
  removeExistingDocument,
} from "../apps/api/src/domain/documents.js";
import { historicalAccountFixture, accountDocumentBody } from "./historical-account-documents-fixture.mjs";

const can = (f, actor, permission = "documents.write") =>
  contextCan(f.db, actor, permission, "personal_accounts", f.account.id);

test("Current administrator and scoped manager can maintain closed and expired account documents without reopening account actions", () => {
  const f = historicalAccountFixture();
  try {
    for (const actor of [f.admin, f.scoped]) {
      assert.equal(can(f, actor), true);
      for (const permission of ["billing.write", "readings.submit", "readings.review", "work.approve", "leases.write", "meters.write"])
        assert.equal(can(f, actor, permission), false, permission);
    }
    Object.assign(f.account, { status: "active", validTo: "2020-12-31" });
    assert.equal(can(f, f.admin), true, "an expired active row is also an archive");
    assert.equal(can(f, f.scoped), true);
    assert.equal(can(f, f.admin, "readings.submit"), false);
    Object.assign(f.account, { status: "active", validTo: null });
    assert.equal(can(f, f.admin), true);
    assert.equal(can(f, f.admin, "billing.write"), true, "current active account policy is unchanged");
    assert.equal(can(f, f.admin, "readings.submit"), true);
  } finally { f.cleanup(); }
});

test("Archive writes require current staff scope and never inherit tenant, worker, expired or revoked historical access", () => {
  const f = historicalAccountFixture();
  try {
    for (const actor of [f.portal, f.worker, f.foreign, f.historical])
      assert.equal(can(f, actor), false, actor.role);
    const assignment = f.db.data.user_assignments.find(a => a.userId === f.scoped.id);
    assignment.revokedAt = new Date().toISOString();
    assert.equal(can(f, f.scoped), false);
    assignment.revokedAt = null;
    assignment.permissions = ["documents.read", "finance.read"];
    assert.equal(can(f, f.scoped), false);
    assignment.permissions.push("documents.write");
    assert.equal(can(f, { ...f.scoped, permissions: ["documents.read"] }), false);
    assert.equal(can(f, { ...f.admin, is_active: 0 }), false);
    assert.equal(can(f, { ...f.admin, permissions: ["documents.read"] }), false);
    assert.equal(can(f, { ...f.portal, permissions: ["documents.write"] }), false, "role ceiling cannot be bypassed");
  } finally { f.cleanup(); }
});

test("Archive document permission retains source, future-date, existence and parent-context checks", () => {
  const f = historicalAccountFixture();
  try {
    for (const actor of [f.admin, f.scoped]) {
      f.source.active = false;
      assert.equal(can(f, actor), false);
      f.source.active = true;
      const sourceId = f.account.sourceId;
      f.account.sourceId = "missing-source";
      assert.equal(can(f, actor), false);
      f.account.sourceId = sourceId;
      f.account.validFrom = "2999-01-01";
      assert.equal(can(f, actor), false);
      f.account.validFrom = "2020-01-01";
      const leaseId = f.account.leaseId;
      f.account.leaseId = "missing-lease";
      assert.equal(can(f, actor), false);
      f.account.leaseId = leaseId;
      assert.equal(contextCan(f.db, actor, "documents.write", "personal_accounts", "missing-account"), false);
    }
  } finally { f.cleanup(); }
});

test("Archive file versions survive a state roundtrip while financial visibility, native immutability and all account facts remain intact", () => {
  const f = historicalAccountFixture();
  try {
    const accountBefore = structuredClone(f.db.data.personal_accounts);
    const ledgerBefore = structuredClone({ statements: f.db.data.account_statements, invoices: f.db.data.billing_invoices, payments: f.db.data.billing_payments, readings: f.db.data.resource_readings, outbox: f.db.data.exchange_outbox });
    const first = registerDocument(f.db, f.admin, accountDocumentBody(f.account.id), "first.pdf", 100, { sha256: "a".repeat(64) });
    const second = registerDocumentVersion(f.db, f.scoped, first.id, {
      ...accountDocumentBody(f.account.id), updatedAt: first.updatedAt, reason: "Уточнён бланк архива",
    }, "second.pdf", 101, { sha256: "b".repeat(64) });
    assert.equal(second.version, 2);
    assert.equal(second.previousVersionId, first.id);
    assert.equal(second.uploadedBy, f.scoped.id);
    assert.equal(second.source, "site");
    const reloaded = new WarehouseDatabase(JSON.parse(JSON.stringify(f.db.data)));
    assert.deepEqual(listDocuments(reloaded, f.scoped, { history: true }).filter(d => d.familyId === first.id).map(d => d.version).sort(), [1, 2]);
    const assignment = reloaded.data.user_assignments.find(a => a.userId === f.scoped.id);
    assignment.permissions = ["documents.read", "documents.write"];
    assert.equal(canReadDocument(reloaded, f.scoped, second.id), false, "an act still requires scoped finance.read");
    assert.equal(canReadDocument(reloaded, f.foreign, second.id), false);
    const native = reloaded.getById("entity_documents", first.id);
    Object.assign(native, { source: "one_c", sourceId: f.source.id, sourceExternalId: "native-archive-document", sourceVersion: 1 });
    assert.throws(() => registerDocumentVersion(reloaded, f.admin, native.id, { ...accountDocumentBody(f.account.id), updatedAt: native.updatedAt, reason: "Подмена" }, "replacement.pdf", 102), e => e.code === "SOURCE_DOCUMENT_IMMUTABLE");
    assert.throws(() => removeExistingDocument(reloaded, native.id), e => e.code === "SOURCE_DOCUMENT_IMMUTABLE");
    assert.deepEqual(f.db.data.personal_accounts, accountBefore);
    assert.deepEqual({ statements: f.db.data.account_statements, invoices: f.db.data.billing_invoices, payments: f.db.data.billing_payments, readings: f.db.data.resource_readings, outbox: f.db.data.exchange_outbox }, ledgerBefore);
  } finally { f.cleanup(); }
});
