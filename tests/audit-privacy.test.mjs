import test from "node:test";
import assert from "node:assert/strict";
import { WarehouseDatabaseBase } from "../apps/api/src/database/base.js";
import { appendAudit } from "../apps/api/src/persistence/audit.js";
import { publicAuditEvent, storedAuditChanges } from "../apps/api/src/services/audit-privacy.js";

test("explicit events, relational snapshots and legacy history mask private fields without changing the source", () => {
  const personal = { email: "private@example.invalid", contactName: "Private Person", recipientPhone: "private-phone", verificationCode: "private-code", credential: "private-credential", body: "private text with contact details" };
  const raw = { users: [personal], accountId: "account-1", email: true, reason: "Проверено" };
  const db = new WarehouseDatabaseBase();
  db.audit({ id:"manager-1", full_name:"Диспетчер" }, "approved", "reading", "reading-1", raw);
  const before = { tenants: [], audit_log: [] };
  const after = { tenants: [{ id: "tenant-1", detail: raw }], audit_log: [] };
  appendAudit(before, after);
  for (const sanitized of [db.data.audit_log[0].changes, after.audit_log[0].changes.after.detail, publicAuditEvent({ changes: raw }).changes]) {
    for (const item of Object.values(personal)) assert.ok(!JSON.stringify(sanitized).includes(item));
    assert.equal(sanitized.accountId, raw.accountId);
    assert.equal(sanitized.reason, raw.reason);
    assert.equal(sanitized.email, true);
    assert.equal(sanitized.users[0].verificationCode, "[скрыто]");
  }
  assert.equal(raw.users[0].email, "private@example.invalid");
});

test("fixture replay can compare legacy and current receipt digests while public history hides them", () => {
  const digest = "a".repeat(64), raw = { definitionHash: digest, tokenHash: digest };
  for (const action of ["rental_seed_bootstrap", "rental_seed_created", "rental_template_attached", "rental_seed_command"]) {
    const saved = storedAuditChanges("rental_dataset", action, raw);
    for (const changes of [raw, saved]) {
      assert.equal(storedAuditChanges("rental_dataset", action, changes).definitionHash, digest);
      assert.equal(storedAuditChanges("rental_dataset", action, changes).tokenHash, "[скрыто]");
      assert.equal(publicAuditEvent({ entityType: "rental_dataset", action, changes }).changes.definitionHash, "[скрыто]");
    }
  }
  assert.equal(storedAuditChanges("users", "rental_seed_created", raw).definitionHash, "[скрыто]");
  assert.equal(storedAuditChanges("rental_dataset", "unexpected", raw).definitionHash, "[скрыто]");
});

test("import reports, signed document URLs and opaque connector details stay out of new and historical audit views", () => {
  const raw = {
    rows:[{row:4, changes:"contactName: Synthetic Person; phone: fixture-phone; inn: fixture-id; email: fixture@example.invalid"}],
    summary:{created:1}, url:"https://archive.invalid/file?signature=fixture-grant",
    error:"Provider diagnostic for fixture@example.invalid", payload:{providerSpecific:"fixture-otp"},
    status:"created",
  };
  const old = { import_batches:[], audit_log:[] }, current = { import_batches:[{ id:"batch", ...raw }], audit_log:[] };
  appendAudit(old, current);
  for (const clean of [current.audit_log[0].changes.after, publicAuditEvent({changes:raw}).changes]) {
    assert.equal(clean.rows[0].changes, "[скрыто]");
    assert.equal(clean.rows[0].row, 4);
    for (const key of ["url","error","payload"]) assert.equal(clean[key], "[скрыто]");
    assert.equal(clean.summary.created, 1);
    assert.equal(clean.status, "created");
  }
  assert.ok(raw.rows[0].changes.includes("Synthetic Person"));
});

test("error fields retain only the exact known exchange codes", () => {
  for (const code of ["NATIVE_PREVIOUS_READING_CONFLICT", "ACCOUNTING_ACK_TIMEOUT", "NATIVE_ACT_PROOF_MISMATCH", "NETWORK_ERROR"]) {
    const saved = storedAuditChanges("exchange_outbox", "updated", {status:"failed", error:code});
    assert.deepEqual(saved, {status:"failed", error:code});
    assert.equal(publicAuditEvent({changes:saved}).changes.error, code);
  }
  for (const value of ["NATIVE_PREVIOUS_READING_CONFLICT_SUFFIX", "NETWORK_ERROR private", "ARBITRARY_SECRET"]) {
    assert.deepEqual(publicAuditEvent({changes:{error:value,lastErrorCode:value}}).changes,
      {error:"[скрыто]",lastErrorCode:"[скрыто]"});
  }
});
