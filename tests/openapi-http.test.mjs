import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { createOpenApiRoutes } from "../apps/api/src/routes/openapi.js";

async function serverFor(t, options) {
  const route = createOpenApiRoutes(options),
    server = http.createServer(async (request, response) => {
      if (
        !(await route(
          request,
          response,
          new URL(request.url, "http://localhost"),
        ))
      ) {
        response.writeHead(404);
        response.end();
      }
    });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
test("Static OpenAPI endpoint serves exact public metadata, safe caching/HEAD and no request/session secrets", async (t) => {
  const origin = await serverFor(t),
    sentinel = "private-session-value-not-part-of-spec",
    response = await fetch(`${origin}/api/openapi.json?ignored=1`, {
      headers: {
        Authorization: `Bearer ${sentinel}`,
        Cookie: `warehouse_refresh=${sentinel}`,
      },
    });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
  const text = await response.text(),
    spec = JSON.parse(text),
    etag = response.headers.get("etag");
  assert.equal(spec.openapi, "3.1.1");
  assert.ok(spec.paths["/api/auth/me"]);
  assert.ok(!text.includes(sentinel));
  assert.equal(
    Buffer.byteLength(text),
    Number(response.headers.get("content-length")),
  );
  assert.match(etag, /^"[0-9a-f]{64}"$/);
  const head = await fetch(`${origin}/api/openapi.json`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("etag"), etag);
  assert.equal(await head.text(), "");
  const cached = await fetch(`${origin}/api/openapi.json`, {
    headers: { "If-None-Match": `W/${etag}` },
  });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), "");
  const denied = await fetch(`${origin}/api/openapi.json`, {
    method: "POST",
    body: sentinel,
  });
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("allow"), "GET, HEAD");
  assert.equal((await denied.json()).code, "METHOD_NOT_ALLOWED");
  assert.equal((await fetch(`${origin}/api/openapi.json/extra`)).status, 404);
});
test("Missing static spec fails without leaking a local path or internal exception", async (t) => {
  const origin = await serverFor(t, {
      specUrl: new URL(
        "./nonexistent-wirehouse-fixture/openapi.json",
        import.meta.url,
      ),
    }),
    response = await fetch(`${origin}/api/openapi.json`);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const text = await response.text();
  assert.equal(JSON.parse(text).code, "OPENAPI_UNAVAILABLE");
  assert.ok(
    !text.includes("nonexistent-wirehouse") && !text.includes("ENOENT"),
  );
});
