import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import {
  resolveHttpApiPath,
  versionedApiPath,
} from "../packages/contracts/src/api-version.ts";
import {
  canonicalizeApiUrl,
  currentRequestTrace,
  errorEnvelope,
  traceForRequest,
  withRequestTrace,
} from "../apps/api/src/http/request-trace.js";
import { appendAudit } from "../apps/api/src/persistence/audit.js";

test("v1 aliases select the same unversioned contract while unsupported versions fail closed", () => {
  assert.deepEqual(
    resolveHttpApiPath("/api/v1/integrations/accounting/source/messages"),
    {
      canonicalPath: "/api/integrations/accounting/source/messages",
      apiVersion: "1",
      entry: "v1",
      supported: true,
    },
  );
  for (const p of [
    "/api/v2/auth/refresh",
    "/api/v01/tickets",
    "/api/v1beta/tickets",
  ])
    assert.equal(resolveHttpApiPath(p).supported, false);
  assert.equal(
    resolveHttpApiPath("/api/integrations/accounting/source/messages").entry,
    "legacy",
  );
  assert.equal(
    versionedApiPath("/api/documents/access/signed-token?x=1"),
    "/api/v1/documents/access/signed-token?x=1",
  );
  assert.equal(versionedApiPath("/api/v1/tickets"), "/api/v1/tickets");
  const request = { url: "/api/v1/tickets?q=%D0%A2+value&x=1%2F2" },
    url = new URL(request.url, "https://example.invalid");
  canonicalizeApiUrl(request, url);
  assert.equal(request.url, "/api/tickets?q=%D0%A2+value&x=1%2F2");
  assert.throws(
    () =>
      canonicalizeApiUrl(
        { url: "/api/v2/tickets" },
        new URL("https://example.invalid/api/v2/tickets"),
      ),
    (error) => error.code === "API_VERSION_UNSUPPORTED" && error.status === 404,
  );
});

test("Request identity is immutable and independent from untrusted correlation/authentication fields", () => {
  const request = {
      headers: {
        "x-request-id": "attacker-chosen",
        "x-trace-id": "a".repeat(32),
      },
    },
    trace = traceForRequest(request);
  assert.match(trace.requestId, /^[a-f0-9-]{36}$/);
  assert.notEqual(trace.requestId, request.headers["x-request-id"]);
  assert.equal(trace.traceId, "a".repeat(32));
  assert.ok(Object.isFrozen(trace));
  assert.equal(traceForRequest(request, "b".repeat(32)), trace);
  for (const bad of [
    "0".repeat(32),
    "HEADER\r\nINJECTION",
    ["a".repeat(32)],
    "private-user@email.invalid",
  ]) {
    const actual = traceForRequest({ headers: { "x-trace-id": bad } });
    assert.match(actual.traceId, /^[a-f0-9]{32}$/);
    assert.notEqual(actual.traceId, bad);
  }
});

test("nested error fields preserve field validation and remove internal diagnostics", () => {
  const trace = { requestId: "request-id", traceId: "trace-id" };
  const envelope = errorEnvelope({
    error: "Check a field",
    fields: [{ field: "period", detail: { code: "REQUIRED", stackTrace: "private", cause: { internal: true } } }],
    debug: { value: "private" },
  }, trace);
  assert.deepEqual(envelope, {
    error: "Check a field", fields: [{ field: "period", detail: { code: "REQUIRED" } }], ...trace,
  });
});

test(
  "Real HTTP trace headers/error envelopes/audit remain consistent across concurrent aliases without logging PII",
  { timeout: 10000 },
  async (t) => {
    const events = [],
      ids = [],
      privateText = "private-fixture-token-never-log-this";
    const server = http.createServer(
      withRequestTrace(
        async (request, response) => {
          try {
            const url = new URL(request.url, "http://localhost");
            canonicalizeApiUrl(request, url);
            const trace = currentRequestTrace();
            ids.push(trace.requestId);
            await new Promise((resolve) =>
              setTimeout(resolve, url.pathname.endsWith("slow") ? 20 : 1),
            );
            if (url.pathname === "/api/error") {
              const body = JSON.stringify({
                error: "Check a field",
                code: "INVALID_REQUEST",
                requestId: "spoofed",
                traceId: "spoofed",
                stack: privateText,
                cause: privateText,
              });
              response
                .setHeader("X-Request-ID", "changed")
                .writeHead(400, {
                  "Content-Type": "application/json",
                  "X-Trace-ID": "changed",
                  "Content-Length": Buffer.byteLength(body),
                })
                .end(body);
              return;
            }
            const before = { properties: [] },
              after = {
                properties: [
                  { id: "fixture-property", name: "Fixture property" },
                ],
                audit_log: [],
              };
            appendAudit(before, after);
            response.writeHead(200, {
              "Content-Type": "application/json",
              "Access-Control-Expose-Headers": "Content-Disposition",
            });
            response.end(
              JSON.stringify({
                path: request.url,
                requestId: trace.requestId,
                audit: after.audit_log[0].changes,
              }),
            );
          } catch (error) {
            response.writeHead(error.status ?? 500, {
              "Content-Type": "application/json",
            });
            response.end(
              JSON.stringify({ error: error.message, code: error.code }),
            );
          }
        },
        { logger: (value) => events.push(value) },
      ),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const responses = await Promise.all(
      ["/api/slow", "/api/v1/fast"].map((p, i) =>
        fetch(origin + p + `?signed=${privateText}`, {
          headers: {
            Authorization: `Bearer ${privateText}`,
            "X-Request-ID": privateText,
            "X-Trace-ID": String(i + 1).repeat(32),
          },
        }),
      ),
    );
    for (const [i, response] of responses.entries()) {
      const body = await response.json(),
        id = response.headers.get("x-request-id");
      assert.equal(body.requestId, id);
      assert.equal(body.audit.requestId, id);
      assert.equal(body.audit.trace_id, String(i + 1).repeat(32));
      assert.ok(!body.path.includes("/api/v1/"));
      assert.equal(
        response.headers.get("x-trace-id"),
        String(i + 1).repeat(32),
      );
      assert.match(
        response.headers.get("access-control-expose-headers"),
        /Content-Disposition/,
      );
      assert.match(
        response.headers.get("access-control-expose-headers"),
        /X-Request-ID/,
      );
    }
    assert.equal(new Set(ids).size, 2);
    const failed = await fetch(origin + "/api/v1/error", {
        headers: { "X-Trace-ID": "c".repeat(32) },
      }),
      error = await failed.json();
    assert.equal(failed.status, 400);
    assert.equal(error.requestId, failed.headers.get("X-Request-ID"));
    assert.equal(error.traceId, "c".repeat(32));
    assert.ok(!error.stack && !error.cause);
    assert.equal(error.error, "Check a field");
    const unsupported = await fetch(origin + "/api/v2/error");
    assert.equal(unsupported.status, 404);
    assert.equal((await unsupported.json()).code, "API_VERSION_UNSUPPORTED");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(events.length, 4);
    assert.ok(!JSON.stringify(events).includes(privateText));
    assert.ok(
      events.every((e) =>
        Object.keys(e).every((k) =>
          [
            "event",
            "requestId",
            "trace_id",
            "method",
            "status",
            "durationMs",
          ].includes(k),
        ),
      ),
    );
  },
);
