import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";

async function servePrepared() {
  const root = path.resolve(
    process.env.WAREHOUSE_MOBILE_TEST_ROOT ?? ".local/mobile/app/www",
  );
  assert.ok(
    fs.existsSync(path.join(root, "index.html")),
    "Prepare a matched mobile bundle before testing",
  );
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "../build-manifest.json"), "utf8"),
  );
  assert.deepEqual([...manifest.roles].sort(), [
    "admin",
    "manager",
    "tenant",
    "worker",
  ]);
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      ),
      file = path.resolve(
        root,
        "." + (pathname === "/" ? "/index.html" : pathname),
      );
    if (
      !file.startsWith(root + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader(
      "Content-Type",
      file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".svg")
            ? "image/svg+xml"
            : "text/html",
    );
    res.end(fs.readFileSync(file));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, manifest, url: `http://127.0.0.1:${server.address().port}` };
}
function fixtureSession() {
  const now = Math.floor(Date.now() / 1000),
    userId = "b03b527d-b34e-4bd1-a655-4eca07df20e0",
    sessionId = "3d261c37-b650-446b-b9f4-fe018e75f737";
  const token =
    "fixture." +
    Buffer.from(
      JSON.stringify({
        type: "access",
        aud: "warehouse-api",
        sub: userId,
        sid: sessionId,
        iat: now,
        exp: now + 900,
      }),
    ).toString("base64url") +
    ".fixture";
  return {
    token,
    refreshToken: "fake-native-refresh-for-test-only",
    sessionId,
    userId,
    expiresAt: new Date((now + 900) * 1000).toISOString(),
  };
}
async function nativeFixture(
  page,
  session,
  { available = true, locked = false } = {},
) {
  await page.addInitScript(
    ({ session, available, locked }) => {
      window.__nativeFixture = { session, calls: [] };
      const fixture = window.__nativeFixture;
      localStorage.setItem(
        "warehouse-platform-token",
        "invalid-legacy-fixture-access",
      );
      window.androidBridge = {};
      window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        isPluginAvailable: (name) =>
          name === "Preferences" ||
          (available && name === "WarehouseSecureSession"),
        PluginHeaders: [
          {
            name: "Preferences",
            methods: ["get", "set", "remove"].map((name) => ({
              name,
              rtype: "promise",
            })),
          },
          ...(available
            ? [
                {
                  name: "WarehouseSecureSession",
                  methods: ["read", "write", "clear", "seal", "unseal"].map(
                    (name) => ({ name, rtype: "promise" }),
                  ),
                },
              ]
            : []),
        ],
        nativePromise: async (plugin, method, options = {}) => {
          fixture.calls.push(plugin + "." + method);
          if (plugin === "Preferences")
            return method === "get"
              ? { value: "invalid-legacy-preferences-access" }
              : {};
          if (plugin !== "WarehouseSecureSession")
            throw Error("Unexpected plugin fixture call");
          if (method === "read") {
            if (locked)
              throw Object.assign(Error("Fixture locked"), {
                code: "SECURE_SESSION_LOCKED",
              });
            return { session: fixture.session };
          }
          if (method === "write") {
            fixture.session = options.session;
            return {};
          }
          if (method === "clear") {
            fixture.session = null;
            return {};
          }
          throw Error(
            "OS encryption is tested on the physical device, not simulated here",
          );
        },
      };
    },
    { session, available, locked },
  );
}
async function mockApi(page, { role = "worker", mode = "network" } = {}) {
  const reads = [],
    headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers":
        "Authorization,Content-Type,X-Trace-ID,Idempotency-Key",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    };
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      endpoint = new URL(req.url()).pathname.replace(/^\/api\/v1\//, "/api/");
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    reads.push({
      path: endpoint,
      method: req.method(),
      authorization: req.headers().authorization ?? null,
    });
    const json = (value, status = 200) =>
      route.fulfill({ status, headers, json: value });
    if (endpoint === "/api/auth/tenant/onboarding")
      return json({ channels: [] });
    if (endpoint === "/api/auth/me") {
      if (mode === "network") return route.abort("failed");
      if (mode === "expired")
        return json({ message: "Войдите заново", code: "AUTH_REQUIRED" }, 401);
      return json({
        user: {
          id: fixtureSession().userId,
          role,
          permissions: [],
          fullName: "Тестовый участник",
        },
      });
    }
    if (endpoint === "/api/auth/refresh")
      return json({ message: "Войдите заново", code: "REFRESH_INVALID" }, 401);
    if (endpoint === "/api/dashboard/overview" || endpoint === "/api/tickets")
      return json(
        { message: "Сервис временно недоступен", code: "FIXTURE_UNAVAILABLE" },
        503,
      );
    return json(
      { message: "Unexpected fixture request", code: "FIXTURE_UNEXPECTED" },
      500,
    );
  });
  return reads;
}

