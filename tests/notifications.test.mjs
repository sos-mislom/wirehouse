import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { saveOperation } from "../apps/api/src/operations.js";
import { saveSource, saveAccount } from "../apps/api/src/domain/accounting.js";
import {
  saveReadingPeriod,
  submitReading,
} from "../apps/api/src/domain/readings.js";
import { createNotificationsService } from "../apps/api/src/services/notifications.js";
import { createQueriesService } from "../apps/api/src/services/queries.js";
import { createNormalizersService } from "../apps/api/src/services/normalizers.js";
import { createDomainUtilsService } from "../apps/api/src/services/domain-utils.js";
import { canReadNotification } from "../apps/api/src/domain/notification-access.js";

function setup(t) {
  const f = fixture();
  t.after(f.cleanup);
  const service = createNotificationsService({
    db: f.db,
    sendEmail: async () => assert.fail("No external email"),
  });
  const queries = createQueriesService({
    db: f.db,
    ...createNormalizersService({}),
    ...createDomainUtilsService({}),
  });
  return {
    ...f,
    service,
    queries,
    tenantUser: f.db.getTenantPortalUser(f.tenant.id),
  };
}

test("Persisted ticket events stay visible when work finishes, retain independent read state and obey revoked access", async (t) => {
  const f = setup(t);
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    leaseId: f.lease.id,
    tenantId: f.tenant.id,
    createdBy: f.manager.id,
    assignedTo: f.worker.id,
    category: "other",
    priority: "urgent",
    title: "Проверка",
    description: "",
  });
  await f.service.notifyTicketEvent({
    ticket,
    type: "ticket_created",
    title: "Заявка создана",
    message: "Создана",
    actor: f.manager,
  });
  let items = f.queries
    .buildDashboardResponse(f.worker)
    .notifications.filter((n) => n.entityId === ticket.id);
  assert.equal(
    items.length,
    1,
    "Generated state alert must not replace the actual delivery",
  );
  assert.equal(items[0].title, "Заявка создана");
  assert.ok(items[0].unread);
  const firstId = items[0].id;
  f.db.markNotificationRead({ userId: f.worker.id, deliveryId: firstId });
  assert.equal(
    f.db.markNotificationRead({ userId: f.manager.id, deliveryId: firstId }),
    null,
  );
  f.db.getById("tickets", ticket.id).status = "closed";
  await f.service.notifyTicketEvent({
    ticket: f.db.getById("tickets", ticket.id),
    type: "ticket_updated",
    title: "Заявка закрыта",
    message: "Закрыта",
    actor: f.manager,
  });
  items = f.queries
    .buildDashboardResponse(f.worker)
    .notifications.filter((n) => n.entityId === ticket.id);
  assert.equal(items.length, 2);
  assert.equal(items.find((n) => n.id === firstId).unread, false);
  assert.ok(items.find((n) => n.title === "Заявка закрыта").unread);
  assert.equal(
    f.queries
      .buildDashboardResponse(f.tenantUser)
      .notifications.filter((n) => n.entityId === ticket.id).length,
    2,
  );
  for (const a of f.db.data.user_assignments.filter(
    (a) => a.userId === f.worker.id,
  ))
    a.revokedAt = new Date().toISOString();
  assert.equal(
    f.queries
      .buildDashboardResponse(f.worker)
      .notifications.filter((n) => n.entityId === ticket.id).length,
    0,
  );
});

