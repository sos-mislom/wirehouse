import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { createFixtureAccessToken as createToken } from "../session-fixtures.mjs";
import { saveOperation } from "../../apps/api/src/operations.js";
import {
  saveSource,
  saveAccount,
  saveExternalLink,
} from "../../apps/api/src/domain/accounting.js";
import { saveReadingPeriod } from "../../apps/api/src/domain/readings.js";

test("HTTP notifications persist real reading decisions and mobile task changes exactly once, independently of external push", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const secret = "notification-integration-secret",
    today = new Date().toISOString().slice(0, 10);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const foreign = f.db.createUser({
    fullName: "Другой объект",
    email: "notifications-foreign@test.local",
    password: "test-password-123",
    role: "manager",
    propertyId: f.other.id,
  });
  const source = saveSource(f.db, f.admin, null, {
    name: "Уведомления",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: "notification-account",
    number: "N-101",
    status: "active",
    validFrom: "2020-01-01",
    validTo: null,
  });
  const meter = saveOperation(f.db, f.manager, "meters", null, {
    name: "Проверка воды",
    propertyId: f.property.id,
    unitId: f.unit.id,
    scope: "individual",
    resource: "water",
    serialNumber: "N-101",
    tariff: 1,
    initialValue: 10,
    active: true,
    responsibleId: f.worker.id,
  });
  saveExternalLink(f.db, {
    sourceId: source.id,
    entityType: "meters",
    externalId: "notification-meter",
    localId: meter.id,
    version: 0,
  });
  const reviewMeter=saveOperation(f.db,f.manager,"meters",null,{
    name:"Холодная вода",propertyId:f.property.id,unitId:f.unit.id,resource:"water",
    scope:"individual",serialNumber:"N-102",tariff:1,initialValue:10,active:true,responsibleId:f.worker.id,
  });
  saveExternalLink(f.db,{sourceId:source.id,entityType:"meters",externalId:"meter-for-rejection",localId:reviewMeter.id,version:0});
  const period = saveReadingPeriod(f.db, f.manager, {
    name: "Текущий месяц",
    propertyId: f.property.id,
    startsOn: today.slice(0, 7) + "-01",
    endsOn: today,
    photoRequired: false,
    thresholdPercent: 50,
  });
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    leaseId: f.lease.id,
    tenantId: f.tenant.id,
    createdBy: f.manager.id,
    assignedTo: f.worker.id,
    category: "other",
    priority: "medium",
    title: "Задание для проверки уведомлений",
    description: "",
  });
  const pg = await postgresFixture(f.db.data);
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  let child,
    output = "";
  const stop = async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  };
  t.after(async () => {
    await stop();
    await pg.cleanup();
  });
  const start = async () => {
    child = spawn(process.execPath, ["apps/api/src/index.js"], {
      env: {
        ...process.env,
        API_HOST: "127.0.0.1",
        API_PORT: String(port),
        DATABASE_URL: pg.url,
        REDIS_URL: "",
        JWT_ACCESS_SECRET: secret,
        NOTIFICATION_CHANNELS: "in_app",
        TELEGRAM_BOT_TOKEN: "",
        VK_GROUP_TOKEN: "",
        SMTP_HOST: "",
        FCM_SERVICE_ACCOUNT_JSON: "",
        FCM_SERVICE_ACCOUNT_FILE: "",
        APNS_PRIVATE_KEY: "",
        APNS_PRIVATE_KEY_FILE: "",
        APNS_KEY_ID: "",
        APNS_TEAM_ID: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      try {
        if (
          (
            await fetch(`http://127.0.0.1:${port}/health`, {
              signal: AbortSignal.timeout(2000),
            })
          ).ok
        )
          return;
      } catch {}
      if (child.exitCode !== null) throw Error(output);
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error("Notification API health timeout: " + output);
  };
  const call = async (path, user = f.manager, method = "GET", body, key) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${createToken({ sub: user.id, role: user.role }, secret)}`,
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const inbox = async (user) => {
    const r = await call("/api/notifications", user);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.items;
  };
  await start();
  // A staff-entered reading notifies the tenant and responsible staff. The
  // submitting actor is intentionally excluded from their own notification.
  const submitted = await call("/api/readings/submissions", f.admin, "POST", {
    meterId: meter.id,
    periodId: period.id,
    accountId: account.id,
    photoDocumentId: null,
    value: 12,
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const reading = submitted.body.item;
  const submittedEvent = (
    await pg.pool.query(
      "SELECT id,created_by FROM warehouse.notification_events WHERE entity_id=$1 AND type='reading_submitted'",
      [reading.id],
    )
  ).rows;
  assert.equal(submittedEvent.length, 1);
  assert.equal(submittedEvent[0].created_by, f.admin.id);
  assert.equal(
    (await inbox(f.admin)).filter((n) => n.entityId === reading.id).length,
    0,
  );
  const delivered = (
    await pg.pool.query(
      "SELECT recipient_user_id FROM warehouse.notification_deliveries WHERE notification_id=$1 AND channel='in_app' ORDER BY recipient_user_id",
      [submittedEvent[0].id],
    )
  ).rows.map((row) => row.recipient_user_id);
  assert.deepEqual(
    delivered,
    [f.manager.id, f.worker.id, tenant.id].sort(),
  );
  for (const user of [f.manager, f.worker, tenant]) {
    const items = (await inbox(user)).filter(
      (n) => n.entityType === "reading_submission" && n.entityId === reading.id,
    );
    assert.equal(items.length, 1, user.role);
    assert.equal(items[0].title, "Показание отправлено на проверку");
    assert.equal(items[0].unread, true);
  }
  assert.equal(
    (await inbox(foreign)).some((n) => n.entityId === reading.id),
    false,
  );
  const duplicate = await call("/api/readings/submissions", tenant, "POST", {
    meterId: meter.id,
    periodId: period.id,
    accountId: account.id,
    photoDocumentId: null,
    value: 12,
  });
  assert.equal(duplicate.status, 409);
  const accepted = await call(
    `/api/readings/submissions/${reading.id}/review`,
    f.manager,
    "POST",
    { updatedAt: reading.updatedAt, accepted: true, reason: "Проверено" },
  );
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  let tenantItems = (await inbox(tenant)).filter(
    (n) => n.entityId === reading.id,
  );
  assert.equal(tenantItems.length, 2);
  const acceptedItem = tenantItems.find((n) => n.title === "Показание принято");
  assert.ok(acceptedItem?.unread);
  assert.equal(
    (
      await call(
        `/api/notifications/${acceptedItem.id}/read`,
        foreign,
        "POST",
        {},
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await call(
        `/api/notifications/${acceptedItem.id}/read`,
        tenant,
        "POST",
        {},
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await call(
        `/api/readings/submissions/${reading.id}/review`,
        f.manager,
        "POST",
        {
          updatedAt: accepted.body.item.updatedAt,
          accepted: true,
          reason: "Повтор",
        },
      )
    ).status,
    409,
  );
  const decide = async (action, user, key) => {
    const before = await call(`/api/tickets/${ticket.id}/workflow`, user);
    assert.equal(before.status, 200);
    const body = { action, reason: "", updatedAt: before.body.item.updatedAt };
    const after = await call(
      `/api/tickets/${ticket.id}/workflow/decision`,
      user,
      "POST",
      body,
      key,
    );
    assert.equal(after.status, 200, JSON.stringify(after.body));
    return { before, after, body };
  };
  const first = await decide("start", f.worker, "notification-start-0001");
  assert.equal(first.after.body.item.state, "in_progress");
  assert.equal(
    (
      await call(
        `/api/tickets/${ticket.id}/workflow/decision`,
        f.worker,
        "POST",
        first.body,
        "notification-start-0001",
      )
    ).status,
    200,
  );
  const taskView = await call(`/api/tickets/${ticket.id}`, f.worker);
  assert.equal(taskView.status, 200);
  for (const item of taskView.body.item.checklistItems.filter(
    (item) => item.required,
  )) {
    const completed = await call(
      `/api/tickets/${ticket.id}/checklist/${item.id}`,
      f.worker,
      "PUT",
      { completed: true },
    );
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
  }
  await decide("submit", f.worker);
  await decide("accept", f.manager);
  await decide("close", f.worker);
  const taskItems = (await inbox(tenant)).filter(
    (n) => n.entityId === ticket.id,
  );
  assert.equal(
    taskItems.length,
    4,
    "One persisted event per actual transition; no replay duplicate or generated replacement",
  );
  assert.ok(taskItems.some((n) => n.message === "Работа выполнена и принята"));
  assert.ok(taskItems.some((n) => n.message === "Заявка закрыта"));
  assert.equal(
    (await inbox(foreign)).some((n) => n.entityId === ticket.id),
    false,
  );
  let state = await pg.readState();
  assert.equal(
    state.notification_events.filter((n) => n.entity_id === reading.id).length,
    2,
  );
  assert.equal(
    state.notification_events.filter((n) => n.entity_id === ticket.id).length,
    4,
  );
  assert.equal(
    state.ticket_decisions.filter(
      (n) => n.ticketId === ticket.id && n.action === "start",
    ).length,
    1,
  );
  await stop();
  await start();
  tenantItems = (await inbox(tenant)).filter((n) => n.entityId === reading.id);
  assert.equal(tenantItems.length, 2);
  assert.equal(tenantItems.find((n) => n.id === acceptedItem.id).unread, false);
  assert.equal(
    (await inbox(tenant)).filter((n) => n.entityId === ticket.id).length,
    4,
  );
  const forReview=await call("/api/readings/submissions",f.admin,"POST",{
    meterId:reviewMeter.id,periodId:period.id,accountId:account.id,photoDocumentId:null,value:14,
  });
  assert.equal(forReview.status,200,JSON.stringify(forReview.body));
  const pending=forReview.body.item;
  const rejected=await call("/api/readings/submissions/"+pending.id+"/review",f.manager,"POST",{
    updatedAt:pending.updatedAt,accepted:false,reason:"Уточнить цифру показания",
  });
  assert.equal(rejected.status,200,JSON.stringify(rejected.body));
  assert.ok((await inbox(tenant)).some(n=>n.entityId===pending.id && n.title==="Показание отклонено"));
  state = await pg.readState();
  assert.equal(
    state.exchange_outbox.filter((n) => n.kind === "readings").length,
    1,
  );
});
