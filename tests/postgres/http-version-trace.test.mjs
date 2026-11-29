import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import WebSocket from "ws";
import { chromium } from "playwright";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import {
  createFixtureAccessToken,
  fixtureSessionId,
} from "../session-fixtures.mjs";
import {
  saveSource,
  rotateSourceToken,
} from "../../apps/api/src/domain/accounting.js";

test(
  "Actual legacy/v1 HTTP and WebSocket paths retain cookie/CSRF, signed files, ACL, one receipt and request/trace identity",
  { timeout: 180000 },
  async (t) => {
    const f = fixture();
    t.after(f.cleanup);
    const ticket = f.db.createTicket(
      {
        unitId: f.unit.id,
        tenantId: f.tenant.id,
        assignedTo: f.worker.id,
        category: "other",
        priority: "medium",
        title: "Version boundary fixture",
        description: "Scoped fixture",
      },
      f.manager.id,
    );
    const source = saveSource(f.db, f.admin, null, {
        name: "Source boundary fixture",
        environment: "test",
        active: true,
      }),
      sourceAuth = rotateSourceToken(f.db, source.id);
    const app = await startBusinessHttp(t, f);
    const token = (user) =>
        createFixtureAccessToken({ sub: user.id, role: user.role }, app.secret),
      traceId = "b".repeat(32);
    const raw = async (
      route,
      {
        user = f.manager,
        method = "GET",
        body,
        key,
        bearer = user ? token(user) : undefined,
      } = {},
    ) => {
      const response = await fetch(app.base + route, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-Trace-ID": traceId,
          "X-Request-ID": "untrusted-fixed-id",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { response, body: await response.json() };
    };
    const v1 = await raw("/api/v1/properties"),
      legacy = await raw("/api/properties");
    assert.equal(v1.response.status, 200);
    assert.deepEqual(v1.body, legacy.body);
    assert.equal(v1.response.headers.get("api-version"), "1");
    assert.equal(v1.response.headers.get("x-trace-id"), traceId);
    assert.notEqual(
      v1.response.headers.get("x-request-id"),
      legacy.response.headers.get("x-request-id"),
    );
    const unsupported = await raw("/api/v2/properties");
    assert.equal(unsupported.response.status, 404);
    assert.equal(unsupported.body.code, "API_VERSION_UNSUPPORTED");
    assert.equal(
      unsupported.body.requestId,
      unsupported.response.headers.get("x-request-id"),
    );
    for (const prefix of ["/api", "/api/v1"]) {
      const capabilities = await raw(
        `${prefix}/integrations/accounting/${source.id}/capabilities`,
        { bearer: sourceAuth.token },
      );
      assert.equal(capabilities.response.status, 200);
      assert.equal(capabilities.body.sourceId, source.id);
      const denied = await raw(
        `${prefix}/integrations/accounting/${source.id}/capabilities`,
      );
      assert.equal(denied.response.status, 401);
    }
    const key = "alias-exactly-once-comment-20261129",
      body = { content: "Alias command written once", audience: "internal" },
      route = `/tickets/${ticket.id}/comments`;
    const created = await raw("/api/v1" + route, { method: "POST", body, key }),
      replay = await raw("/api" + route, { method: "POST", body, key });
    assert.equal(created.response.status, 201, JSON.stringify(created.body));
    assert.equal(replay.response.headers.get("idempotent-replayed"), "true");
    assert.deepEqual(created.body, replay.body);
    assert.notEqual(
      created.response.headers.get("x-request-id"),
      replay.response.headers.get("x-request-id"),
    );
    const state = await app.pg.readState();
    assert.equal(
      state.ticket_comments.filter((c) => c.content === body.content).length,
      1,
    );
    const audit = state.audit_log.find(
      (row) =>
        row.entityType === "ticket_comments" &&
        row.entityId === created.body.item.id,
    );
    assert.equal(
      audit.changes.requestId,
      created.response.headers.get("x-request-id"),
    );
    assert.equal(audit.changes.trace_id, traceId);

    const pdf = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n",
    );
    const upload = await raw("/api/v1/documents", {
      method: "POST",
      body: {
        name: "Boundary attachment.pdf",
        fileName: "attachment.pdf",
        category: "instruction",
        mimeType: "application/pdf",
        contentBase64: pdf.toString("base64"),
        accessLevel: "context",
        links: [{ entityType: "units", entityId: f.unit.id, phase: "general" }],
      },
    });
    assert.equal(upload.response.status, 200, JSON.stringify(upload.body));
    const grant = await raw(`/api/v1/documents/${upload.body.item.id}/access`, {
      method: "POST",
      body: {},
    });
    assert.equal(grant.response.status, 200);
    for (const path of [
      grant.body.url,
      grant.body.url.replace(/^\/api\//, "/api/v1/"),
    ]) {
      const file = await fetch(app.base + path);
      assert.equal(file.status, 200);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
      assert.match(file.headers.get("cache-control"), /no-store/);
    }
    await app.pg.pool.query(
      "UPDATE warehouse.auth_sessions SET revoked_at=now() WHERE id=$1",
      [fixtureSessionId(f.manager.id)],
    );
    assert.equal(
      (await fetch(app.base + grant.body.url.replace(/^\/api\//, "/api/v1/")))
        .status,
      403,
    );

    // A real browser handles HttpOnly cookies; no Cookie header is synthesized.
    const browser = await chromium.launch();
    t.after(() => browser.close());
    for (const prefix of ["/api", "/api/v1"]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(app.base + "/health");
        const result = await page.evaluate(
          async ({ prefix, email }) => {
            const call = async (path, body, csrf) => {
              const response = await fetch(path, {
                method: body === undefined ? "GET" : "POST",
                credentials: "include",
                headers: {
                  "Content-Type": "application/json",
                  ...(csrf ? { "X-CSRF-Token": csrf } : {}),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
              });
              return {
                status: response.status,
                body: await response.json(),
                requestId: response.headers.get("x-request-id"),
              };
            };
            const login = await call(prefix + "/auth/staff/login", {
              email,
              password: "test-password-123",
              client: {
                transport: "web",
                deviceId: crypto.randomUUID(),
                deviceLabel: "Version fixture browser",
              },
            });
            if (login.status !== 200)
              return { loginStatus: login.status, code: login.body.code };
            const bootstrap = await call(prefix + "/auth/csrf");
            const denied = await call(prefix + "/auth/refresh", {
              rotationId: crypto.randomUUID(),
            });
            const refreshed = await call(
              prefix + "/auth/refresh",
              { rotationId: crypto.randomUUID() },
              bootstrap.body.csrfToken,
            );
            const crossPrefix = prefix === "/api" ? "/api/v1" : "/api";
            const cross = await call(crossPrefix + "/auth/csrf");
            const logout = await call(
              crossPrefix + "/auth/logout",
              {},
              cross.body.csrfToken,
            );
            const after = await call(prefix + "/auth/csrf");
            return {
              loginStatus: login.status,
              noRefreshInWeb: !login.body.refreshToken,
              httpOnlyInvisible: !document.cookie.includes("warehouse_refresh"),
              bootstrapStatus: bootstrap.status,
              deniedStatus: denied.status,
              deniedCode: denied.body.code,
              deniedCorrelation: denied.body.requestId === denied.requestId,
              refreshedStatus: refreshed.status,
              sameFamily: refreshed.body.sessionId === login.body.sessionId,
              crossStatus: cross.status,
              logoutStatus: logout.status,
              afterStatus: after.status,
            };
          },
          { prefix, email: f.manager.email },
        );
        assert.deepEqual(result, {
          loginStatus: 200,
          noRefreshInWeb: true,
          httpOnlyInvisible: true,
          bootstrapStatus: 200,
          deniedStatus: 403,
          deniedCode: "CSRF_REQUIRED",
          deniedCorrelation: true,
          refreshedStatus: 200,
          sameFamily: true,
          crossStatus: 200,
          logoutStatus: 200,
          afterStatus: 401,
        });
        assert.ok(
          !(await context.cookies()).some(
            (c) => c.name === "warehouse_refresh",
          ),
        );
      } finally {
        await context.close();
      }
    }
    // Protocol1 frames remain identical for old clients. Only an opaque trace ID
    // is allowed in the new optional upgrade query; credentials never enter it.
    const connect = async (path, expected = 101) => {
      const ws = new WebSocket(app.base.replace("http:", "ws:") + path, {
        origin: app.base,
      });
      ws.on("error", () => {});
      if (expected !== 101) {
        const status = await new Promise((resolve) =>
          ws.once("unexpected-response", (_request, response) => {
            response.resume();
            resolve(response.statusCode);
            ws.terminate();
          }),
        );
        assert.equal(status, expected);
        return;
      }
      let headers;
      ws.once("upgrade", (response) => {
        headers = response.headers;
      });
      await new Promise((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      ws.send(
        JSON.stringify({
          type: "authenticate",
          protocol: 1,
          token: token(f.worker),
        }),
      );
      const message = JSON.parse(
        String(
          await new Promise((resolve, reject) => {
            ws.once("message", resolve);
            ws.once("close", (code) =>
              reject(Error("Premature close " + code)),
            );
          }),
        ),
      );
      assert.equal(message.type, "ready");
      assert.deepEqual(Object.keys(message).sort(), [
        "cursor",
        "protocol",
        "resources",
        "type",
      ]);
      assert.match(headers["x-request-id"], /^[0-9a-f-]{36}$/);
      if (path.includes("trace_id"))
        assert.equal(headers["x-trace-id"], traceId);
      ws.close();
      await new Promise((resolve) => ws.once("close", resolve));
    };
    await connect("/api/realtime");
    await connect("/api/v1/realtime?trace_id=" + traceId);
    await connect(
      "/api/v1/realtime?trace_id=" + traceId + "&trace_id=" + traceId,
      403,
    );
    await connect("/api/v1/realtime?token=must-never-be-accepted", 403);
  },
);
