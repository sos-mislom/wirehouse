import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { readChatComments } from "../../apps/api/src/persistence/chat-comments.js";
import { contextCan } from "../../apps/api/src/domain/context-access.js";
import { readCollectionsFor } from "../../apps/api/src/persistence/read-profiles.js";

test("Grouped history uses one SQL read, preserves ticket and audience visibility, and reflects revocation", {
  skip: !process.env.TEST_POSTGRES_URL,
  timeout: 90_000,
}, async t => {
  const f = fixture();
  t.after(f.cleanup);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const tickets = Array.from({ length: 24 }, (_, index) => {
    const own = index % 3 !== 0;
    const ticket = f.db.createTicket({
      unitId: own ? f.unit.id : f.otherUnit.id,
      tenantId: f.tenant.id, leaseId: own ? f.lease.id : f.otherLease.id,
      assignedTo: index % 2 ? f.worker.id : null, createdBy: f.admin.id,
      category: "other", priority: "medium", title: "Light " + index, description: "Inspect light",
    });
    for (const audience of ["client", "internal"])
      f.db.createTicketComment({ ticketId: ticket.id, authorId: f.manager.id, content: audience + index, audience });
    return ticket;
  });
  const { pg, call } = await startBusinessHttp(t, f);
  const group = "/api/chat/comments?tenantId=" + f.tenant.id;
  const detail = id => "/api/tickets/" + id + "/comments";
  assert.deepEqual(readCollectionsFor("/api/chat/comments"), []);
  assert.deepEqual(readCollectionsFor(detail(tickets[0].id)), []);
  assert.equal((await call(group)).status, 401);
  assert.equal((await call("/api/chat/comments", f.admin)).status, 400);
  assert.equal((await call(detail(tickets[0].id), f.manager)).status, 404);
  for (const actor of [f.admin, f.manager, f.worker, tenant]) {
    const allowed = tickets.filter(ticket => contextCan(f.db, actor, "workspace.read", "tickets", ticket.id));
    const expected = allowed.flatMap(ticket => f.db.listTicketComments(ticket.id, actor));
    const result = await call(group, actor);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.items.map(row => row.id).sort(), expected.map(row => row.id).sort());
    assert.deepEqual(result.body.items.map(row => row.createdAt), result.body.items.map(row => row.createdAt).sort());
    assert.ok(result.body.items.every(row => row.authorName === f.manager.full_name && row.authorRole === "manager"));
    const individual = await call(detail(allowed[0].id), actor);
    assert.deepEqual(individual.body.items, result.body.items.filter(row => row.ticketId === allowed[0].id));
  }
  const queries = [];
  const client = { query: (...args) => { queries.push(args); return pg.pool.query(...args); } };
  const rows = await readChatComments(client, f.admin, { tenantId: f.tenant.id });
  assert.equal(queries.length, 1);
  assert.equal(rows.length, tickets.length * 2);
  t.diagnostic(`${tickets.length} tickets, ${rows.length} messages, ${queries.length} history SELECT`);
  await pg.pool.query("UPDATE warehouse.user_assignments SET revoked_at=now() WHERE user_id=$1", [f.manager.id]);
  assert.equal((await call(group, f.manager)).status, 404);
  assert.equal((await call(detail(tickets[1].id), f.manager)).status, 404);
  await pg.pool.query("DELETE FROM warehouse.ticket_comments WHERE ticket_id=$1", [tickets[1].id]);
  assert.deepEqual((await call(detail(tickets[1].id), f.admin)).body, {items: []});
});
