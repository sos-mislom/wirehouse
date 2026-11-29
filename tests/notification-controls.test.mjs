import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { createNotificationsService } from "../apps/api/src/services/notifications.js";
import { notificationPreferenceInput } from "../packages/contracts/src/notifications.ts";
import {
  saveSource,
  saveAccount,
  processExchange,
} from "../apps/api/src/domain/accounting.js";
import { canReadNotification } from "../apps/api/src/domain/notification-access.js";
import { registerDocument } from "../apps/api/src/domain/documents.js";

const preferences = (enabled) => ({
  categories: Object.fromEntries(
    ["tickets", "messages", "readings", "billing", "documents", 'announcements'].map((key) => [
      key,
      { push: enabled, email: enabled },
    ]),
  ),
});
function setup(t, overrides = {}) {
  const f = fixture();
  t.after(f.cleanup);
  const callbacks = [];
  f.db.afterCommit = (fn) => callbacks.push(fn);
  const sent = [];
  const push = {
    enabled: true,
    send: async (value) => {
      sent.push(value);
      return {
        sent: 1,
        removed: 0,
        results: [{ provider: "fcm", status: "accepted" }],
      };
    },
  };
  const service = createNotificationsService({
    db: f.db,
    push,
    sendEmail: async () => assert.fail("No external SMTP"),
    deliveryConfig: { smtpHost: "", notificationChannels: [] },
    ...overrides,
  });
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    leaseId: f.lease.id,
    tenantId: f.tenant.id,
    createdBy: f.manager.id,
    assignedTo: f.worker.id,
    category: "other",
    priority: "medium",
    title: "Проверка оповещений",
    description: "",
  });
  return { ...f, service, callbacks, sent, ticket };
}
const notify = (f, extra = {}) =>
  f.service.notifyTicketEvent({
    ticket: f.ticket,
    type: "ticket_comment_added",
    title: "Новое сообщение",
    message: "Приватный текст",
    actor: f.manager,
    ...extra,
  });

test("External mutes persist, cannot change mandatory inbox, and exclude the actor in every channel", async (t) => {
  const f = setup(t);
  f.db.saveNotificationPreferences(
    f.worker.id,
    notificationPreferenceInput.parse(preferences(false)),
  );
  await notify(f);
  assert.equal(f.db.listNotificationsForUser(f.worker.id).length, 1);
  assert.equal(f.db.listNotificationsForUser(f.manager.id).length, 0);
  const push = f.db.data.notification_deliveries.find(
    (r) => r.recipient_user_id === f.worker.id && r.channel === "push",
  );
  assert.equal(push.status, "skipped");
  assert.equal(push.error, "PREFERENCE_DISABLED");
  assert.deepEqual(
    f.db.getNotificationPreferences(f.worker.id),
    preferences(false),
  );
  assert.equal(
    notificationPreferenceInput.safeParse({
      ...preferences(true),
      userId: f.admin.id,
    }).success,
    false,
  );
  assert.equal(
    notificationPreferenceInput.safeParse({
      ...preferences(true),
      inbox: false,
    }).success,
    false,
  );
});

test("External IO happens after commit, has durable acceptance, and completed deliveries never resend", async (t) => {
  const f = setup(t);
  await notify(f);
  assert.equal(f.sent.length, 0);
  assert.ok(f.callbacks.length);
  await f.service.drainNotificationDeliveries();
  assert.ok(f.sent.length > 0);
  const attempts = f.db.data.notification_attempts;
  assert.ok(attempts.length > 0);
  assert.ok(
    attempts.every((row) => row.status === "accepted" && row.finishedAt),
  );
  const count = f.sent.length;
  await f.service.drainNotificationDeliveries();
  assert.equal(f.sent.length, count);
  assert.ok(
    f.sent.every(
      (r) =>
        r.report === true &&
        !Object.hasOwn(r, "body") &&
        !Object.hasOwn(r, "title"),
    ),
  );
});

