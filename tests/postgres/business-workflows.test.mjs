import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { createFixtureAccessToken as createToken } from "../session-fixtures.mjs";
import { seedFixtureSessions } from "../session-fixtures.mjs";
import { migrate } from "../../apps/api/src/persistence/migrate.js";
import { encodeRow, quote, tables } from "../../apps/api/src/persistence/schema.js";
import { saveOperation } from "../../apps/api/src/operations.js";
const secret = "business-integration-tests-secret-at-least-32";

// This acceptance test starts at the actual pre-005 schema. Reverse-dropping a
// current schema left later columns/functions behind and tested an impossible
// hybrid (for example 020 dedupe_key plus a ledger claiming only 001-004).
async function preBusinessFixture(data) {
  const pg = await postgresFixture(undefined, {
    applyMigration: false,
    authenticatedSessions: false,
  });
  const client = await pg.pool.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query(
      "CREATE SCHEMA warehouse; CREATE TABLE warehouse.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    for (const name of [
      "001-relational.sql",
      "002-remove-legacy-state.sql",
      "003-operations-platform.sql",
      "004-maintenance-import.sql",
    ]) {
      const sql = await readFile(
        new URL("../../apps/api/src/persistence/migrations/" + name, import.meta.url),
        "utf8",
      );
      await client.query(sql);
      await client.query(
        "INSERT INTO warehouse.schema_migrations(name,checksum) VALUES($1,$2)",
        [name, createHash("sha256").update(sql).digest("hex")],
      );
    }
    const { rows: columns } = await client.query(
      "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='warehouse'",
    );
    // 003 deliberately switches constraints to immediate after its backfill.
    // Restore the normal deferred import window, then explicitly check every
    // constraint before commit below; none is dropped or left unchecked.
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    for (const [name, table] of Object.entries(tables)) {
      const legacy = new Set(
        columns.filter((c) => c.table_name === name).map((c) => c.column_name),
      );
      if (!legacy.size) continue;
      const selected = table.columns
        .map((column, index) => ({ column, index }))
        .filter(({ column }) => legacy.has(column.sql));
      for (const row of data[name] ?? []) {
        const encoded = encodeRow(name, row);
        await client.query(
          `INSERT INTO warehouse.${quote(name)} (${selected.map(({ column }) => quote(column.sql)).join(",")}) VALUES (${selected.map((_, index) => "$" + (index + 1)).join(",")})`,
          selected.map(({ index }) => encoded[index]),
        );
      }
    }
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await client.query("COMMIT");
    committed = true;
    return pg;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
    if (!committed) await pg.cleanup();
  }
}

