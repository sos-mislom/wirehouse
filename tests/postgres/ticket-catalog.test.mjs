import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { openDatabase } from "../../apps/api/src/persistence/database.js";

test(
  "Catalog SQL/HTTP preserves typed policy snapshots and omitted type cannot bypass the active default",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const { pg, call } = await startBusinessHttp(t, f);
    const initial = await call(
      `/api/ticket-types?all=true&propertyId=${f.property.id}`,
      f.manager,
    );
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.items.length, 14);
    const type = initial.body.items.find((row) => row.baseCategory === "other");
    const { id, version, createdAt, ...body } = type;
    const saved = await call(`/api/ticket-types/${id}`, f.manager, "POST", {
      ...body,
      title: "Осмотр помещения",
      paid: true,
      requiredFields: ["initialComment", "preferredVisit"],
      fields: [
        {
          key: "voltage",
          title: "Напряжение",
          type: "number",
          required: true,
          min: 0,
          max: 400,
        },
      ],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const base = {
      unitId: f.unit.id,
      category: "other",
      priority: "medium",
      title: "Осмотр щита",
      description: "Проверить электрический щит",
    };
    const missing = await call("/api/tickets", f.manager, "POST", {
      ...base,
      customFields: { voltage: 0 },
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "TICKET_REQUIRED_FIELD");
    const preferredVisit = {
      from: new Date(Date.now() + 3600000).toISOString(),
      to: new Date(Date.now() + 7200000).toISOString(),
    };
    const photo = {
      fileName: "initial.png",
      mimeType: "image/png",
      contentBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8ioAAAAASUVORK5CYII=",
      capturedAt: null,
      captureLocalTime: null,
    };
    const created = await call(
      "/api/tickets",
      f.manager,
      "POST",
      {
        ...base,
        customFields: { voltage: 0 },
        initialComment: "Доступ к щиту открыт",
        preferredVisit,
        initialPhotos: [photo],
      },
      "catalog-create-one",
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const ticket = created.body.item;
    assert.equal(ticket.ticketTypeId, id);
    assert.equal(ticket.ticketTypeTitle, "Осмотр помещения");
    assert.deepEqual(ticket.customFields, { voltage: 0 });
    assert.deepEqual(ticket.preferredVisit, preferredVisit);
    let state = await pg.readState();
    const stored = state.tickets.find((row) => row.id === ticket.id);
    assert.equal(stored.ticket_type_snapshot.version, saved.body.item.version);
    assert.equal(stored.ticket_type_snapshot.paid, true);
    assert.equal(
      state.ticket_comments.filter((row) => row.ticket_id === ticket.id).length,
      1,
    );
    const links = state.document_links.filter(
      (row) => row.entityType === "tickets" && row.entityId === ticket.id,
    );
    assert.equal(links.length, 1);
    assert.equal(links[0].phase, "general");
    // The ticket card lists ticket_attachments; an initial photo must be there.
    const attachments = await call(`/api/tickets/${ticket.id}/attachments`, f.manager, "GET");
    assert.equal(attachments.status, 200, JSON.stringify(attachments.body));
    assert.deepEqual(attachments.body.items.map((item) => item.fileName), ["initial.png"]);
    assert.equal(attachments.body.items[0].id, links[0].documentId);
    assert.equal(
      state.entity_documents.find((row) => row.id === links[0].documentId)
        .sha256.length,
      64,
    );
    const {
      id: editId,
      version: editVersion,
      createdAt: editCreated,
      ...edit
    } = saved.body.item;
    const changed = await call(`/api/ticket-types/${id}`, f.manager, "POST", {
      ...edit,
      title: "Новый осмотр",
      isDefault: false,
    });
    assert.equal(changed.status, 409, "Cannot remove the only active default");
    const replacement = await call("/api/ticket-types", f.manager, "POST", {
      ...edit,
      updatedAt: null,
      title: "Новый осмотр",
    });
    assert.equal(replacement.status, 200, JSON.stringify(replacement.body));
    state = await pg.readState();
    assert.equal(
      state.ticket_types.filter(
        (row) =>
          row.propertyId === f.property.id &&
          row.baseCategory === "other" &&
          row.isDefault,
      ).length,
      1,
    );
    assert.equal(
      state.tickets.find((row) => row.id === ticket.id).ticket_type_snapshot
        .title,
      "Осмотр помещения",
    );
    const count = state.tickets.length,
      invalid = await call("/api/tickets", f.manager, "POST", {
        ...base,
        customFields: { voltage: 0 },
        initialComment: "Тест",
        preferredVisit,
        initialPhotos: [photo, { ...photo, contentBase64: "aW52YWxpZA==" }],
      });
    assert.equal(invalid.status, 415);
    state = await pg.readState();
    assert.equal(state.tickets.length, count);
    assert.equal(
      state.document_links.filter(
        (row) => row.entityType === "tickets" && row.entityId === ticket.id,
      ).length,
      1,
    );
    const db = await openDatabase({ databaseUrl: pg.url });
    t.after(() => db.close());
    const cleanups = [];
    await db.requestScope({}, () => {
      db.afterRollback(() => cleanups.push("unexpected"));
    });
    assert.deepEqual(cleanups, []);
    await assert.rejects(
      db.requestScope({}, () => {
        db.afterRollback(() => cleanups.push("rolled-back"));
        db.data.tickets.find((row) => row.id === ticket.id).ticket_type_id =
          "non-existent-type";
      }),
      { code: "23503" },
    );
    assert.deepEqual(cleanups, ["rolled-back"]);
    state = await pg.readState();
    assert.equal(
      state.tickets.find((row) => row.id === ticket.id).ticket_type_id,
      id,
    );
  },
);

test("Tenants submit with a standard priority; dispatchers reclassify only within scope", { timeout: 120000 }, async (t) => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const f = fixture();
  t.after(f.cleanup);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const { call, pg } = await startBusinessHttp(t, f);
  const create = (user, fields) => call("/api/tickets", user, "POST", {
    unitId: f.unit.id, leaseId: f.lease.id, category: "other",
    title: "Ремонт освещения", description: "Заменить лампу", ...fields
  });
  const result = await create(tenant, {});
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const ticket = result.body.item;
  assert.equal(ticket.priority, "medium");
  const oldClient = await create(tenant, { priority: "urgent" });
  assert.equal(oldClient.status, 201, JSON.stringify(oldClient.body));
  assert.equal(oldClient.body.item.priority, "medium");
  const earlyDeadline = await create(tenant, {slaHours: 1});
  assert.equal(earlyDeadline.status, 400);
  assert.equal(earlyDeadline.body.code, "TICKET_DEADLINE_POLICY");
  assert.equal(oldClient.body.item.slaHours, ticket.slaHours);
  const staff = await create(f.manager, { priority: "low" });
  assert.equal(staff.status, 201, JSON.stringify(staff.body));
  assert.equal(staff.body.item.priority, "low");
  const route = "/api/tickets/" + ticket.id;
  const classify = { priority: "urgent", updatedAt: ticket.updatedAt };
  for (const actor of [tenant, f.worker]) {
    const attempt = await call(route, actor, "PUT", classify);
    assert.ok([403, 404].includes(attempt.status), JSON.stringify(attempt.body));
  }
  const other = await create(tenant, {unitId:f.otherUnit.id, leaseId:f.otherLease.id});
  assert.equal(other.status, 201, JSON.stringify(other.body));
  const foreign = await call("/api/tickets/" + other.body.item.id, f.manager, "PUT", {
    priority: "high", updatedAt: other.body.item.updatedAt,
  });
  assert.ok([403,404].includes(foreign.status), JSON.stringify(foreign.body));
  const updated = await call(route, f.manager, "PUT", classify, "priority-classification-1");
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.item.priority, "urgent");
  assert.notEqual(updated.body.item.updatedAt, ticket.updatedAt);
  const stale = await call(route, f.manager, "PUT", { ...classify, priority: "low" });
  assert.equal(stale.status, 409);
  const replay = await call(route, f.manager, "PUT", classify, "priority-classification-1");
  assert.equal(replay.replayed, "true");
  const state = await pg.readState();
  const stored = state.tickets.find(row => row.id === ticket.id);
  const policy = stored.ticket_type_snapshot.sla;
  const track = state.ticket_sla_tracks.find(row => row.ticketId === ticket.id);
  const deadline = minutes => new Date(Date.parse(stored.created_at) + minutes * 60000).toISOString();
  assert.equal(track.reactionBaseDueAt, deadline(policy.reactionMinutes.urgent));
  assert.equal(track.completionBaseDueAt, deadline(policy.completionMinutes.urgent));
  const history = state.ticket_history.filter(row => row.ticket_id === ticket.id);
  assert.deepEqual(history.filter(row => row.type === "priority_changed").map(row => row.created_by), [f.manager.id]);
  assert.equal(history.filter(row => row.type === "sla_recalculated").length, 1);
  const events = state.notification_events.filter(row => row.entity_id === ticket.id && row.type === "ticket_updated");
  assert.equal(events.length, 1);
  assert.match(events[0].message, /приоритет/);
  assert.ok(state.notification_deliveries.some(row => row.notification_id === events[0].id && row.recipient_user_id === tenant.id));
});