test("Delivery rechecks access and a mute changed after the business event, without exposing historical content", async (t) => {
  const f = setup(t);
  await notify(f);
  for (const assignment of f.db.data.user_assignments.filter(
    (a) => a.userId === f.worker.id,
  ))
    assignment.revokedAt = new Date().toISOString();
  f.db.saveNotificationPreferences(f.admin.id, preferences(false));
  await f.service.drainNotificationDeliveries();
  const worker = f.db.data.notification_deliveries.find(
    (r) => r.recipient_user_id === f.worker.id && r.channel === "push",
  );
  assert.equal(worker.status, "skipped");
  assert.equal(worker.error, "ACCESS_REVOKED");
  assert.equal(
    f.sent.some(
      (r) => r.userIds.includes(f.worker.id) || r.userIds.includes(f.admin.id),
    ),
    false,
  );
});

test("Provider uncertainty is durable and never automatically retried", async (t) => {
  let calls = 0;
  const f = setup(t, {
    push: {
      enabled: true,
      send: async () => {
        calls++;
        throw new Error("token-private@example.com");
      },
    },
  });
  await notify(f);
  await f.service.drainNotificationDeliveries();
  const before = calls;
  assert.ok(before > 0);
  assert.ok(
    f.db.data.notification_attempts.every(
      (r) =>
        r.status === "unknown" && r.errorCode === "TRANSPORT_OUTCOME_UNKNOWN",
    ),
  );
  assert.equal(
    JSON.stringify(f.db.data.notification_attempts).includes(
      "private@example.com",
    ),
    false,
  );
  await f.service.drainNotificationDeliveries();
  assert.equal(calls, before);
});

test("An interrupted claimed delivery becomes explicitly unknown and never sends again after restart", async (t) => {
  const f = setup(t);
  await notify(f);
  const delivery = f.db.data.notification_deliveries.find(
    (r) => r.channel === "push" && r.recipient_user_id === f.worker.id,
  );
  const claimed = f.db.claimNotificationDelivery(delivery.id);
  f.db.getById("notification_attempts", claimed.attemptId).createdAt =
    "2020-01-01T00:00:00.000Z";
  await f.service.drainNotificationDeliveries();
  assert.equal(
    f.db.getById("notification_attempts", claimed.attemptId).status,
    "unknown",
  );
  assert.equal(
    f.db.getById("notification_deliveries", delivery.id).error,
    "PROCESS_INTERRUPTED",
  );
  assert.equal(
    f.sent.some((r) => r.userIds.includes(f.worker.id)),
    false,
  );
});

test("Internal comments never create tenant inbox, email or push deliveries even with a readable ticket", async (t) => {
  const f = setup(t);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  await notify(f, { audience: "internal" });
  assert.equal(
    f.db.data.notification_deliveries.some(
      (r) => r.recipient_user_id === tenant.id,
    ),
    false,
  );
  assert.equal(f.db.listNotificationsForUser(f.worker.id).length, 1);
  const internal = f.db.data.notification_events.find(
    (r) => r.audience === "internal",
  );
  const formerStaff = { ...f.worker, role: "tenant" };
  assert.equal(
    canReadNotification(f.db, formerStaff, {
      entityType: "ticket",
      entityId: f.ticket.id,
      audience: "client",
    }),
    true,
  );
  assert.equal(
    canReadNotification(f.db, formerStaff, {
      entityType: "ticket",
      entityId: f.ticket.id,
      audience: internal.audience,
    }),
    false,
    "A historical staff delivery does not become client-visible after a role change",
  );
  await f.service.drainNotificationDeliveries();
  assert.equal(
    f.sent.some((r) => r.userIds.includes(tenant.id)),
    false,
  );
  await notify(f, { audience: "client" });
  assert.equal(f.db.listNotificationsForUser(tenant.id).length, 1);
});

