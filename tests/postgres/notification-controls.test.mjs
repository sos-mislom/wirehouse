import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { openDatabase } from "../../apps/api/src/persistence/database.js";
import { createNotificationsService } from "../../apps/api/src/services/notifications.js";
import { createFixtureAccessToken as createToken } from "../session-fixtures.mjs";

const preferences = (value) => ({
  categories: Object.fromEntries(
    ["tickets", "messages", "readings", "billing", "documents"].map((key) => [
      key,
      { push: value, email: value },
    ]),
  ),
});
const currentPreferences = (value) => ({
  categories: {
    ...preferences(value).categories,
    announcements: { push: value, email: value },
  },
});
function seed(t) {
  const f = fixture();
  t.after(f.cleanup);
  f.ticket = f.db.createTicket({
    unitId: f.unit.id,
    leaseId: f.lease.id,
    tenantId: f.tenant.id,
    createdBy: f.manager.id,
    assignedTo: f.worker.id,
    category: "other",
    priority: "medium",
    title: "Проверка очереди",
    description: "",
  });
  return f;
}

test(
  "PostgreSQL persists preferences and postcommit attempts; rollback sends nothing; restart drains only unclaimed work",
  { timeout: 180000 },
  async (t) => {
    const f = seed(t),
      pg = await postgresFixture(f.db.data);
    const db = await openDatabase({ databaseUrl: pg.url });
    t.after(async () => {
      await db.close();
      await pg.cleanup();
    });
    let sends = 0;
    const push = {
      enabled: true,
      send: async () => {
        const { rows } = await pg.pool.query(
          "SELECT status FROM warehouse.notification_attempts ORDER BY _sequence DESC LIMIT 1",
        );
        assert.equal(
          rows[0].status,
          "sending",
          "The claim must be durable before provider IO",
        );
        sends++;
        return {
          sent: 1,
          removed: 0,
          results: [{ provider: "fcm", status: "accepted" }],
        };
      },
    };
    const service = createNotificationsService({
      db,
      push,
      sendEmail: async () => assert.fail("No SMTP"),
      deliveryConfig: { smtpHost: "", notificationChannels: [] },
    });
    const notify = () =>
      service.notifyTicketEvent({
        ticket: f.ticket,
        type: "ticket_updated",
        title: "Обновление",
        message: "Не для провайдера",
        actor: f.manager,
      });
    await assert.rejects(
      db.requestScope({}, async () => {
        await notify();
        throw new Error("rollback-test");
      }),
      /rollback-test/,
    );
    assert.equal(sends, 0);
    assert.equal(
      (
        await pg.pool.query(
          "SELECT count(*)::int n FROM warehouse.notification_events",
        )
      ).rows[0].n,
      0,
    );
    await db.requestScope({}, async () => {
      db.saveNotificationPreferences(f.worker.id, preferences(false));
      await notify();
    });
    await service.drainNotificationDeliveries();
    let state = await pg.readState();
    assert.deepEqual(
      state.notification_preferences
        .filter((r) => r.userId === f.worker.id)
        .map((r) => [r.push, r.email]),
      Array.from({ length: 5 }, () => [false, false]),
    );
    assert.deepEqual(
      await db.requestScope({ readOnly: true }, () => db.getNotificationPreferences(f.worker.id)),
      { categories: { ...preferences(false).categories, announcements: { push: true, email: true } } },
      "Legacy direct preferences retain all five saved categories while the new topic defaults on",
    );
    assert.equal(
      state.notification_deliveries.find(
        (r) => r.channel === "push" && r.recipient_user_id === f.worker.id,
      ).error,
      "PREFERENCE_DISABLED",
    );
    assert.equal(
      state.notification_deliveries.filter(
        (r) => r.channel === "in_app" && r.recipient_user_id === f.worker.id,
      ).length,
      1,
    );
    const completedSends = sends;
    const restarted = createNotificationsService({
      db,
      push,
      sendEmail: async () => assert.fail("No SMTP"),
      deliveryConfig: { smtpHost: "", notificationChannels: [] },
    });
    await restarted.drainNotificationDeliveries();
    assert.equal(sends, completedSends);
    await db.requestScope({}, async () => {
      db.createNotification({
        type: "ticket_updated",
        title: "В очереди",
        message: "",
        entityType: "ticket",
        entityId: f.ticket.id,
        deliveries: [
          { channel: "in_app", userId: f.admin.id },
          { channel: "push", userId: f.admin.id, status: "pending" },
        ],
      });
    });
    await restarted.drainNotificationDeliveries();
    assert.equal(sends, completedSends + 1);
    state = await pg.readState();
    assert.ok(
      state.notification_attempts.every(
        (r) => r.status === "accepted" && r.finishedAt,
      ),
    );
    assert.equal(
      JSON.stringify(state.notification_attempts).includes("Не для провайдера"),
      false,
    );
  },
);