test(
  "Prepared native bundle uses only the atomic protected pair, retains it offline and clears rejected credentials",
  { timeout: 120000 },
  async (t) => {
    const prepared = await servePrepared(),
      browser = await chromium.launch();
    t.after(() => browser.close());
    t.after(() => new Promise((r) => prepared.server.close(r)));
    for (const mode of ["network", "expired", "locked", "unavailable"]) {
      const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
        }),
        page = await context.newPage(),
        session = fixtureSession();
      try {
        await nativeFixture(page, session, {
          available: mode !== "unavailable",
          locked: mode === "locked",
        });
        const reads = await mockApi(page, { mode });
        await page.goto(prepared.url);
        await page.locator(".auth-shell").waitFor();
        if (mode === "network")
          await page
            .getByRole("button", { name: "Повторить подключение", exact: true })
            .waitFor();
        if (mode === "locked")
          await page
            .getByText("Разблокируйте телефон и повторите вход.", {
              exact: true,
            })
            .waitFor();
        if (mode === "expired")
          await page.waitForFunction(
            () => window.__nativeFixture.session === null,
          );
        const state = await page.evaluate(() => ({
          present: !!window.__nativeFixture.session,
          calls: window.__nativeFixture.calls,
          legacyLocalAbsent:
            localStorage.getItem("warehouse-platform-token") === null,
        }));
        assert.equal(state.present, mode !== "expired", mode);
        assert.equal(state.legacyLocalAbsent, true, mode);
        assert.ok(state.calls.includes("Preferences.remove"), mode);
        assert.ok(
          !state.calls.includes("Preferences.get") &&
            !state.calls.includes("Preferences.set"),
          mode,
        );
        if (mode === "unavailable" || mode === "locked")
          assert.equal(
            reads.filter((r) => r.path === "/api/auth/me").length,
            0,
            mode,
          );
        else
          assert.equal(
            reads.find((r) => r.path === "/api/auth/me").authorization,
            "Bearer " + session.token,
          );
        if (mode !== "expired")
          assert.ok(
            !state.calls.includes("WarehouseSecureSession.clear"),
            mode,
          );
        const tabs = page.getByRole("tablist", { name: "Способ входа" });
        await tabs.getByRole("tab", { name: "Сотрудник", exact: true }).click();
        assert.equal(await page.locator('input[name="email"]').count(), 1);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
      } finally {
        await context.close();
      }
    }
  },
);

test(
  "Every prepared role reaches its workspace gate; undeclared roles never read workspace data",
  { timeout: 120000 },
  async (t) => {
    const prepared = await servePrepared(),
      browser = await chromium.launch();
    t.after(() => browser.close());
    t.after(() => new Promise((r) => prepared.server.close(r)));
    for (const role of [...prepared.manifest.roles, "unsupported-role"]) {
      const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
        }),
        page = await context.newPage();
      try {
        await nativeFixture(page, fixtureSession());
        const reads = await mockApi(page, { role, mode: "role" });
        await page.goto(prepared.url);
        await page.locator(".auth-shell").waitFor();
        if (role === "unsupported-role")
          await page.waitForFunction(
            () => window.__nativeFixture.session === null,
          );
        else
          await page
            .getByRole("button", { name: "Повторить подключение", exact: true })
            .waitFor();
        const workspaceReads = reads.filter((r) =>
          ["/api/dashboard/overview", "/api/tickets"].includes(r.path),
        );
        assert.equal(
          workspaceReads.length > 0,
          role !== "unsupported-role",
          role,
        );
        assert.equal(
          await page.evaluate(() => !!window.__nativeFixture.session),
          role !== "unsupported-role",
          role,
        );
      } finally {
        await context.close();
      }
    }
  },
);
