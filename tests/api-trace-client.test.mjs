import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const root = path.resolve(".local/api-trace-client");
fs.mkdirSync(root, { recursive: true });
const temporary = fs.mkdtempSync(path.join(root, "run-"));
const source = (name) =>
  JSON.stringify(path.resolve("apps/web/src/" + name).replaceAll("\\", "/"));
fs.writeFileSync(
  path.join(temporary, "entry.js"),
  `export*from${source("api/client.ts")};export*from${source("api/session.ts")};export*from${source("api/request-trace.ts")};`,
);
await build({
  root: temporary,
  configFile: false,
  logLevel: "silent",
  define: {
    "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(
      "https://trace-fixture.invalid",
    ),
    "import.meta.env.VITE_WAREHOUSE_API_VERSION": JSON.stringify("v1"),
  },
  build: {
    outDir: path.join(temporary, "dist"),
    minify: false,
    lib: {
      entry: path.join(temporary, "entry.js"),
      formats: ["es"],
      fileName: () => "trace.mjs",
    },
  },
});
const client = await import(
  pathToFileURL(path.join(temporary, "dist/trace.mjs")).href
);
test.after(() => {
  assert.ok(
    fs.realpathSync(temporary).startsWith(fs.realpathSync(root) + path.sep),
  );
  fs.rmSync(temporary, { recursive: true, force: true });
});
const envelope = (offset = 0) => {
  const iat = Math.floor(Date.now() / 1000) + offset,
    exp = iat + 900,
    userId = "fixture-user",
    sessionId = "fixture-family";
  return {
    token: `fixture.${Buffer.from(JSON.stringify({ type: "access", aud: "warehouse-api", sub: userId, sid: sessionId, iat, exp })).toString("base64url")}.fixture`,
    userId,
    sessionId,
    expiresAt: new Date(exp * 1000).toISOString(),
    csrfToken: "fixture-csrf",
    user: { id: userId, fullName: "Fixture", role: "worker" },
  };
};
const reply = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
function environment(t) {
  const old = {
    fetch: globalThis.fetch,
    localStorage: globalThis.localStorage,
    navigator: globalThis.navigator,
  };
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks: null },
  });
  t.after(async () => {
    await client.clearAuthentication();
    globalThis.fetch = old.fetch;
    globalThis.localStorage = old.localStorage;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: old.navigator,
    });
  });
}
test("Versioned client retains one logical trace and command key across a real 401 refresh/retry", async (t) => {
  environment(t);
  const first = envelope(),
    next = envelope(1),
    calls = [];
  await client.acceptAuthentication(first);
  globalThis.fetch = async (url, options) => {
    const headers = new Headers(options.headers),
      path = new URL(url).pathname;
    calls.push({
      path,
      trace: headers.get("X-Trace-ID"),
      key: headers.get("Idempotency-Key"),
      body: options.body,
    });
    if (path === "/api/v1/auth/csrf")
      return reply(200, {
        csrfToken: first.csrfToken,
        sessionId: first.sessionId,
        userId: first.userId,
      });
    if (path === "/api/v1/auth/refresh") return reply(200, next);
    return calls.filter((c) => c.path === "/api/v1/tickets/fixture/comments")
      .length === 1
      ? reply(401, { error: "Renew session", code: "ACCESS_EXPIRED" })
      : reply(200, { item: { id: "one-result" } });
  };
  const result = await client.apiRequest("/api/tickets/fixture/comments", {
    method: "POST",
    token: first.token,
    body: { content: "One command", audience: "internal" },
    idempotencyKey: "unchanged-original-command-key",
  });
  assert.equal(result.item.id, "one-result");
  const commands = calls.filter((c) => c.path.includes("/comments"));
  assert.equal(commands.length, 2);
  assert.equal(commands[0].trace, commands[1].trace);
  assert.match(commands[0].trace, /^[a-f0-9]{32}$/);
  assert.equal(commands[0].key, "unchanged-original-command-key");
  assert.equal(commands[1].key, commands[0].key);
  assert.equal(commands[0].body, commands[1].body);
  assert.equal(calls.filter((c) => c.path.endsWith("/auth/refresh")).length, 1);
  assert.ok(
    JSON.parse(calls.find((c) => c.path.endsWith("/auth/refresh")).body)
      .rotationId,
  );
});
test("User-facing API errors include the immutable server reference; forged metadata and cancellation are not displayed as correlation", async (t) => {
  environment(t);
  const auth = envelope(),
    requestId = "12e0042e-80a7-4fac-8ff1-6ccf416b99b4",
    traceId = "d".repeat(32);
  await client.acceptAuthentication(auth);
  globalThis.fetch = async () =>
    reply(
      403,
      {
        error: "Access denied",
        code: "CONTEXT_PERMISSION_DENIED",
        requestId: "forged",
        traceId: "forged",
      },
      { "X-Request-ID": requestId, "X-Trace-ID": traceId },
    );
  await assert.rejects(
    client.apiRequest("/api/properties", { token: auth.token }),
    (error) =>
      error.requestId === requestId &&
      error.traceId === traceId &&
      error.message.includes(requestId) &&
      !error.message.includes("forged"),
  );
  globalThis.fetch = async () => {
    throw new TypeError("fixture private transport detail");
  };
  await assert.rejects(
    client.apiRequest("/api/properties", { token: auth.token }),
    (error) =>
      error.code === "NETWORK_ERROR" &&
      /^[a-f0-9]{32}$/.test(error.traceId) &&
      !error.message.includes("private transport"),
  );
  // A read that did not load says so (the offline notice covers it); an
  // action that was not saved keeps the plain «could not reach» wording.
  await assert.rejects(
    client.apiRequest("/api/properties", { token: auth.token }),
    (error) => error.message.startsWith("Не удалось загрузить данные"),
  );
  await assert.rejects(
    client.apiRequest("/api/properties", {
      token: auth.token,
      method: "POST",
      body: { name: "fixture" },
    }),
    (error) =>
      error.code === "NETWORK_ERROR" &&
      error.message.startsWith("Не удалось связаться с сервером"),
  );
  globalThis.fetch = async () => {
    throw new DOMException("cancelled fixture", "AbortError");
  };
  await assert.rejects(
    client.apiRequest("/api/properties", { token: auth.token }),
    (error) =>
      error.name === "AbortError" && !error.requestId && !error.traceId,
  );
  assert.deepEqual(
    client.errorCorrelation(reply(400, {}), {
      requestId: "private@example.invalid",
      traceId: "unsafe-value",
    }),
    {},
  );
});
