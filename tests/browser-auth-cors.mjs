import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";

test(
  "Trusted credentialed cross-origin auth onboarding/errors work before the login router; untrusted origins stay blocked",
  { timeout: 120000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const web = http
      .createServer((req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end(
          '<!doctype html><html lang="ru"><title>Проверка входа</title><p>Проверка входа</p></html>',
        );
      })
      .listen(0, "0.0.0.0");
    await once(web, "listening");
    const origin = `http://127.0.0.1:${web.address().port}`,
      untrusted = `http://127.0.0.2:${web.address().port}`;
    const { base } = await startBusinessHttp(t, f, {
      env: { AUTH_ALLOWED_ORIGINS: origin },
    });
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => web.close(resolve));
    });
    const page = await browser.newPage();
    await page.goto(origin);
    const read = (path) =>
      page.evaluate(
        async ({ api, path }) => {
          const response = await fetch(api + path, {
            credentials: "include",
            headers: { "X-Trace-ID": "1234567890abcdef1234567890abcdef" },
          });
          return { status: response.status, body: await response.json() };
        },
        { api: base, path },
      );
    for (const path of [
      "/api/auth/tenant/onboarding",
      "/api/v1/auth/tenant/onboarding",
    ]) {
      const result = await read(path);
      assert.equal(result.status, 200);
      assert.ok(Array.isArray(result.body.channels));
    }
    const csrf = await read("/api/v1/auth/csrf");
    assert.equal(csrf.status, 401);
    assert.equal(typeof csrf.body.code, "string");
    assert.match(csrf.body.traceId, /^[a-f0-9]{32}$/);
    const invalid = await page.evaluate(async (api) => {
      const response = await fetch(api + "/api/v1/auth/staff/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return { status: response.status, body: await response.json() };
    }, base);
    assert.equal(invalid.status, 400);
    const native = await fetch(base + "/api/v1/auth/tenant/onboarding", {
      method: "OPTIONS",
      headers: {
        Origin: "capacitor://localhost",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "X-Trace-ID",
      },
    });
    assert.equal(native.status, 204);
    assert.equal(
      native.headers.get("access-control-allow-origin"),
      "capacitor://localhost",
    );
    assert.equal(
      native.headers.get("access-control-allow-credentials"),
      "true",
    );
    await page.goto(untrusted);
    const blocked = await page.evaluate(async (api) => {
      try {
        await fetch(api + "/api/v1/auth/tenant/onboarding", {
          credentials: "include",
          headers: { "X-Trace-ID": "1234567890abcdef1234567890abcdef" },
        });
        return false;
      } catch (error) {
        return error instanceof TypeError;
      }
    }, base);
    assert.equal(blocked, true);
    const denied = await fetch(base + "/api/v1/auth/tenant/onboarding", {
      method: "OPTIONS",
      headers: {
        Origin: untrusted,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "X-Trace-ID",
      },
    });
    assert.equal(denied.status, 403);
    assert.notEqual(
      denied.headers.get("access-control-allow-credentials"),
      "true",
    );
    assert.notEqual(
      denied.headers.get("access-control-allow-origin"),
      untrusted,
    );
  },
);
