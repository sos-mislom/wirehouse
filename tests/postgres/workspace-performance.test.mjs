import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { createFixtureAccessToken } from "../session-fixtures.mjs";
import { openDatabase } from "../../apps/api/src/persistence/database.js";
import { readCollectionsFor } from "../../apps/api/src/persistence/read-profiles.js";
import { postgresFixture } from "./helpers.mjs";

const enabled = Boolean(process.env.TEST_POSTGRES_URL);
function seed(t) {
  const f = fixture();
  t.after(f.cleanup);
  const ticket = f.db.createTicket({
    unitId: f.unit.id, leaseId: f.lease.id, tenantId: f.tenant.id,
    createdBy: f.manager.id, assignedTo: f.worker.id, category: "other",
    priority: "medium", title: "Work order", description: "",
  });
  const event = f.db.createNotification({
    entityType: "ticket", entityId: ticket.id, type: "ticket_updated", message: "",
    title: "Private notification", deliveries: [
      { channel: "in_app", userId: f.admin.id },
      { channel: "push", userId: f.worker.id },
    ],
  });
  return { f, ticket, event };
}

test("Workspace reads skip unrelated data and keep the inbox scoped to the live session",
  { skip: !enabled }, async t => {
    const { f, event, ticket } = seed(t);
    const { call, pg, base, secret } = await startBusinessHttp(t, f);
    const lock = await pg.pool.connect();
    try {
      await lock.query("BEGIN; LOCK TABLE warehouse.notification_attempts, warehouse.floor_plans, warehouse.audit_log IN ACCESS EXCLUSIVE MODE");
      for (const user of [f.admin, f.manager, f.worker, f.db.getTenantPortalUser(f.tenant.id)]) {
        const headers = { Authorization: "Bearer " + createFixtureAccessToken({ sub: user.id, role: user.role }, secret) };
        const r = await fetch(base + "/api/dashboard/overview", { headers, signal: AbortSignal.timeout(4000) });
        assert.equal(r.status, 200);
        assert.match(r.headers.get("X-Workspace-Revision"), /^[a-f0-9-]{36}:\d+$/);
        const overview = await r.json();
        assert.equal(overview.notifications.some(n => n.id === event.deliveries[0].id), user === f.admin);
      }
      await lock.query("LOCK TABLE warehouse.notification_deliveries, warehouse.notification_events IN ACCESS EXCLUSIVE MODE");
      for (const path of ["tickets", "dispatch", "ticket-types", "checklist-templates", "operations?floorplans=omit&audit=omit",
        "billing/invoices", "billing/reconciliation", "tickets/" + ticket.id + "/history",
        "tickets/" + ticket.id + "/attachments"]) {
        assert.equal((await call("/api/" + path, f.admin)).status, 200, path);
      }
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    const comment = "/api/tickets/" + ticket.id + "/comments";
    const command = { content: "Update", audience: "client" };
    const key = crypto.randomUUID();
    assert.equal((await call(comment, f.admin, "POST", command, key)).status, 201);
    assert.equal((await call(comment, f.admin, "POST", command, key)).replayed, "true");
    const item = f.db.getById("tickets", ticket.id).checklist_items[0];
    const checklist = "/api/tickets/" + ticket.id + "/checklist/" + item.id;
    assert.equal((await call(checklist, f.admin, "PUT", { completed: true }, crypto.randomUUID())).status, 200);
    const data = await pg.readState();
    assert.equal(data.ticket_comments.filter(row => row.ticket_id === ticket.id).length, 1);
    assert.equal(data.tickets.find(row => row.id === ticket.id).checklist_items[0].completed, true);
    const added = data.notification_events.filter(row => row.type === "ticket_comment_added");
    assert.equal(added.length, 1);
    assert.ok(data.notification_deliveries.some(row => row.notification_id === added[0].id));
    for (const delivery of event.deliveries)
      assert.ok(data.notification_deliveries.some(row => row.id === delivery.id));
  });

test("Concurrent delivery workers claim once, commit audit and never touch other histories",
  { skip: !enabled }, async t => {
    const { f, event } = seed(t);
    const pg = await postgresFixture(f.db.data);
    const db = await openDatabase({ databaseUrl: pg.url });
    t.after(async () => { await db.close(); await pg.cleanup(); });
    const id = event.deliveries[1].id;
    const claim = () => db.deliveryScope("claim", store => store.claimNotificationDelivery(id));
    await assert.rejects(db.deliveryScope("claim", store => {
      store.claimNotificationDelivery(id);
      throw new Error("cancel");
    }), /cancel/);
    const jobs = (await Promise.all([claim(), claim()])).filter(Boolean);
    assert.equal(jobs.length, 1);
    const { attemptId } = jobs[0];
    await db.deliveryScope({ attemptId }, store => store.finishNotificationDelivery(attemptId, { status: "accepted" }));
    assert.equal(await db.deliveryScope({ attemptId }, () => assert.fail("duplicate finish")), null);
    const state = await pg.readState();
    assert.equal(state.notification_attempts.length, 1);
    assert.equal(state.notification_deliveries.find(row => row.id === id).status, "accepted");
    assert.equal(state.notification_deliveries.find(row => row.channel === "in_app").status, "delivered");
    assert.equal(state.audit_log.filter(row => row.entityId === attemptId).length, 2);
    await db.requestScope({ readOnly: true, collections: readCollectionsFor("/api/dashboard/overview"),
      inboxRecipient: async () => f.worker.id }, () => {
        assert.deepEqual(db.data.notification_deliveries, []);
        assert.deepEqual(db.data.notification_events, []);
      });
  });
