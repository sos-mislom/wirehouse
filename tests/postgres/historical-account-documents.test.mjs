import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { WarehouseDatabase } from "../../apps/api/src/database.js";
import { listDocuments } from "../../apps/api/src/domain/documents.js";
import { rotateSourceToken } from "../../apps/api/src/domain/accounting.js";
import { historicalAccountFixture, accountDocumentBody } from "../historical-account-documents-fixture.mjs";
import { fixtureSessionId } from "../session-fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test("Closed-account archive uploads retain scoped rights, durable versions, exact bytes, session grants and immutable native/financial facts", { timeout: 240000 }, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const f = historicalAccountFixture();
  t.after(f.cleanup);
  const sourceAuth = rotateSourceToken(f.db, f.source.id);
  const { pg, call, base } = await startBusinessHttp(t, f, { startupTimeoutMs: 90000 });
  const bytes = fs.readFileSync("apps/api/assets/document-templates/reconciliation-act.pdf");
  assert.match(bytes.subarray(0, 8).toString(), /^%PDF-/);
  // An appended PDF comment preserves the printed form and all xref offsets.
  const revisionBytes = Buffer.concat([bytes, Buffer.from("\n% Archive template revision 2\n")]);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const body = accountDocumentBody(f.account.id, { contentBase64: bytes.toString("base64") });
  const facts = data => Object.fromEntries([
    "personal_accounts", "account_statements", "billing_invoices", "billing_payments", "resource_readings", "exchange_outbox", "leases",
  ].map(table => [table, data[table]]));
  const before = facts(await pg.readState());

  const created = await call("/api/documents", f.admin, "POST", body, "historical-account-create-0001");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const first = created.body.item;
  assert.equal(first.source, "site");
  assert.equal(first.version, 1);
  assert.equal(first.uploadedBy, f.admin.id);
  assert.equal(first.sha256, sha256);
  assert.deepEqual(first.links.map(({ entityType, entityId }) => ({ entityType, entityId })), [{ entityType: "personal_accounts", entityId: f.account.id }]);
  const { links: _links, ...sameBytes } = { ...body, updatedAt: first.updatedAt, reason: "Уточнено название архивного бланка", name: "Бланк: сверка завершённого договора.pdf" };
  const unchanged = await call(`/api/documents/${first.id}/versions`, f.scoped, "POST", sameBytes, "historical-account-unchanged-0001");
  assert.equal(unchanged.status, 409);
  assert.equal(unchanged.body.code, "DOCUMENT_CONTENT_UNCHANGED");
  const versionBody = { ...sameBytes, contentBase64: revisionBytes.toString("base64") };
  const revised = await call(`/api/documents/${first.id}/versions`, f.scoped, "POST", versionBody, "historical-account-version-0001");
  assert.equal(revised.status, 200, JSON.stringify(revised.body));
  const current = revised.body.item;
  assert.equal(current.version, 2);
  assert.equal(current.previousVersionId, first.id);
  assert.equal(current.uploadedBy, f.scoped.id);
  const replay = await call(`/api/documents/${first.id}/versions`, f.scoped, "POST", versionBody, "historical-account-version-0001");
  assert.equal(replay.replayed, "true");
  assert.deepEqual(replay.body, revised.body);

  for (const actor of [f.portal, f.worker, f.foreign, f.historical]) {
    assert.equal((await call("/api/documents", actor, "POST", body)).status, 403, actor.role);
    assert.equal((await call(`/api/documents/${current.id}/versions`, actor, "POST", { ...versionBody, updatedAt: current.updatedAt })).status, 403, actor.role);
  }
  const adminList = await call(`/api/documents?entityType=personal_accounts&entityId=${f.account.id}`, f.admin);
  assert.equal(adminList.status, 200);
  assert.deepEqual(adminList.body.items.map(d => d.id), [current.id]);
  assert.equal((await call(`/api/documents/${current.id}/access`, f.foreign, "POST", {})).status, 403);
  assert.equal((await call(`/api/documents/${current.id}/file`, f.foreign)).status, 403);
  const history = await call(`/api/documents/${current.id}/versions`, f.scoped);
  assert.deepEqual(history.body.items.map(d => d.version), [2, 1]);
  for (const [doc, expectedBytes] of [[first, bytes], [current, revisionBytes]]) {
    const grant = await call(`/api/documents/${doc.id}/access`, f.scoped, "POST", {});
    assert.equal(grant.status, 200);
    const file = await fetch(base + grant.body.url);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), expectedBytes);
  }

  const native = await call(`/api/integrations/accounting/${f.source.id}/documents`, sourceAuth.token, "POST", {
    ...body, externalId: "rental_accrual_act:" + crypto.randomUUID(), version: 1,
    links: [{ entityType: "personal_accounts", externalId: f.account.externalId }],
  });
  assert.equal(native.status, 200, JSON.stringify(native.body));
  assert.equal(native.body.item.source, "one_c");
  const nativeId = native.body.item.id;
  assert.equal((await call(`/api/documents/${nativeId}/versions`, f.admin, "POST", { ...versionBody, updatedAt: native.body.item.updatedAt })).status, 409);
  await assert.rejects(pg.pool.query("UPDATE warehouse.entity_documents SET name='replacement' WHERE id=$1", [nativeId]), { code: "23514" });

  const persisted = await pg.readState();
  assert.deepEqual(facts(persisted), before, "document writes must not reopen accounts, rewrite native balances or create financial/reading/work commands");
  assert.equal(persisted.entity_documents.filter(d => d.familyId === first.id).length, 2);
  const reloaded = new WarehouseDatabase(persisted);
  assert.deepEqual(listDocuments(reloaded, reloaded.getById("users", f.scoped.id), { history: true }).filter(d => d.familyId === first.id).map(d => d.version).sort(), [1, 2]);
  assert.equal(fs.readdirSync(f.dir + "/documents").length, persisted.entity_documents.length, "rejected/replayed uploads leave no orphan files");

  const assignment = persisted.user_assignments.find(row => row.userId === f.scoped.id);
  await pg.pool.query("UPDATE warehouse.user_assignments SET permissions=$2::jsonb WHERE id=$1", [
    assignment.id, JSON.stringify(assignment.permissions.filter(permission => permission !== "documents.write")),
  ]);
  const deniedReplay = await call(`/api/documents/${first.id}/versions`, f.scoped, "POST", versionBody, "historical-account-version-0001");
  assert.equal(deniedReplay.status, 403, "cached receipts still require the manager's current archive write grant");
  assert.equal((await pg.readState()).entity_documents.length, persisted.entity_documents.length);

  const grant = await call(`/api/documents/${current.id}/access`, f.scoped, "POST", {});
  assert.equal(grant.status, 200);
  await pg.pool.query("UPDATE warehouse.auth_sessions SET revoked_at=now(), revoke_reason='archive-session-test' WHERE id=$1", [fixtureSessionId(f.scoped.id)]);
  assert.equal((await fetch(base + grant.body.url)).status, 403);
  assert.equal((await call(`/api/documents/${current.id}/access`, f.scoped, "POST", {})).status, 401);
});
