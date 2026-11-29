import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { saveAccount, saveSource } from "../apps/api/src/domain/accounting.js";
import { saveAssignment } from "../apps/api/src/domain/context-access.js";

export function historicalAccountFixture() {
  const f = fixture();
  const source = f.db.getById("accounting_sources", saveSource(f.db, f.admin, null, {
    name: "Архив договоров",
    environment: "test",
    active: true,
  }).id);
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: crypto.randomUUID(),
    number: "Архив-001",
    status: "closed",
    validFrom: "2020-01-01",
    validTo: "2020-12-31",
  });
  const createManager = (email, scopeId, validTo = null, retainHistory = false) => {
    const user = f.db.createUser({
      fullName: "Управляющий архивом",
      email,
      password: "historical-document-test-password",
      role: "manager",
    });
    saveAssignment(f.db, f.admin, null, {
      userId: user.id,
      businessRole: "manager",
      scopeType: "property",
      scopeId,
      permissions: ["workspace.read", "documents.read", "documents.write", "finance.read"],
      validFrom: "2020-01-01",
      validTo,
      retainHistory,
      reason: "Сопровождение архива договоров",
    });
    return user;
  };
  const scoped = createManager("archive-current@example.invalid", f.property.id);
  const foreign = createManager("archive-foreign@example.invalid", f.other.id);
  const historical = createManager("archive-expired@example.invalid", f.property.id, "2020-12-31", true);
  return { ...f, source, account, scoped, foreign, historical, portal: f.db.getTenantPortalUser(f.tenant.id) };
}

export function accountDocumentBody(accountId, extra = {}) {
  return {
    name: "Бланк: акт сверки взаиморасчётов.pdf",
    fileName: "reconciliation-blank.pdf",
    category: "act",
    mimeType: "application/pdf",
    issuedOn: "2020-12-31",
    accessLevel: "context",
    links: [{ entityType: "personal_accounts", entityId: accountId, phase: "general" }],
    ...extra,
  };
}