test("Reading events reach reviewer, responsible worker and entitled tenant, excluding same-property outsiders", async (t) => {
  const f = setup(t),
    today = new Date().toISOString().slice(0, 10);
  const source = saveSource(f.db, f.admin, null, {
    name: "Тест",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: "n-account",
    number: "101",
    status: "active",
    validFrom: "2020-01-01",
    validTo: null,
  });
  const meter = saveOperation(f.db, f.manager, "meters", null, {
    name: "Вода",
    propertyId: f.property.id,
    unitId: f.unit.id,
    resource: "water",
    scope: "individual",
    initialValue: 10,
    tariff: 1,
    active: true,
    responsibleId: f.worker.id,
  });
  const period = saveReadingPeriod(f.db, f.manager, {
    name: "Текущий месяц",
    propertyId: f.property.id,
    startsOn: today.slice(0, 7) + "-01",
    endsOn: today,
    photoRequired: false,
    thresholdPercent: 50,
  });
  const stranger = f.db.createUser({
    fullName: "Другой исполнитель",
    email: "other-worker@test.local",
    password: "test-password-123",
    role: "worker",
    propertyId: f.property.id,
  });
  const noScope = f.db.createUser({
    fullName: "Без назначения",
    email: "unassigned-notification@test.local",
    password: "test-password-123",
    role: "manager",
  });
  const otherTenant = f.db.createTenant({
    name: "Другой арендатор",
    inn: "9876543210",
    phone: "+79990000444",
    email: "other-tenant@test.local",
    contactName: "Контакт",
    riskLevel: "low",
  });
  const otherUnit = f.db.createUnit({
    propertyId: f.property.id,
    number: "102",
    floor: 1,
    area: 10,
    type: "office",
    status: "vacant",
  });
  f.db.createLease({
    tenantId: otherTenant.id,
    unitId: otherUnit.id,
    contractNumber: "N-2",
    stage: "active",
    startDate: today.slice(0, 4) + "-01-01",
    endDate: today.slice(0, 4) + "-12-31",
    ratePerSqm: 1,
    deposit: 0,
    indexationPct: 0,
  });
  const otherUser = f.db.getTenantPortalUser(otherTenant.id);
  const submission = submitReading(f.db, f.tenantUser, {
    meterId: meter.id,
    periodId: period.id,
    accountId: account.id,
    photoDocumentId: null,
    value: 12,
  });
  await f.service.notifyReadingEvent({
    submission,
    type: "reading_submitted",
    actor: f.tenantUser,
  });
  const eventsFor = (user) =>
    f.db
      .listNotificationsForUser(user.id)
      .filter((n) => n.entity_id === submission.id);
  for (const user of [f.admin, f.manager, f.worker])
    assert.equal(eventsFor(user).length, 1, user.role);
  assert.equal(
    eventsFor(f.tenantUser).length,
    0,
    "The sender does not receive their own submission alert",
  );
  for (const user of [stranger, noScope, otherUser])
    assert.equal(eventsFor(user).length, 0, user.full_name);
  const target = { entityType: "reading_submission", entityId: submission.id };
  assert.equal(canReadNotification(f.db, f.tenantUser, target), true);
  assert.equal(canReadNotification(f.db, otherUser, target), false);
  for (const a of f.db.data.user_assignments.filter(
    (a) => a.userId === f.tenantUser.id,
  ))
    a.revokedAt = new Date().toISOString();
  assert.equal(canReadNotification(f.db, f.tenantUser, target), false);
  assert.equal(
    f.queries
      .buildDashboardResponse(f.tenantUser)
      .notifications.some((n) => n.entityId === submission.id),
    false,
  );
});

test("Unknown or missing notification targets fail closed even with a previously saved delivery", (t) => {
  const f = setup(t);
  assert.equal(
    canReadNotification(f.db, f.admin, {
      entityType: "reading_submission",
      entityId: "missing",
    }),
    false,
  );
  assert.equal(
    canReadNotification(f.db, f.admin, {
      entityType: "ticket",
      entityId: "missing",
    }),
    false,
  );
  assert.equal(
    canReadNotification(f.db, f.admin, {
      entityType: "https://external.invalid",
      entityId: f.unit.id,
    }),
    false,
  );
});

test("Notification mapping preserves the stored event kind for comment navigation without inferring it from copy", () => {
  const { normalizeNotification } = createNormalizersService({});
  const row = {
    id: "event-id",
    delivery_id: "recipient-delivery-id",
    type: "ticket_comment_added",
    title: "Проверить освещение",
    message: "Результат проверки готов",
    entity_type: "ticket",
    entity_id: "ticket-id",
    created_at: "2026-11-28T18:00:00.000Z",
    unread: true,
  };
  const before = structuredClone(row);
  const item = normalizeNotification(row);
  assert.equal(item.type, "ticket_comment_added");
  assert.equal(item.id, "recipient-delivery-id");
  assert.equal(item.entityType, "ticket");
  assert.equal(item.entityId, "ticket-id");
  assert.deepEqual(row, before);
  const { type, ...legacy } = row;
  assert.equal(
    Object.hasOwn(
      normalizeNotification({ ...legacy, title: "Новый комментарий" }),
      "type",
    ),
    false,
  );
  assert.equal(
    Object.hasOwn(normalizeNotification({ ...row, type: {} }), "type"),
    false,
  );
});

test("The inbox shows recent events ahead of older critical notifications, including across time zones", () => {
  const { compareNotifications } = createDomainUtilsService({});
  const rows = [
    { id: "older", tone: "critical", createdAt: "2026-11-30T06:00:00Z", unread: true },
    { id: "middle", tone: "warning", createdAt: "2026-12-04T13:40:00+05:00", unread: true },
    { id: "latest", tone: "info", createdAt: "2026-12-04T08:42:00Z", unread: false },
    { id: "missing", tone: "critical", createdAt: null, unread: true },
  ];
  assert.deepEqual(rows.sort(compareNotifications).map(item => item.id), ["latest", "middle", "older", "missing"]);
});