async function legacyDatabaseSnapshot(pool) {
  const columns = (await pool.query(
    "SELECT table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='warehouse' ORDER BY table_name,ordinal_position",
  )).rows;
  const names = (await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='warehouse' AND table_type='BASE TABLE' ORDER BY table_name",
  )).rows.map((r) => r.table_name);
  const data = (await pool.query(
    names.map((name, index) => `SELECT $${index + 1}::text AS name,COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS rows FROM warehouse.${quote(name)} t`).join(" UNION ALL "),
    names,
  )).rows;
  return { columns, data };
}
test("HTTP business workflows persist scoped accounts, duplicate-safe packages, photos and engineer decisions across processes", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const pg = await postgresFixture(f.db.data);
  t.after(pg.cleanup);
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((r) => listener.close(r));
  let logs = "";
  const child = spawn(process.execPath, ["apps/api/src/index.js"], {
    env: {
      ...process.env,
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      DATABASE_URL: pg.url,
      POSTGRES_URL: "",
      REDIS_URL: "",
      JWT_ACCESS_SECRET: secret,
      EXCHANGE_ENVIRONMENT: "test",
      NOTIFICATION_CHANNELS: "in_app",
      WAREHOUSE_DOCUMENTS_PATH: f.dir + "/documents",
      WAREHOUSE_TICKET_ATTACHMENTS_PATH: f.dir + "/tickets",
      TELEGRAM_BOT_TOKEN: "",
      VK_GROUP_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + "/health")).ok) break;
    } catch {}
    if (child.exitCode !== null) throw Error(logs);
    await new Promise((r) => setTimeout(r, 40));
  }
  const call = async (path, actor = f.admin, method = "GET", body) => {
    const token =
      typeof actor === "string"
        ? actor
        : createToken({ sub: actor.id }, secret);
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  let r = await call("/api/accounting/sources", f.admin, "POST", {
    name: "Тестовая бухгалтерия",
    environment: "test",
    active: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const source = r.body.item;
  const creds = await call(
    `/api/accounting/sources/${source.id}/token`,
    f.admin,
    "POST",
    {},
  );
  assert.ok(creds.body.token);
  assert.equal(creds.body.source.tokenHash, undefined);
  assert.equal(
    (
      await call("/api/accounting/sources", f.manager, "POST", {
        name: "Нет",
        environment: "test",
        active: true,
      })
    ).status,
    403,
  );
  r = await call("/api/accounting/links", f.admin, "POST", {
    sourceId: source.id,
    entityType: "leases",
    externalId: "lease-1",
    localId: f.lease.id,
    version: 0,
  });
  assert.equal(r.status, 200);
  const packet = {
    messageId: "message-1",
    environment: "test",
    schemaVersion: 1,
    kind: "accounts",
    items: [
      {
        externalId: "account-1",
        leaseExternalId: "lease-1",
        number: "001",
        validFrom: f.lease.start_date,
        validTo: null,
        status: "active",
        version: 1,
      },
    ],
  };
  r = await call(
    `/api/integrations/accounting/${source.id}/messages`,
    creds.body.token,
    "POST",
    packet,
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "applied");
  assert.equal(
    (
      await call(
        `/api/integrations/accounting/${source.id}/messages`,
        creds.body.token,
        "POST",
        packet,
      )
    ).body.duplicate,
    true,
  );
  const account = (await call("/api/accounting")).body.accounts[0],
    portal = f.db.getTenantPortalUser(f.tenant.id);
  const accountReader = await call(
    "/api/access/participants",
    f.admin,
    "POST",
    {
      fullName: "Только один лицевой счёт",
      email: "account-only@test.local",
      phone: "+79990000991",
      password: "account-only-test-password",
    },
  );
  assert.equal(accountReader.status, 200, JSON.stringify(accountReader.body));
  await seedFixtureSessions(pg.pool, [accountReader.body.item]);
  const accountReaderToken = createToken(
    { sub: accountReader.body.item.id },
    secret,
  );
  const accountGrant = await call("/api/access/assignments", f.admin, "POST", {
    userId: accountReader.body.item.id,
    businessRole: "tenant",
    scopeType: "account",
    scopeId: account.id,
    permissions: ["workspace.read", "finance.read"],
    validFrom: "2020-01-01",
    validTo: null,
    retainHistory: true,
    reason: "Проверка подписи ЛС без расширения финансовых прав договора",
  });
  assert.equal(accountGrant.status, 200, JSON.stringify(accountGrant.body));
  const accountView = await call("/api/accounting", accountReaderToken);
  assert.equal(accountView.status, 200);
  assert.deepEqual(
    accountView.body.accounts.map((item) => item.id),
    [account.id],
  );
  assert.equal(
    accountView.body.accounts[0].contractNumber,
    f.lease.contract_number,
  );
  assert.equal(accountView.body.accounts[0].unitNumber, f.unit.number);
  assert.equal(accountView.body.accounts[0].propertyName, f.property.name);
  assert.equal(
    Object.hasOwn(accountView.body.accounts[0], "ratePerSqm"),
    false,
  );
  assert.equal(Object.hasOwn(accountView.body.accounts[0], "deposit"), false);
  assert.deepEqual(
    (await call("/api/dashboard/overview", accountReaderToken)).body.leases,
    [],
  );
  assert.equal(
    (await call(`/api/leases/${f.lease.id}/documents`, accountReaderToken))
      .status,
    403,
  );
  const statementPacket = {
    messageId: "statement-one",
    environment: "test",
    schemaVersion: 1,
    kind: "statements",
    items: [
      {
        externalId: "statement-1",
        accountExternalId: "account-1",
        period: "2026-10",
        opening: 0,
        charged: 100,
        paid: 20,
        closing: 80,
        lines: [{ service: "Аренда", amount: 100 }],
        asOf: "2026-10-18T10:00:00.000Z",
        version: 1,
      },
    ],
  };
  const sendStatement = (body) =>
    call(
      `/api/integrations/accounting/${source.id}/messages`,
      creds.body.token,
      "POST",
      body,
    );
  assert.equal((await sendStatement(statementPacket)).body.status, "applied");
  const sameVersion = await sendStatement({
    ...statementPacket,
    messageId: "statement-copy",
  });
  assert.equal(
    sameVersion.body.status,
    "applied",
    JSON.stringify(sameVersion.body),
  );
  assert.equal(sameVersion.body.result.skipped, 1);
  r = await call("/api/tickets", portal, "POST", {
    unitId: f.unit.id,
    leaseId: f.lease.id,
    category: "electrical",
    priority: "medium",
    title: "Проверка",
    description: "Проверить прибор",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const ticket = r.body.item;
  let workflow = (await call(`/api/tickets/${ticket.id}/workflow`)).body.item;
  assert.deepEqual(ticket.checklistItems, []);
  assert.equal(workflow.requireBeforePhoto, false);
  const planned = await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
    updatedAt: ticket.updatedAt, reason: "Определён объём проверки прибора",
    workRequirements: { workflowUpdatedAt: workflow.updatedAt, requireBeforePhoto: true, requireAfterPhoto: true,
      items: [{ id: null, label: "Проверить прибор с заявителем" }] },
  });
  assert.equal(planned.status, 200, JSON.stringify(planned.body));
  assert.equal(planned.body.item.checklistItems.length, 1);
  workflow = (await call(`/api/tickets/${ticket.id}/workflow`)).body.item;
  r = await call(
    `/api/tickets/${ticket.id}/workflow/terms`,
    f.manager,
    "POST",
    {
      updatedAt: workflow.updatedAt,
      paid: true,
      amount: 500,
      accountId: account.id,
      requireBeforePhoto: true,
      requireAfterPhoto: true,
    },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  workflow = r.body.item;
  assert.equal(
    (
      await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
        status: "in_progress",
      })
    ).status,
    409,
  );
  r = await call(
    `/api/tickets/${ticket.id}/workflow/decision`,
    portal,
    "POST",
    { updatedAt: workflow.updatedAt, action: "approve", reason: "" },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  workflow = r.body.item;
  const picture = {
    name: "Фото.jpg",
    category: "photo",
    links: [{ entityType: "tickets", entityId: ticket.id, phase: "before" }],
    fileName: "Фото.jpg",
    mimeType: "image/jpeg",
    contentBase64: Buffer.from([255, 216, 255, 1, 2, 3, 255, 217]).toString(
      "base64",
    ),
  };
  r = await call("/api/documents", f.manager, "POST", picture);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const documentId = r.body.item.id;
  assert.equal(
    (await call("/api/documents", f.worker)).body.items.some(
      (d) => d.id === documentId,
    ),
    false,
  );
  const deniedFile = await fetch(base + `/api/documents/${documentId}/file`, {
    headers: {
      Authorization: `Bearer ${createToken({ sub: f.worker.id }, secret)}`,
    },
  });
  assert.equal(
    deniedFile.status,
    403,
    "Unassigned workers cannot bypass ticket scope through the document registry",
  );
  r = await call(
    `/api/tickets/${ticket.id}/workflow/decision`,
    f.manager,
    "POST",
    { updatedAt: workflow.updatedAt, action: "start", reason: "" },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(
    (await call("/api/documents", portal)).body.items.some(
      (d) => d.id === documentId,
    ),
    true,
  );
  r = await call("/api/documents", f.manager, "POST", {
    ...picture,
    links: [{ entityType: "tickets", entityId: ticket.id, phase: "after" }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const beforeChecklist = (await call(`/api/tickets/${ticket.id}`)).body.item;
  const requiredChecklist = beforeChecklist.checklistItems.filter(
    (item) => item.required,
  );
  assert.ok(
    requiredChecklist.length > 0,
    "The ordinary task has required work items",
  );
  assert.ok(requiredChecklist.some((item) => !item.completed));
  const beforeSubmit = (await call(`/api/tickets/${ticket.id}/workflow`)).body
    .item;
  const uncheckedSubmit = await call(
    `/api/tickets/${ticket.id}/workflow/decision`,
    f.manager,
    "POST",
    { updatedAt: beforeSubmit.updatedAt, action: "submit", reason: "" },
  );
  assert.equal(
    uncheckedSubmit.status,
    400,
    JSON.stringify(uncheckedSubmit.body),
  );
  assert.match(uncheckedSubmit.body.error, /чек-лист/i);
  assert.equal(
    (await call(`/api/tickets/${ticket.id}`)).body.item.status,
    "in_progress",
    "A missing required checklist item must leave the task in progress",
  );
  for (const item of requiredChecklist) {
    const checked = await call(
      `/api/tickets/${ticket.id}/checklist/${item.id}`,
      f.manager,
      "PUT",
      { completed: true },
    );
    assert.equal(checked.status, 200, JSON.stringify(checked.body));
  }
  const completedChecklist = (
    await call(`/api/tickets/${ticket.id}`)
  ).body.item.checklistItems.filter((item) => item.required);
  assert.equal(completedChecklist.length, requiredChecklist.length);
  assert.ok(
    completedChecklist.every(
      (item) =>
        item.completed &&
        item.completedBy === f.manager.id &&
        Number.isFinite(Date.parse(item.completedAt)),
    ),
    "Every required item persists its completion value, author and timestamp",
  );
  for (const [actor, action] of [
    [f.manager, "submit"],
    [portal, "accept"],
  ]) {
    const current = (await call(`/api/tickets/${ticket.id}/workflow`)).body
      .item;
    r = await call(
      `/api/tickets/${ticket.id}/workflow/decision`,
      actor,
      "POST",
      { updatedAt: current.updatedAt, action, reason: "" },
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const claim = () =>
    call(
      `/api/integrations/accounting/${source.id}/outbox/claim`,
      creds.body.token,
      "POST",
      { limit: 1 },
    );
  const claims = await Promise.all([claim(), claim()]);
  assert.ok(claims.every((c) => c.status === 200));
  const messages = claims.flatMap((c) => c.body.items);
  assert.equal(
    messages.length,
    1,
    "Concurrent claims cannot reserve the same message twice",
  );
  assert.equal(messages[0].kind, "work_results");
  const message = messages[0];
  assert.equal(
    (await claim()).body.items.length,
    0,
    "Unexpired reservation is exclusive",
  );
  const ack = (body) =>
    call(
      `/api/integrations/accounting/${source.id}/outbox/${message.id}/ack`,
      creds.body.token,
      "POST",
      body,
    );
  assert.equal((await ack({ accepted: false, error: "" })).status, 400);
  assert.equal((await ack({ accepted: true })).body.item.status, "applied");
  assert.equal(
    (await ack({ accepted: true })).body.item.status,
    "applied",
    "Positive acknowledgement is idempotent",
  );
  assert.equal(
    (await ack({ accepted: false, error: "Поздний отказ" })).status,
    409,
  );
  assert.equal(
    (await claim()).body.items.length,
    0,
    "Applied message cannot be claimed again",
  );
  r = await call("/api/access/participants", f.admin, "POST", {
    fullName: "Другой участник",
    email: "other-participant@test.local",
    phone: "+79990000299",
    password: "strong-test-password",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stranger = r.body.item;
  await seedFixtureSessions(pg.pool, [stranger]);
  assert.equal(
    (await call("/api/accounting", stranger)).body.accounts.length,
    0,
  );
  assert.equal((await call("/api/documents", stranger)).body.items.length, 0);
  const file = await fetch(base + `/api/documents/${documentId}/file`, {
    headers: {
      Authorization: `Bearer ${createToken({ sub: stranger.id }, secret)}`,
    },
  });
  assert.equal(file.status, 403);
  const assignments = (await call("/api/access/assignments")).body.items;
  const inherited = assignments.find((a) => a.userId === f.manager.id);
  const restricted = await call(
    `/api/access/assignments/${inherited.id}`,
    f.admin,
    "PUT",
    {
      userId: f.manager.id,
      businessRole: "manager",
      scopeType: inherited.scopeType,
      scopeId: inherited.scopeId,
      permissions: ["workspace.read"],
      validFrom: inherited.validFrom,
      validTo: inherited.validTo,
      retainHistory: true,
      reason: "Наблюдение без прав записи",
      updatedAt: inherited.updatedAt,
    },
  );
  assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
  assert.equal(
    (
      await call(`/api/units/${f.unit.id}`, f.manager, "PUT", {
        number: "Запрещено",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
        title: "Запрещено",
      })
    ).status,
    403,
  );
  const journal = await call("/api/accounting/exchange?limit=10");
  assert.equal(journal.status, 200, JSON.stringify(journal.body));
  assert.ok(journal.body.total >= 3);
  assert.ok(
    journal.body.items.every((r) => !("payload" in r) && !("payloadHash" in r)),
  );
  assert.equal((await call("/api/accounting/exchange", f.worker)).status, 403);
  assert.equal((await call("/api/accounting/exchange", f.manager)).status, 403);
  assert.equal((await call("/api/accounting/exchange", "invalid")).status, 401);
  for (const params of [
    "offset=-1",
    "offset=1.5",
    "limit=1000",
    "direction=other",
    "unexpected=1",
    "q=" + "x".repeat(201),
  ])
    assert.equal(
      (await call("/api/accounting/exchange?" + params)).status,
      400,
      params,
    );
  const accounting = (await call("/api/accounting")).body;
  assert.equal("inbox" in accounting, false);
  assert.equal("outbox" in accounting, false);
  const rows = await pg.readState();
  assert.equal(rows.exchange_inbox.length, 3);
  assert.equal(rows.personal_accounts.length, 1);
  assert.equal(
    rows.ticket_workflows.find((w) => w.ticketId === ticket.id).state,
    "accepted",
  );
  assert.equal(rows.entity_documents.length, 2);
  assert.ok(rows.audit_log.some((a) => a.entityType === "ticket_workflows"));
});
test("Business migration includes existing files and converts account bindings without inventing approvals or photo evidence", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    tenantId: f.tenant.id,
    createdBy: f.admin.id,
    category: "other",
    priority: "low",
    title: "Обращение",
    description: "Описание",
  });
  f.db.createTicketAttachment({
    ticketId: ticket.id,
    fileName: "Файл.pdf",
    storedName: "existing.pdf",
    mimeType: "application/pdf",
    mediaType: "document",
    sizeBytes: 10,
    uploadedBy: f.admin.id,
  });
  const legacyPlan = saveOperation(f.db, f.admin, "plans", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "Существующий график",
    recurrence: "months",
    intervalCount: 1,
    nextDate: "2030-01-31",
    checklist: ["Осмотреть"],
    active: false,
  });
  const pg = await preBusinessFixture(f.db.data);
  t.after(pg.cleanup);
  const priorPlan = (
    await pg.pool.query(
      "SELECT to_jsonb(p) - ARRAY['plan_year','quantity','responsible_team_id','norm_hours','materials','qualification'] AS value FROM warehouse.maintenance_plans p WHERE id=$1",
      [legacyPlan.id],
    )
  ).rows[0].value;
  await pg.pool.query("UPDATE warehouse.users SET permissions=$1 WHERE id=$2", [
    JSON.stringify(["workspace.read", "tickets.write", "meters.write"]),
    f.worker.id,
  ]);
  await pg.pool.query("UPDATE warehouse.users SET permissions=$1 WHERE id=$2", [
    JSON.stringify(["workspace.read"]),
    f.manager.id,
  ]);
  assert.deepEqual(
    (await pg.pool.query("SELECT name FROM warehouse.schema_migrations ORDER BY name")).rows.map((r) => r.name),
    ["001-relational.sql", "002-remove-legacy-state.sql", "003-operations-platform.sql", "004-maintenance-import.sql"],
  );
  assert.equal(
    (await pg.pool.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='warehouse' AND ((table_name='notification_events' AND column_name='dedupe_key') OR (table_name='maintenance_plans' AND column_name='plan_year'))")).rows[0].n,
    0,
    "The fixture contains actual pre-business tables, not later columns with an old ledger",
  );
  const originalLegacy = await legacyDatabaseSnapshot(pg.pool);
  const migrationFiles = await readdir(new URL("../../apps/api/src/persistence/migrations/", import.meta.url));
  const finalMigration = migrationFiles.filter(name => /^\d{3}-.+\.sql$/.test(name)).sort().at(-1);
  let injectedLateFailure = false;
  const failedUpgradePool = {
    async connect() {
      const client = await pg.pool.connect();
      return {
        async query(sql, params) {
          if (typeof sql === "string" && sql.startsWith("INSERT INTO warehouse.schema_migrations") && params?.[0] === finalMigration) {
            injectedLateFailure = true;
            throw new Error("late migration receipt failure");
          }
          return client.query(sql, params);
        },
        release: () => client.release(),
      };
    },
  };
  await assert.rejects(migrate(failedUpgradePool), /late migration receipt failure/);
  assert.equal(injectedLateFailure, true, "Every real migration SQL ran before the final ledger fault");
  assert.deepEqual(
    await legacyDatabaseSnapshot(pg.pool),
    originalLegacy,
    "A late upgrade failure rolls back all legacy row values, attachments, columns and the 004 ledger atomically",
  );
  assert.equal(
    (await pg.pool.query("SELECT to_regclass('warehouse.entity_documents') AS relation")).rows[0].relation,
    null,
    "No table from 005 survives a failed whole upgrade",
  );
  await migrate(pg.pool);
  const rows = await pg.readState();
  assert.deepEqual(
    (
      await pg.pool.query(
        "SELECT to_jsonb(p) - ARRAY['plan_year','quantity','responsible_team_id','norm_hours','materials','qualification','service_id'] AS value FROM warehouse.maintenance_plans p WHERE id=$1",
        [legacyPlan.id],
      )
    ).rows[0].value,
    priorPlan,
  );
  const migratedPlan = rows.maintenance_plans.find(
    (p) => p.id === legacyPlan.id,
  );
  assert.deepEqual(
    [
      migratedPlan.planYear,
      migratedPlan.quantity,
      migratedPlan.normHours,
      migratedPlan.responsibleTeamId,
      migratedPlan.materials,
      migratedPlan.qualification,
      migratedPlan.serviceId,
    ],
    [2030, 1, 0, null, "", "", null],
  );
  assert.equal(
    rows.users.find((u) => u.id === f.worker.id).permissions,
    null,
    "Former full-role template uses new role defaults",
  );
  assert.deepEqual(
    rows.users.find((u) => u.id === f.manager.id).permissions,
    ["workspace.read"],
    "Custom global restrictions are preserved",
  );
  assert.equal(rows.entity_documents[0].storedName, "existing.pdf");
  assert.equal(rows.entity_documents[0].storageKind, "tickets");
  assert.equal(rows.document_links[0].phase, "general");
  assert.equal(rows.ticket_workflows[0].requireBeforePhoto, false);
  assert.equal(rows.ticket_workflows[0].approvedVersion, null);
  assert.equal(
    rows.user_assignments.filter((a) => a.businessRole === "tenant").length,
    2,
  );
});