test(
  "HTTP users can change only their external preferences; delivery history is administrator-only and redacts legacy errors",
  { timeout: 180000 },
  async (t) => {
    const f = seed(t),
      pg = await postgresFixture(f.db.data);
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise((resolve) => socket.close(resolve));
    const secret = "notification-controls-test-secret";
    const child = spawn(process.execPath, ["apps/api/src/index.js"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL: pg.url,
        JWT_ACCESS_SECRET: secret,
        API_HOST: "127.0.0.1",
        API_PORT: String(port),
        NODE_ENV: "test",
        EXCHANGE_ENVIRONMENT: "test",
        REDIS_URL: "",
        TELEGRAM_BOT_TOKEN: "",
        VK_GROUP_TOKEN: "",
        FCM_SERVICE_ACCOUNT_FILE: "",
        FCM_SERVICE_ACCOUNT_JSON: "",
        APNS_PRIVATE_KEY_FILE: "",
        APNS_PRIVATE_KEY: "",
        APNS_KEY_ID: "",
        APNS_TEAM_ID: "",
        SMTP_HOST: "",
        NOTIFICATION_CHANNELS: "in_app",
        SERVE_WEB: "false",
      },
    });
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill();
        await once(child, "exit");
      }
      await pg.cleanup();
    });
    let error = "";
    child.stderr.on("data", (chunk) => {
      error += chunk;
    });
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      if (child.exitCode !== null)
        assert.fail(`Fixture API exited: ${error.slice(-1000)}`);
      try {
        if (
          (await fetch(base + "/health", { signal: AbortSignal.timeout(2000) }))
            .ok
        ) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, "Fixture API must be healthy before requests");
    const request = async (actor, path, method = "GET", body) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          Authorization: `Bearer ${createToken({ sub: actor.id, role: actor.role }, secret)}`,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    };
    let result = await request(f.worker, "/api/notifications/preferences");
    assert.equal(result.status, 200);
    assert.equal(result.body.inboxRequired, true);
    assert.equal(result.body.channels.emailAvailable, false);
    assert.deepEqual(result.body.categories, currentPreferences(true).categories);
    result = await request(
      f.worker,
      "/api/notifications/preferences",
      "PUT",
      preferences(false),
    );
    assert.equal(result.status, 200);
    assert.deepEqual(
      (await request(f.worker, "/api/notifications/preferences")).body
        .categories,
      { ...preferences(false).categories, announcements: { push: true, email: true } },
      "The old five-topic payload changes exactly the old values; announcements defaults on",
    );
    assert.deepEqual(
      (await request(f.admin, "/api/notifications/preferences")).body
        .categories,
      currentPreferences(true).categories,
    );
    result = await request(f.worker, "/api/notifications/preferences", "PUT", currentPreferences(false));
    assert.equal(result.status, 200);
    const mutedReadback = await request(f.worker, "/api/notifications/preferences");
    assert.deepEqual(
      mutedReadback.body.categories,
      currentPreferences(false).categories,
      "The new topic can be explicitly muted without changing the mandatory inbox",
    );
    assert.equal(mutedReadback.body.inboxRequired, true);
    assert.deepEqual(
      (await pg.pool.query("SELECT push,email FROM warehouse.notification_preferences WHERE user_id=$1 AND category='announcements'", [f.worker.id])).rows,
      [{ push: false, email: false }],
      "Explicit announcements policy survives actual SQL persistence",
    );
    assert.deepEqual(
      (await request(f.admin, "/api/notifications/preferences")).body.categories,
      currentPreferences(true).categories,
      "Another user's defaults remain unchanged",
    );
    assert.equal(
      (
        await request(f.worker, "/api/notifications/preferences", "PUT", {
          ...preferences(false),
          userId: f.admin.id,
        })
      ).status,
      400,
    );
    assert.equal(
      (await request(f.worker, "/api/notifications/deliveries")).status,
      403,
    );
    await pg.pool.query(
      "INSERT INTO warehouse.notification_events(id,type,title,message,created_at) VALUES('controls-event','ticket_updated','Private Name','Private Body',now())",
    );
    await pg.pool.query(
      "INSERT INTO warehouse.notification_deliveries(id,notification_id,channel,recipient_user_id,status,attempts,error,created_at,updated_at) VALUES('controls-delivery','controls-event','email',$1,'failed',1,'private@example.com token=secret',now(),now())",
      [f.worker.id],
    );
    result = await request(
      f.admin,
      "/api/notifications/deliveries?status=failed&channel=email",
    );
    assert.equal(result.status, 200);
    assert.equal(result.body.items.length, 1);
    assert.equal(result.body.items[0].errorCode, "LEGACY_DELIVERY_FAILURE");
    const serialized = JSON.stringify(result.body);
    for (const forbidden of [
      "Private Name",
      "Private Body",
      "private@example.com",
      "token=secret",
      "recipient_user_id",
    ])
      assert.equal(serialized.includes(forbidden), false);
  },
);
