import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test(
  "Preview-confirmed building broadcast is atomic, persisted, current-ACL filtered and idempotent over real HTTP/PostgreSQL",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    const outsider = f.db.createUser({
      fullName: "Другой диспетчер",
      role: "manager",
      propertyId: f.other.id,
      email: "outside-broadcast@example.test",
      password: "test-password-123",
    });
    const building = f.db.data.buildings.find(
      (b) => b.propertyId === f.property.id && b.name === f.unit.building,
    );
    const { pg, call } = await startBusinessHttp(t, f);
    const body = {
      propertyId: f.property.id,
      name: "Промывка водоснабжения",
      content: "В четверг с 10 до 12 часов.",
      tone: "warning",
      audience: "tenants",
      filters: {
        buildingIds: [building.id],
        roles: ["tenant"],
        userIds: [tenant.id],
      },
    };
    const options = await call(
      `/api/announcements/options?propertyId=${f.property.id}`,
      f.manager,
    );
    assert.equal(options.status, 200, JSON.stringify(options.body));
    assert.ok(options.body.users.some((u) => u.id === tenant.id));
    assert.ok(!options.body.users.some((u) => u.id === outsider.id));
    assert.ok(options.body.users.every((u) => !("email" in u)));
    const denied = await call(
      "/api/announcements/preview",
      outsider,
      "POST",
      body,
    );
    assert.equal(denied.status, 403);
    const preview = await call(
      "/api/announcements/preview",
      f.manager,
      "POST",
      body,
    );
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.count, 1);
    assert.deepEqual(
      preview.body.recipients.map((u) => u.id),
      [tenant.id],
    );
    const invalid = await call(
      "/api/operations/news",
      f.manager,
      "POST",
      { ...body, sendNow: true, previewHash: "0".repeat(64) },
      "broadcast-invalid",
    );
    assert.equal(invalid.status, 409);
    let state = await pg.readState();
    assert.equal(state.announcements.length, 0);
    assert.equal(state.notification_events.length, 0);
    const sent = await call(
      "/api/operations/news",
      f.manager,
      "POST",
      {
        ...body,
        published: false,
        sendNow: true,
        previewHash: preview.body.hash,
      },
      "broadcast-real-one",
    );
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const replay = await call(
      "/api/operations/news",
      f.manager,
      "POST",
      {
        ...body,
        published: false,
        sendNow: true,
        previewHash: preview.body.hash,
      },
      "broadcast-real-one",
    );
    assert.equal(replay.status, 201);
    assert.equal(replay.replayed, "true");
    const id = sent.body.item.id;
    const detail = await call(`/api/announcements/${id}`, tenant);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.item.content, body.content);
    assert.ok(!("recipientIds" in detail.body.item));
    const hidden = await call(`/api/announcements/${id}`, f.worker);
    assert.equal(hidden.status, 404);
    const inbox = await call("/api/notifications", tenant);
    assert.equal(inbox.status, 200);
    const event = inbox.body.items.find(
      (n) => n.entityType === "announcement" && n.entityId === id,
    );
    assert.ok(event);
    assert.equal(event.type, "announcement_published");
    const staffInbox = await call("/api/notifications", f.worker);
    assert.ok(!staffInbox.body.items.some((n) => n.entityId === id));
    state = await pg.readState();
    assert.equal(state.announcements.length, 1);
    assert.equal(state.announcements[0].publicationRevision, 1);
    assert.deepEqual(state.announcements[0].recipientIds, [tenant.id]);
    assert.equal(
      state.notification_events.filter((n) => n.entity_id === id).length,
      1,
    );
    assert.equal(
      state.audit_log.filter((a) => a.action === "announcement_published")
        .length,
      1,
    );
    const mutate = await call(
      `/api/operations/news/${id}`,
      f.manager,
      "PUT",
      {
        ...body,
        updatedAt: sent.body.item.updatedAt,
        content: "Обновлённый текст",
        sendNow: true,
        previewHash: preview.body.hash,
      },
      "broadcast-stale-preview",
    );
    assert.equal(mutate.status, 409);
    state = await pg.readState();
    assert.equal(state.announcements[0].content, body.content);
    // A recipient role/scope change must hide both saved receipt and target.
    const blocked = await call(
      `/api/users/${tenant.id}`,
      f.admin,
      "PUT",
      { isActive: false },
      "broadcast-block-user",
    );
    assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
    const revoked = await call(`/api/announcements/${id}`, tenant);
    assert.equal(revoked.status, 401);
    assert.equal(
      (await call(`/api/announcements/${id}`, outsider)).status,
      404,
    );
  },
);