test("Changed source statements generate one period-authorized event per source version, with no duplicate replay", async (t) => {
  const f = setup(t);
  const source = saveSource(f.db, f.admin, null, {
    name: "Учёт",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: "notice-account",
    number: "101",
    status: "active",
    validFrom: "2020-01-01",
    validTo: null,
  });
  const period = new Date().toISOString().slice(0, 7);
  const inbox = processExchange(
    f.db,
    source.id,
    {
      messageId: "notice-source-version-1",
      environment: "test",
      schemaVersion: 1,
      kind: "statements",
      items: [
        {
          externalId: "notice-statement",
          accountExternalId: account.externalId,
          period,
          opening: 0,
          charged: 100,
          paid: 0,
          closing: 100,
          lines: [],
          version: 1,
          asOf: new Date().toISOString(),
        },
      ],
    },
    "test",
  );
  assert.equal(inbox.status, "applied");
  const statement = f.db.data.account_statements.find(
    (r) => r.accountId === account.id,
  );
  const input = {
    changes: [{ statementId: statement.id, version: 1 }],
    actorId: f.admin.id,
  };
  await f.service.notifyStatementChanges(input);
  await f.service.notifyStatementChanges(input);
  assert.equal(
    f.db.data.notification_events.filter((r) => r.entity_id === statement.id)
      .length,
    1,
  );
  assert.equal(
    f.db
      .listNotificationsForUser(f.admin.id)
      .some((r) => r.entity_id === statement.id),
    false,
  );
  assert.equal(
    canReadNotification(f.db, f.worker, {
      entityType: "account_statement",
      entityId: statement.id,
    }),
    false,
  );
  assert.equal(
    canReadNotification(f.db, f.manager, {
      entityType: "account_statement",
      entityId: statement.id,
    }),
    true,
  );
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const grant = f.db.data.user_assignments.find((r) => r.userId === tenant.id);
  for (const row of f.db.data.user_assignments.filter(
    (r) => r.userId === tenant.id,
  ))
    row.revokedAt = new Date().toISOString();
  f.db.data.user_assignments.push({
    ...grant,
    id: crypto.randomUUID(),
    scopeType: "account",
    scopeId: account.id,
    revokedAt: null,
  });
  assert.equal(
    canReadNotification(f.db, tenant, {
      entityType: "account_statement",
      entityId: statement.id,
    }),
    true,
    "An explicit account-only financial grant is sufficient",
  );
  await f.service.notifyStatementChanges({
    changes: [{ statementId: statement.id, version: 0 }],
  });
  assert.equal(
    f.db.data.notification_events.filter((r) => r.entity_id === statement.id)
      .length,
    1,
  );
});

test("Document events retain document ACL, exclude photo uploads and deduplicate immutable revisions", async (t) => {
  const f = setup(t);
  const document = registerDocument(
    f.db,
    f.manager,
    {
      name: "Паспорт оборудования",
      category: "instruction",
      fileName: "passport.pdf",
      mimeType: "application/pdf",
      links: [{ entityType: "units", entityId: f.unit.id, phase: "general" }],
    },
    "private.pdf",
    42,
  );
  await f.service.notifyDocumentChanges({
    documentId: document.id,
    version: 1,
    actorId: f.manager.id,
  });
  await f.service.notifyDocumentChanges({
    documentId: document.id,
    version: 1,
    actorId: f.manager.id,
  });
  assert.equal(
    f.db.data.notification_events.filter((r) => r.entity_id === document.id)
      .length,
    1,
  );
  assert.equal(
    f.db
      .listNotificationsForUser(f.manager.id)
      .some((r) => r.entity_id === document.id),
    false,
  );
  assert.equal(
    canReadNotification(f.db, f.admin, {
      entityType: "document",
      entityId: document.id,
    }),
    true,
  );
  f.db.getById("entity_documents", document.id).category = "photo";
  await f.service.notifyDocumentChanges({
    documentId: document.id,
    version: 2,
    actorId: f.manager.id,
  });
  assert.equal(
    f.db.data.notification_events.filter((r) => r.entity_id === document.id)
      .length,
    1,
  );
});
