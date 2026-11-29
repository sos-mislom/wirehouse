import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { fixture } from "./fixtures.mjs";
import {
  resolveCommentAudience,
  canReadCommentAudience,
} from "../apps/api/src/domain/comment-audience.js";
import { presentTicket } from "../apps/api/src/domain/ticket-view.js";
import { createTicketsRoutes } from "../apps/api/src/routes/tickets.js";
import { createNormalizersService } from "../apps/api/src/services/normalizers.js";
import { authorizeIdempotentReplay } from "../apps/api/src/http/idempotency.js";
import { encodeRow } from "../apps/api/src/persistence/schema.js";
import {
  snapshotComment,
  clearSubmittedComment,
} from "../apps/web/src/shared/comment-composer.ts";
import { contextCan } from "../apps/api/src/domain/context-access.js";

function ticketFixture(t) {
  const f = fixture();
  t.after(f.cleanup);
  const tenantUser = f.db.getTenantPortalUser(f.tenant.id);
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    tenantId: f.tenant.id,
    leaseId: f.lease.id,
    assignedTo: f.worker.id,
    createdBy: tenantUser.id,
    category: "electrical",
    priority: "medium",
    title: "Освещение",
    description: "Проверка света",
  });
  return { ...f, tenantUser, ticket };
}
test("New staff comments are internal; tenants can write only shared comments", () => {
  assert.equal(resolveCommentAudience({ role: "manager" }), "internal");
  assert.equal(resolveCommentAudience({ role: "worker" }), "internal");
  assert.equal(resolveCommentAudience({ role: "tenant" }), "client");
  assert.throws(
    () => resolveCommentAudience({ role: "tenant" }, "internal"),
    (e) => e.status === 403,
  );
  assert.throws(
    () => resolveCommentAudience({ role: "admin" }, "public"),
    (e) => e.status === 400,
  );
  assert.equal(canReadCommentAudience({ role: "tenant" }, {}), true);
  assert.equal(
    canReadCommentAudience(
      { role: "tenant" },
      { audience: "internal", authorId: "same-user" },
    ),
    false,
  );
});
test("Audience filters messages and counts without exposing internal activity as a client update", (t) => {
  const f = ticketFixture(t),
    original = f.db.getTicket(f.ticket.id).updated_at;
  const note = f.db.createTicketComment({
    ticketId: f.ticket.id,
    authorId: f.manager.id,
    content: "Служебная стоимость",
  });
  assert.equal(note.audience, "internal");
  assert.equal(f.db.getTicket(f.ticket.id).updated_at, original);
  f.db.createTicketComment({
    ticketId: f.ticket.id,
    authorId: f.manager.id,
    content: "Приедем к десяти",
    audience: "client",
  });
  f.db.createTicketComment({
    ticketId: f.ticket.id,
    authorId: f.tenantUser.id,
    content: "Буду ждать",
  });
  assert.equal(f.db.listTicketComments(f.ticket.id, f.manager).length, 3);
  assert.deepEqual(
    f.db.listTicketComments(f.ticket.id, f.tenantUser).map((x) => x.audience),
    ["client", "client"],
  );
  const ticket = { id: f.ticket.id, commentCount: 3, workLogs: [] };
  assert.equal(presentTicket(f.db, f.tenantUser, ticket).commentCount, 2);
  assert.equal(presentTicket(f.db, f.worker, ticket).commentCount, 3);
  assert.throws(
    () =>
      f.db.createTicketComment({
        ticketId: f.ticket.id,
        authorId: f.tenantUser.id,
        content: "Недоступно",
        audience: "internal",
      }),
    (e) => e.status === 403,
  );
  assert.equal(f.db.listTicketComments(f.ticket.id).length, 3);
});
test("Actual comment routes recheck the ticket ACL, reject internal tenant writes and skip all client delivery", async (t) => {
  const f = ticketFixture(t),
    normalizers = createNormalizersService({}),
    notices = [],
    deliveries = [];
  let actor = f.manager;
  const response = (status) => (res, body) =>
    Object.assign(res, { status, body });
  const route = createTicketsRoutes({
    db: f.db,
    requireAuth: () => actor,
    getTicketForUser: (u, id) =>
      u.id === f.admin.id ||
      u.id === f.manager.id ||
      u.id === f.worker.id ||
      u.id === f.tenantUser.id
        ? f.db.getTicket(id)
        : null,
    ok: response(200),
    created: response(201),
    forbidden: (res) => response(403)(res, {}),
    notFound: (res) => response(404)(res, {}),
    badRequest: (res, error) => response(400)(res, { error }),
    conflict: (res, e) => response(e.status ?? 409)(res, { error: e.message }),
    validateRequired: (body, keys) => keys.find((k) => !body[k]),
    normalizeTicketComment: normalizers.normalizeTicketComment,
    hydrateTicketComment: (id, cid) =>
      f.db
        .listTicketComments(id)
        .map(normalizers.normalizeTicketComment)
        .find((c) => c.id === cid),
    deliverTicketCommentToTenant: async (input) => {
      deliveries.push(input);
      return { delivered: true, channels: ["telegram"], errors: [] };
    },
    notifyTicketEvent: async (input) => notices.push(input),
  });
  const call = async (method, body) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method;
    req.url = `/api/tickets/${f.ticket.id}/comments`;
    req.headers = { "content-type": "application/json" };
    const res = {};
    await route(req, res, new URL(req.url, "http://localhost"));
    return res;
  };
  const internal = await call("POST", { content: "Закрытая заметка" });
  assert.equal(internal.status, 201);
  assert.equal(internal.body.item.audience, "internal");
  assert.equal(deliveries.length, 0);
  assert.equal(notices[0].audience, "internal");
  assert.equal(notices[0].includeTenant, false);
  assert.equal(notices[0].commentId, internal.body.item.id);
  actor = f.tenantUser;
  assert.equal((await call("GET")).body.items.length, 0);
  assert.equal(
    (await call("POST", { content: "Нельзя", audience: "internal" })).status,
    403,
  );
  assert.equal(notices.length, 1);
  actor = f.manager;
  assert.equal(
    (await call("POST", { content: "Открытая реплика", audience: "client" }))
      .status,
    201,
  );
  assert.equal(deliveries.length, 1);
  actor = f.tenantUser;
  assert.equal((await call("GET")).body.items.length, 1);
  const foreign = f.db.createUser({
    fullName: "Чужой исполнитель",
    email: "other-worker@private.invalid",
    password: "not-for-delivery",
    role: "worker",
    propertyId: f.other.id,
  });
  actor = foreign;
  assert.equal((await call("POST", { content: "Чужая заметка" })).status, 403);
});
test("Idempotency receipt never reveals an old internal message after a staff account becomes tenant", (t) => {
  const f = ticketFixture(t),
    internal = f.db.createTicketComment({
      ticketId: f.ticket.id,
      authorId: f.manager.id,
      content: "Служебное",
    });
  const request = { method: "POST" },
    url = new URL(`/api/tickets/${f.ticket.id}/comments`, "http://localhost");
  assert.doesNotThrow(() =>
    authorizeIdempotentReplay(
      f.db,
      f.manager,
      request,
      url,
      JSON.stringify({ item: { id: internal.id, audience: "internal" } }),
    ),
  );
  const changed = f.db.getById("users", f.manager.id);
  changed.role = "tenant";
  changed.permissions = null;
  changed.tenant_id = f.tenant.id;
  f.db.data.user_assignments = f.db.data.user_assignments.filter(
    (a) => a.userId !== changed.id,
  );
  const grant = f.db.data.user_assignments.find(
    (a) => a.userId === f.tenantUser.id && a.scopeId === f.lease.id,
  );
  f.db.data.user_assignments.push({
    ...grant,
    id: "new-tenant-grant",
    userId: changed.id,
  });
  assert.equal(
    contextCan(f.db, changed, "tickets.write", "tickets", f.ticket.id),
    true,
  );
  assert.throws(
    () =>
      authorizeIdempotentReplay(
        f.db,
        changed,
        request,
        url,
        JSON.stringify({ item: { id: internal.id, audience: "client" } }),
      ),
    (e) => e.status === 403,
  );
  assert.equal(
    f.db
      .listTicketComments(f.ticket.id, changed)
      .some((c) => c.id === internal.id),
    false,
  );
});
test("Legacy storage stays client and a queued audience is an immutable snapshot", () => {
  const values = encodeRow("ticket_comments", {
    id: "one",
    ticket_id: "ticket",
    author_id: "author",
    content: "Old",
    source_channel: "web",
    created_at: "2026-11-29T10:00:00Z",
  });
  assert.ok(values.includes("client"));
  const draft = { content: "Для инженера", audience: "internal" },
    snapshot = snapshotComment(draft, "worker");
  draft.audience = "client";
  draft.content = "Для арендатора";
  assert.deepEqual(snapshot, { content: "Для инженера", audience: "internal" });
  assert.deepEqual(
    snapshotComment({ content: "Ответ", audience: "internal" }, "tenant"),
    { content: "Ответ", audience: "client" },
  );
  assert.deepEqual(clearSubmittedComment(draft, snapshot), draft);
  assert.equal(clearSubmittedComment(snapshot, snapshot).content, "");
});
