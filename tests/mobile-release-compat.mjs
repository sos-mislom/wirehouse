import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";

// Run against the unmodified assets/public directory of a previously shipped APK.
// Only the transport destination changes. Neither fixtures nor test credentials
// can reach the API URL embedded in the binary.
test("published mobile client authenticates and reads its workspace on the candidate API", {timeout: 150000}, async t => {
  assert.ok(process.env.COMPAT_MOBILE_DIST && process.env.TEST_POSTGRES_URL);
  const root = path.resolve(process.env.COMPAT_MOBILE_DIST);
  const clientOrigin = "https://localhost";
  const f = fixture();
  t.after(f.cleanup);
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  f.db.updateUserPassword(tenant.id, "compatibility-login-123");
  const api = await startBusinessHttp(t, f, {env: {AUTH_ALLOWED_ORIGINS: clientOrigin}});
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const role of ["worker", "tenant"]) await t.test(role, async () => {
    const context = await browser.newContext({locale: "ru-RU", viewport: {width: 390, height: 844}, serviceWorkers: "block"});
    context.setDefaultTimeout(15000);
    let closing = false;
    try {
      await context.routeWebSocket("**/*", socket => socket.close());
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
          try {
            const response = await route.fetch({url: api.base + url.pathname + url.search, maxRedirects: 0});
            try { await route.fulfill({response}); } finally { await response.dispose(); }
          } catch {
            if (!closing) throw new Error("Acceptance API transport failed for " + url.pathname);
          }
          return;
        }
        if (url.origin !== clientOrigin) return route.abort();
        const file = path.resolve(root, "." + decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
        if (!file.startsWith(root + path.sep)) return route.abort();
        try { await route.fulfill({path:file}); } catch { await route.abort(); }
      });
      const page = await context.newPage();
      await page.goto(clientOrigin, {waitUntil:"domcontentloaded"});
      assert.equal(await page.locator("html").getAttribute("lang"), "ru");
      if (role === "tenant") {
        await page.getByRole("tab", {name:/По телефону|Арендатор|Клиент/i}).click();
        await page.getByRole("button", {name:"Войти с паролем"}).click();
        await page.locator('input[type="tel"],input[name="phone"]').first().fill(f.tenant.phone);
      } else {
        await page.getByRole("tab", {name:/по паролю|сотрудник/i}).click();
        await page.locator('input[type="email"],input[name="email"]').first().fill(f.worker.email);
      }
      await page.locator('input[type="password"]').fill(role === "tenant" ? "compatibility-login-123" : "test-password-123");
      const login = page.waitForResponse(r => r.request().method() === "POST" && /\/auth\/(?:tenant\/password-login|login|staff\/login)$/.test(new URL(r.url()).pathname));
      const identity = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname.endsWith("/auth/me") && r.status() === 200);
      await page.locator('form button[type="submit"]').first().click();
      const response = await login;
      assert.equal(response.status(), 200, role + " login");
      assert.equal((await (await identity).json()).user.role, role);
      const navigation = page.getByRole("navigation", {name: role === "worker" ? "Разделы сотрудника" : "Быстрые переходы"});
      try {
        await navigation.waitFor();
      } catch (error) {
        throw new Error("Missing role navigation in signed-in page: " + (await page.locator("body").innerText()).slice(0, 900), {cause: error});
      }
      if (process.env.COMPAT_SCREENSHOTS) {
        await fs.mkdir(process.env.COMPAT_SCREENSHOTS,{recursive:true});
        await page.screenshot({path:path.join(process.env.COMPAT_SCREENSHOTS,role+".png")});
      }
    } finally { closing = true; await context.close(); }
  });
});
