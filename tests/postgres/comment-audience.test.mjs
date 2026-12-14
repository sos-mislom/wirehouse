import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { createFixtureAccessToken as createToken } from "../session-fixtures.mjs";

test(
  "Internal comments retain ACL through HTTP, PostgreSQL, inbox and same-user idempotency replay",
  { timeout: 120000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip(
        "TEST_POSTGRES_URL is required for isolated PostgreSQL/HTTP proof",
      );
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    const ticket = f.db.createTicket({
      unitId: f.unit.id,
      tenantId: f.tenant.id,
      leaseId: f.lease.id,
      assignedTo: f.worker.id,
      createdBy: tenant.id,
      category: "electrical",
      priority: "medium",
      title: "Освещение",
      description: "Контекст обращения",
    });
    f.db.createTicketComment({
      ticketId: ticket.id,
      authorId: f.manager.id,
      content: "Открытая история",
      audience: "client",
    });
    f.db.createTicketComment({
      ticketId: ticket.id,
      authorId: f.manager.id,
      content: "Скрытая стоимость",
      audience: "internal",
    });
    const pg = await postgresFixture(f.db.data),
      secret = "comment-audience-isolated-test-key";
    t.diagnostic("Owned disposable database migrated; checking HTTP audience paths");
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise((r) => socket.close(r));
    const child = spawn(process.execPath, ["apps/api/src/index.js"], {
      env: {
        ...process.env,
        API_HOST: "127.0.0.1",
        API_PORT: String(port),
        DATABASE_URL: pg.url,
        REDIS_URL: "",
        JWT_ACCESS_SECRET: secret,
        NOTIFICATION_CHANNELS: "in_app",
        FCM_SERVICE_ACCOUNT_JSON: "",
        FCM_SERVICE_ACCOUNT_FILE: "",
        TELEGRAM_BOT_TOKEN: "",
        VK_GROUP_TOKEN: "",
        WAREHOUSE_DOCUMENTS_PATH: `${f.dir}/documents`,
        WAREHOUSE_TICKET_ATTACHMENTS_PATH: `${f.dir}/tickets`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
      await pg.cleanup();
    });
    const base = `http://127.0.0.1:${port}`;
    for (let ready = false, deadline = performance.now() + 30000; !ready;) {
      if (child.exitCode !== null || performance.now() > deadline) throw Error(output);
      ready = await fetch(`${base}/health`)
        .then((r) => r.ok)
        .catch(() => false);
      if (!ready) await new Promise((r) => setTimeout(r, 50));
    }
    const call = async (path, user, method = "GET", body, key) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          Authorization: `Bearer ${createToken({ sub: user.id, role: user.role }, secret)}`,
          "Content-Type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: response.status,
        body: await response.json(),
        replayed: response.headers.get("idempotent-replayed"),
      };
    };
    const comments = `/api/tickets/${ticket.id}/comments`;
    assert.deepEqual(
      (await call(comments, tenant)).body.items.map((c) => c.content),
      ["Открытая история"],
    );
    assert.equal(
      (await call("/api/tickets", tenant)).body.items.find(
        (x) => x.id === ticket.id,
      ).commentCount,
      1,
    );
    assert.equal(
      (
        await call(
          "/api/tickets?q=" + encodeURIComponent("Скрытая стоимость"),
          tenant,
        )
      ).body.items.length,
      0,
    );
    const command = {
        content: "Внутренний план исполнителя",
        audience: "internal",
      },
      key = "internal-comment-0000001";
    const first = await call(comments, f.worker, "POST", command, key);
    assert.equal(first.status, 201);
    assert.equal(first.body.item.audience, "internal");
    const replay = await call(comments, f.worker, "POST", command, key);
    assert.equal(replay.replayed, "true");
    assert.deepEqual(replay.body, first.body);
    assert.equal(
      (
        await call(
          comments,
          f.worker,
          "POST",
          { ...command, audience: "client" },
          key,
        )
      ).status,
      422,
    );
    assert.equal(
      (
        await call(comments, tenant, "POST", {
          content: "Нельзя",
          audience: "internal",
        })
      ).status,
      403,
    );
    assert.equal(
      (await call("/api/notifications", tenant)).body.items.some((n) =>
        n.message?.includes(command.content),
      ),
      false,
    );
    assert.equal(
      (await call("/api/notifications", f.manager)).body.items.some(
        (n) => n.message === command.content,
      ),
      true,
    );
    const publicReply = await call(
      comments,
      f.worker,
      "POST",
      { content: "Приедем в десять", audience: "client" },
      "public-comment-00000001",
    );
    assert.equal(publicReply.status, 201);
    assert.equal((await call(comments, tenant)).body.items.length, 2);
    assert.equal(
      (await call("/api/notifications", tenant)).body.items.some(
        (n) => n.message === "Приедем в десять",
      ),
      true,
    );
    t.diagnostic("Shared/internal messages, inbox and original idempotent replay passed; checking changed role");
    await pg.pool.query(
      "UPDATE warehouse.users SET role='tenant',tenant_id=$2,property_id=NULL,permissions=NULL WHERE id=$1",
      [f.worker.id, f.tenant.id],
    );
    await pg.pool.query(
      "DELETE FROM warehouse.user_assignments WHERE user_id=$1",
      [f.worker.id],
    );
    await pg.pool.query(
      "INSERT INTO warehouse.user_assignments(id,user_id,business_role,scope_type,scope_id,permissions,valid_from,valid_to,retain_history,origin,reason,created_at,updated_at) SELECT 'role-change-grant', $1, 'tenant',scope_type,scope_id,permissions,valid_from,valid_to,retain_history,'manual','Current tenant scope',now(),now() FROM warehouse.user_assignments WHERE user_id=$2 AND scope_id=$3 LIMIT 1",
      [f.worker.id, tenant.id, f.lease.id],
    );
    const changed = { ...f.worker, role: "tenant" };
    assert.equal((await call(comments, changed)).status, 200);
    const deniedReplay = await call(comments, changed, "POST", command, key);
    assert.equal(deniedReplay.status, 403);
    assert.equal(
      JSON.stringify(deniedReplay.body).includes(command.content),
      false,
    );
    assert.equal(
      (await call(comments, changed)).body.items.some(
        (c) => c.id === first.body.item.id,
      ),
      false,
    );
    const count = await pg.pool.query(
      "SELECT count(*)::int AS n FROM warehouse.ticket_comments WHERE id=$1",
      [first.body.item.id],
    );
    assert.equal(count.rows[0].n, 1);
  },
);
