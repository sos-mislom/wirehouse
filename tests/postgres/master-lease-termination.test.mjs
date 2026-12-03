import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { saveExternalLink, saveSource, rotateSourceToken, saveAccount } from "../../apps/api/src/domain/accounting.js";
import { saveAssignment } from "../../apps/api/src/domain/context-access.js";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test("Terminating one lease through the master inbox revokes portal access while staff retain the record", {
  skip: !process.env.TEST_POSTGRES_URL,
}, async t => {
  const f = fixture();
  t.after(f.cleanup);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const source = saveSource(f.db, f.admin, null, {name: "Аренда", environment: "test", active: true});
  const { token } = rotateSourceToken(f.db, source.id);
  for (const [entityType, row] of [["tenants", f.tenant], ["units", f.unit], ["leases", f.lease]]) {
    saveExternalLink(f.db, {sourceId: source.id, entityType, localId: row.id, externalId: row.id, version: 0});
  }
  const account = saveAccount(f.db, null, {sourceId: source.id, leaseId: f.lease.id, externalId: "account", number: "1001", status: "active", validFrom: f.lease.start_date, validTo: null});
  // Access through a separate account grant must end with the underlying lease too.
  saveAssignment(f.db, f.admin, null, {
    userId: tenant.id, businessRole: "tenant", scopeType: "account", scopeId: account.id,
    permissions: ["workspace.read", "finance.read"], validFrom: f.lease.start_date, validTo: null,
    retainHistory: true, reason: "Доступ к лицевому счёту",
  });
  const ticket = f.db.createTicket({
    tenantId: f.tenant.id, unitId: f.unit.id, leaseId: f.lease.id, createdBy: tenant.id,
    title: "Освещение", description: "Осмотр помещения", category: "other", priority: "low",
  });
  const comment = f.db.createTicketComment({
    ticketId: ticket.id, authorId: f.manager.id, audience: "client", content: "Осмотр согласован",
  });
  const { call } = await startBusinessHttp(t, f);
  const ids = async (route, actor) => {
    const result = await call(route, actor);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.items.map(item => item.id);
  };
  const comments = `/api/tickets/${ticket.id}/comments`;
  assert.deepEqual(new Set(await ids("/api/leases", tenant)), new Set([f.lease.id, f.otherLease.id]));
  assert.deepEqual(await ids(comments, tenant), [comment.id]);
  const message = {
    messageId: randomUUID(), schemaVersion: 1, environment: "test", kind: "leases",
    items: [{externalId: f.lease.id, tenantExternalId: f.tenant.id, unitExternalId: f.unit.id,
      version: 1, stage: "terminated", contractNumber: f.lease.contract_number,
      startDate: f.lease.start_date, endDate: f.lease.end_date,
      ratePerSqm: f.lease.rate_per_sqm, deposit: 0, indexationPct: 0}],
  };
  const route = `/api/integrations/accounting/${source.id}/messages`;
  const sent = await call(route, token, "POST", message);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.status, "applied", JSON.stringify(sent.body));
  const replay = await call(route, token, "POST", message);
  assert.equal(replay.body.duplicate, true);
  assert.deepEqual(await ids("/api/leases", tenant), [f.otherLease.id]);
  assert.deepEqual(await ids("/api/properties", tenant), [f.other.id]);
  assert.equal((await call(comments, tenant)).status, 404);
  assert.ok((await ids("/api/leases", f.manager)).includes(f.lease.id));
  assert.ok((await ids("/api/tickets", f.manager)).includes(ticket.id));
  assert.deepEqual(await ids(comments, f.manager), [comment.id]);
  const grants = await call("/api/access/assignments", f.admin);
  assert.equal(grants.status, 200);
  for (const scopeId of [f.lease.id, account.id, f.otherLease.id]) {
    const grant = grants.body.items.find(item => item.userId === tenant.id && item.scopeId === scopeId);
    assert.equal(grant?.report.state, scopeId === f.otherLease.id ? "active" : "expired");
  }
});
