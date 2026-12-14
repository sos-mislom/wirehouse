import { scheduleFile } from "./maintenance-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { fixture } from "./fixtures.mjs";
import { postgresFixture } from "./postgres/helpers.mjs";
import { createFixtureAccessToken as createToken } from "./session-fixtures.mjs";
import { saveOperation } from "../apps/api/src/operations.js";
import { buildChecklistItems } from "../apps/api/src/database/constants.js";
const secret = "wirehouse-test-secret";

test("API regression: scoped finance, persisted notification reads, validation and blocked sessions", async (t) => {
  if (!process.env.TEST_POSTGRES_URL)
    return t.skip("TEST_POSTGRES_URL is required for API integration tests");
  const f = fixture();
  t.after(f.cleanup);
  const period = new Date().toISOString().slice(0, 7);
  const invoice = f.db.createBillingInvoice({
    leaseId: f.lease.id,
    period,
    rentAmount: 1000,
    variableAmount: 0,
    dueDate: `${period}-01`,
  });
  f.db.createBillingPayment({
    invoiceId: invoice.id,
    amount: 250,
    paidAt: `${period}-02`,
    method: "bank_transfer",
    reference: "test",
  });
  f.db.createBillingInvoice({
    leaseId: f.otherLease.id,
    period,
    rentAmount: 9000,
    variableAmount: 0,
    dueDate: `${period}-01`,
  });
  saveOperation(f.db, f.admin, "expenses", null, {
    name: "Ремонт",
    propertyId: f.property.id,
    date: `${period}-03`,
    amount: 100,
  });
  const unassigned = f.db.createUser({
    fullName: "Без объекта",
    email: "unassigned@test.local",
    password: "test-password-123",
    role: "manager",
    propertyId: f.property.id,
  });
  f.db.getById("users", unassigned.id).property_id = null;
  f.db.data.user_assignments = f.db.data.user_assignments.filter(
    (a) => a.userId !== unassigned.id,
  );
  const task = f.db.createTicket({
    unitId: f.unit.id,
    createdBy: f.admin.id,
    tenantId: f.tenant.id,
    leaseId: f.lease.id,
    assignedTo: f.worker.id,
    category: "electrical",
    priority: "urgent",
    title: "Проверить щит",
    description: "Проверка",
    checklistItems: buildChecklistItems("electrical", ["Подтвердить результат осмотра"]),
  });
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  const pg = await postgresFixture(f.db.data);
  const env = {
    ...process.env,
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    DATABASE_URL: pg.url,
    POSTGRES_URL: "",
    REDIS_URL: "",
    JWT_ACCESS_SECRET: secret,
    NOTIFICATION_CHANNELS: "in_app",
    TELEGRAM_BOT_TOKEN: "",
    VK_GROUP_TOKEN: "",
  };
  let child;
  let output = "";
  const start = async () => {
    child = spawn(process.execPath, ["apps/api/src/index.js"], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (r.ok) return;
      } catch {}
      if (child.exitCode !== null) throw Error(output);
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error(`API did not become healthy within 30 seconds. ${output}`);
  };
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
  const call = async (path, user = f.manager, method = "GET", body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${createToken({ sub: user.id, role: user.role }, secret)}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  await start();
  const schedule = scheduleFile(f);
  assert.equal(
    (await call("/api/maintenance-import/preview", f.worker, "POST", schedule))
      .status,
    403,
  );
  assert.equal(
    (
      await call("/api/maintenance-import/preview", f.admin, "POST", {
        ...schedule,
        unexpected: true,
      })
    ).status,
    400,
  );
  const importPreview = await call(
    "/api/maintenance-import/preview",
    f.admin,
    "POST",
    schedule,
  );
  assert.equal(importPreview.status, 200);
  assert.equal(importPreview.body.summary.ready, 1);
  assert.equal((await call("/api/operations", f.admin)).body.plans.length, 0);
  const applied = await call(
    "/api/maintenance-import/commit",
    f.admin,
    "POST",
    { ...schedule, previewHash: importPreview.body.previewHash },
  );
  assert.equal(applied.status, 200);
  assert.equal(applied.body.created, 1);
  const repeatPreview = await call(
    "/api/maintenance-import/preview",
    f.admin,
    "POST",
    schedule,
  );
  assert.equal(repeatPreview.body.summary.existing, 1);
  assert.equal(
    (
      await call("/api/maintenance-import/commit", f.admin, "POST", {
        ...schedule,
        previewHash: importPreview.body.previewHash,
      })
    ).status,
    409,
  );
  assert.equal((await call("/api/solution-contour")).status, 404);
  const invalid = await call("/api/properties", f.admin, "POST", {
    name: "A",
    address: "A",
    totalArea: "100",
    rentableArea: 80,
    warehouseClass: "A",
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, "VALIDATION_ERROR");
  assert.ok(invalid.body.fields.some((field) => field.path === "totalArea"));
  assert.equal((await call("/api/agenda", f.worker)).status, 403);
  assert.equal(
    (await call("/api/dashboard/overview", unassigned)).body.properties.length,
    0,
  );
  assert.equal(
    (await call("/api/operations", unassigned)).body.equipment.length,
    0,
  );
  assert.equal(
    (
      await call("/api/properties", unassigned, "POST", {
        name: "Нельзя",
        address: "Москва",
        totalArea: 100,
        rentableArea: 80,
        warehouseClass: "A",
      })
    ).status,
    403,
  );
  assert.equal((await call("/api/agenda?days=365", f.manager)).status, 400);
  assert.equal((await call("/api/agenda?days=90", f.manager)).status, 200);
  assert.equal(
    (
      await call(`/api/leases/${f.lease.id}/renewal`, f.manager, "PUT", {
        status: "contacted",
        note: "Тест API",
        version: 0,
      })
    ).body.item.version,
    1,
  );
  assert.equal(
    (
      await call(`/api/leases/${f.lease.id}/renewal`, f.manager, "PUT", {
        status: "renewing",
        note: "Конкурентное изменение",
        version: 0,
      })
    ).status,
    409,
  );
  let overview = (await call("/api/dashboard/overview")).body;
  assert.equal(overview.finance.collectionBilled, 1000);
  assert.equal(overview.finance.collectionPaid, 250);
  assert.equal(overview.finance.collectionRate, 25);
  assert.equal(overview.finance.noi, 150);
  const tenant = (await call(`/api/tenants/${f.tenant.id}/detail`)).body;
  assert.equal(tenant.summary.paymentDiscipline, 25);
  assert.equal(tenant.summary.arrearsAmount, 750);
  assert.equal(tenant.payments.length, 1);
  const notification = overview.notifications.find(
    (n) => n.entityId === task.id,
  );
  assert.ok(notification?.unread);
  assert.equal(
    (
      await call(
        `/api/notifications/${notification.id}/read`,
        f.manager,
        "POST",
      )
    ).status,
    200,
  );
  await stop();
  await start();
  overview = (await call("/api/dashboard/overview")).body;
  assert.equal(
    overview.notifications.find((n) => n.id === notification.id).unread,
    false,
  );
  const photoBody = {
    name: "Фото.jpg",
    category: "photo",
    links: [{ entityType: "tickets", entityId: task.id, phase: "before" }],
    fileName: "Фото.jpg",
    mimeType: "image/jpeg",
    contentBase64: Buffer.from([255, 216, 255, 1, 2, 3, 255, 217]).toString(
      "base64",
    ),
  };
  assert.equal(
    (await call("/api/documents", f.manager, "POST", photoBody)).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/tickets/${task.id}`, f.manager, "PUT", {
        status: "in_progress",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/api/documents", f.manager, "POST", {
        ...photoBody,
        links: [{ entityType: "tickets", entityId: task.id, phase: "after" }],
      })
    ).status,
    200,
  );
  const unfinished = await call(`/api/tickets/${task.id}`, f.manager, "PUT", {
    status: "completed",
  });
  assert.equal(unfinished.status, 409);
  assert.match(unfinished.body.error, /обязательные пункты чек-листа/);
  const currentTask = (await call(`/api/tickets/${task.id}`, f.worker)).body
    .item;
  for (const item of currentTask.checklistItems.filter(
    (item) => item.required,
  )) {
    assert.equal(
      (
        await call(
          `/api/tickets/${task.id}/checklist/${item.id}`,
          f.worker,
          "PUT",
          { completed: true },
        )
      ).status,
      200,
    );
  }
  // The assigned worker completes the work; the manager is a recipient.
  // The actor's own actions intentionally do not generate inbox deliveries.
  const completed = await call(`/api/tickets/${task.id}`, f.worker, "PUT", {
    status: "completed",
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.ok(completed.body.item.resolvedAt);
  overview = (await call("/api/dashboard/overview")).body;
  assert.ok(
    overview.notifications.some(
      (n) => n.entityId === task.id && n.message.includes("Статус:"),
    ),
    "Actual completion notification remains in the inbox after the active task alert disappears",
  );
  const completionState = await pg.readState();
  const completionEvent = completionState.notification_events.find(
    (event) => event.entity_id === task.id && event.type === "ticket_updated" && event.created_by === f.worker.id,
  );
  assert.ok(completionEvent, "Worker completion has an actual persisted event");
  const completionDeliveries = completionState.notification_deliveries.filter(
    (delivery) => delivery.notification_id === completionEvent.id,
  );
  assert.ok(completionDeliveries.some((delivery) => delivery.recipient_user_id === f.manager.id && delivery.channel === "in_app"));
  assert.equal(completionDeliveries.some((delivery) => delivery.recipient_user_id === f.worker.id), false);
  const completionInboxId = overview.notifications.find(
    (notification) => notification.entityId === task.id && notification.message.includes("Статус:"),
  ).id;
  await stop();
  await start();
  assert.ok((await call("/api/dashboard/overview")).body.notifications.some((notification) => notification.id === completionInboxId));
  assert.equal(
    (await call(`/api/tickets/${task.id}`, f.manager, "PUT", { status: "new" }))
      .status,
    400,
  );
  assert.equal(
    (
      await call(`/api/tickets/${task.id}`, f.manager, "PUT", {
        status: "new",
        reopenReason: "Повторная проверка",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/api/operations/equipment", f.manager, "POST", {
        name: "Чужое",
        propertyId: f.other.id,
        unitId: f.otherUnit.id,
        type: "Щит",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(`/api/users/${f.worker.id}`, f.manager, "PUT", {
        isActive: false,
      })
    ).status,
    200,
  );
  assert.equal((await call("/api/dashboard/overview", f.worker)).status, 401);
  assert.equal(
    (
      await call(`/api/users/${f.admin.id}`, f.manager, "PUT", {
        role: "worker",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("/api/operations", f.admin)).body.audit.some(
      (e) => e.entityId === f.worker.id,
    ),
    true,
  );
  // Permissions are read from the current account, not from an old JWT.
  assert.equal(
    (
      await call(`/api/users/${f.manager.id}`, f.admin, "PUT", {
        permissions: ["workspace.read"],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("/api/operations/equipment", f.manager, "POST", {
        name: "Denied",
        propertyId: f.property.id,
        unitId: f.unit.id,
        type: "Щит",
      })
    ).status,
    403,
  );
  assert.equal((await call("/api/audit", f.manager)).status, 403);
  const structure = (await call("/api/structure", f.admin)).body;
  const defaultPlans = (await call("/api/operations", f.manager)).body
    .floorplans;
  assert.equal(defaultPlans.length, 2);
  assert.ok(
    defaultPlans.every(
      (item) => item.isDefault && item.propertyId === f.property.id,
    ),
  );
  assert.equal(
    defaultPlans.find((item) => item.kind === "site").buildingId,
    null,
  );
  assert.equal(
    (await call("/api/operations", unassigned)).body.floorplans.length,
    0,
  );
  assert.equal(
    (
      await call("/api/structure/buildings", f.manager, "POST", {
        propertyId: f.property.id,
        name: "Без разрешения",
      })
    ).status,
    403,
  );
  const buildingResult = await call(
    "/api/structure/buildings",
    f.admin,
    "POST",
    {
      propertyId: f.property.id,
      name: "Корпус с базовым планом",
    },
  );
  assert.equal(buildingResult.status, 200, JSON.stringify(buildingResult.body));
  const buildingId = buildingResult.body.item.id;
  const buildingPlan = (
    await call("/api/operations", f.manager)
  ).body.floorplans.find((item) => item.buildingId === buildingId);
  assert.ok(buildingPlan?.isDefault);
  assert.equal(buildingPlan.kind, "building");
  assert.equal(buildingPlan.version, 1);
  assert.equal(buildingPlan.sourceName, "default-square.dxf");
  assert.deepEqual(buildingPlan.geometry[0].points, [
    { x: 100, y: 100 },
    { x: 900, y: 100 },
    { x: 900, y: 900 },
    { x: 100, y: 900 },
  ]);
  assert.equal(
    (
      await call(
        `/api/operations/floorplans/${buildingPlan.id}`,
        f.admin,
        "PUT",
        { isDefault: true, version: 1 },
      )
    ).status,
    400,
  );
  const customBuildingPlan = await call(
    `/api/operations/floorplans/${buildingPlan.id}`,
    f.admin,
    "PUT",
    {
      name: "План корпуса после редактирования",
      version: 1,
    },
  );
  assert.equal(
    customBuildingPlan.status,
    200,
    JSON.stringify(customBuildingPlan.body),
  );
  assert.equal(customBuildingPlan.body.item.isDefault, false);
  assert.equal(customBuildingPlan.body.item.version, 2);
  assert.equal(customBuildingPlan.body.item.createdBy, f.admin.id);
  assert.equal(
    (
      await call(
        `/api/operations/floorplans/${buildingPlan.id}`,
        f.admin,
        "PUT",
        { name: "Устаревший план", version: 1 },
      )
    ).status,
    409,
  );
  assert.equal(
    (await call(`/api/structure/buildings/${buildingId}`, f.admin, "DELETE"))
      .status,
    409,
  );
  const floor = structure.floors.find(
    (row) => row.propertyId === f.property.id,
  );
  assert.ok(floor.id);
  assert.equal(
    (await call(`/api/structure/floors/${floor.id}`, f.admin, "DELETE")).status,
    409,
  );
  assert.equal(
    (
      await call(`/api/structure/floors/${floor.id}`, f.admin, "PUT", {
        propertyId: f.property.id,
        entranceId: floor.entranceId,
        name: "Первый этаж",
        number: 1,
        updatedAt: floor.updatedAt,
      })
    ).status,
    200,
  );
  const template = (
    await call("/api/maintenance/templates", f.admin, "POST", {
      propertyId: f.property.id,
      name: "Регламент",
      instructions: "Осмотреть",
      checklist: ["Проверить"],
    })
  ).body.item;
  assert.equal(template.version, 1);
  const plan = (
    await call("/api/operations/plans", f.admin, "POST", {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "ППР",
      nextDate: "2029-01-31",
      recurrence: "months",
      intervalCount: 1,
      checklist: template.checklist,
      templateId: template.id,
      templateVersion: 1,
    })
  ).body.item;
  assert.equal(plan.templateVersion, 1);
  const dxf = [
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    "0",
    "LINE",
    "8",
    "Walls",
    "10",
    "0",
    "20",
    "0",
    "11",
    "100",
    "21",
    "100",
    "0",
    "ENDSEC",
    "0",
    "EOF",
  ].join("\n");
  const geometry = (
    await call("/api/operations/floorplans/import-dxf", f.admin, "POST", {
      content: dxf,
    })
  ).body.geometry;
  const floorplan = await call("/api/operations/floorplans", f.admin, "POST", {
    propertyId: f.property.id,
    name: "Этаж",
    floorId: floor.id,
    kind: "floor",
    image: "",
    markers: [],
    geometry,
  });
  assert.equal(floorplan.status, 201, JSON.stringify(floorplan.body));
  assert.equal(
    (
      await call(
        `/api/operations/floorplans/${floorplan.body.item.id}`,
        f.admin,
        "PUT",
        { name: "Stale", version: 0 },
      )
    ).status,
    409,
  );
  const input = {
    propertyId: f.property.id,
    ticketId: task.id,
    name: "Смета API",
    contractorId: null,
    version: 0,
    lines: [
      {
        kind: "labor",
        catalogId: null,
        description: "Работа",
        unit: "ч",
        quantity: 1,
        unitPrice: 100,
        vatRate: "0",
      },
    ],
  };
  const estimate = (await call("/api/estimates", f.admin, "POST", input)).body
    .item;
  assert.equal(estimate.total, 100);
  assert.equal(
    (
      await call(`/api/estimates/${estimate.id}/submit`, f.admin, "POST", {
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/estimates/${estimate.id}`, f.admin, "PUT", {
        ...input,
        version: 2,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call(`/api/estimates/${estimate.id}/approve`, f.admin, "POST", {
        version: 2,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/estimates/${estimate.id}/act`, f.admin, "POST", {
        version: 3,
      })
    ).status,
    409,
  );
  const checklist = (await call("/api/tickets", f.admin)).body.items.find(
    (t) => t.id === task.id,
  ).checklistItems;
  for (const item of checklist)
    assert.equal(
      (
        await call(
          `/api/tickets/${task.id}/checklist/${item.id}`,
          f.admin,
          "PUT",
          { completed: true },
        )
      ).status,
      200,
    );
  const accountSource = (
    await call("/api/accounting/sources", f.admin, "POST", {
      name: "Учет",
      environment: "production",
      active: true,
    })
  ).body.item;
  const account = (
    await call("/api/accounting/accounts", f.admin, "POST", {
      sourceId: accountSource.id,
      externalId: "work-account",
      leaseId: f.lease.id,
      number: "001",
      status: "active",
      validFrom: f.lease.start_date,
      validTo: null,
    })
  ).body.item;
  let w = (await call(`/api/tickets/${task.id}/workflow`)).body.item;
  assert.equal(
    (
      await call(`/api/tickets/${task.id}/workflow/terms`, f.admin, "POST", {
        updatedAt: w.updatedAt,
        paid: true,
        amount: estimate.total,
        accountId: account.id,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      })
    ).status,
    200,
  );
  w = (await call(`/api/tickets/${task.id}/workflow`)).body.item;
  assert.equal(
    (
      await call(`/api/tickets/${task.id}/workflow/decision`, f.admin, "POST", {
        updatedAt: w.updatedAt,
        action: "approve",
        reason: "",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/tickets/${task.id}`, f.admin, "PUT", {
        status: "in_progress",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(`/api/tickets/${task.id}`, f.admin, "PUT", {
        status: "completed",
      })
    ).status,
    200,
  );
  w = (await call(`/api/tickets/${task.id}/workflow`)).body.item;
  assert.equal(
    (
      await call(`/api/tickets/${task.id}/workflow/decision`, f.admin, "POST", {
        updatedAt: w.updatedAt,
        action: "accept",
        reason: "",
      })
    ).status,
    200,
  );
  const issued = await call(
    `/api/estimates/${estimate.id}/act`,
    f.admin,
    "POST",
    { version: 3 },
  );
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  assert.equal(issued.body.act.snapshot.total, 100);
  const audit = (await call(`/api/audit?entityId=${estimate.id}`, f.admin))
    .body;
  assert.equal(audit.items.length, 4);
  assert.ok(audit.items.every((row) => row.actorId === f.admin.id));
  assert.equal(
    (await call("/api/maintenance", f.manager)).body.estimates.length,
    0,
  );
});
