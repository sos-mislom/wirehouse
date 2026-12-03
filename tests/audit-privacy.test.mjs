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
