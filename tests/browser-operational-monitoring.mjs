import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";
import { createFixtureAccessToken } from "./session-fixtures.mjs";
test(
  "Admin monitoring uses real PostgreSQL/HTTP and browser diagnostics contain coded metadata only",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const { base: api, secret, call, pg } = await startBusinessHttp(t, f);
    const token = createFixtureAccessToken(
      { sub: f.admin.id, role: "admin" },
      secret,
    );
    const releaseVersion = JSON.parse(
      fs.readFileSync("apps/mobile/package.json", "utf8"),
    ).version;
    assert.equal(
      (await call("/api/system/observability", f.manager)).status,
      403,
    );
    assert.equal((await call("/api/system/observability", null)).status, 401);
    const dir = fs.mkdtempSync(
        path.resolve(".local/operational-monitoring-browser-"),
      ),
      dist = path.join(dir, "dist");
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React from'react';import{createRoot}from'react-dom/client';import{OperationalMonitoring}from'../../apps/web/src/features/administration/OperationalMonitoring.tsx';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{adoptAccessToken,clearAuthentication}from'../../apps/web/src/api/session.ts';import{useClientDiagnostics}from'../../apps/web/src/platform/client-diagnostics.ts';import'../../apps/web/src/styles.css';const token=${JSON.stringify(token)};adoptAccessToken(token);window.clearFixtureSession=clearAuthentication;function App(){useClientDiagnostics(token);return<RealtimeProvider><main style={{padding:16}}><article className="mvp-card"><OperationalMonitoring token={token}/></article></main></RealtimeProvider>}createRoot(document.getElementById('root')).render(<App/>);`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(api),
        "import.meta.env.VITE_WAREHOUSE_RELEASE_VERSION":
          JSON.stringify(releaseVersion),
      },
      build: { outDir: dist },
    });
    const server = http
      .createServer((req, res) => {
        const file = path.resolve(
            dist,
            "." + new URL(req.url, "http://localhost").pathname,
          ),
          selected = file === dist ? path.join(dist, "index.html") : file;
        if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          selected.endsWith(".js")
            ? "text/javascript"
            : selected.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(fs.readFileSync(selected));
      })
      .listen(0, "127.0.0.1");
    await once(server, "listening");
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        locale: "ru-RU",
      }),
      reports = [];
    page.on("request", (request) => {
      if (
        request.url().endsWith("/api/diagnostics") &&
        request.method() === "POST"
      )
        reports.push(JSON.parse(request.postData()));
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.getByRole("heading", { name: "Состояние системы" }).waitFor();
    await page.getByText("Из 1С на сайт", { exact: true }).first().waitFor();
    const reported = page.waitForResponse(
      (r) => r.url().endsWith("/api/diagnostics") && r.status() === 204,
    );
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("fixture-sensitive-message ?token=must-not-send");
      }, 0);
    });
    await reported;
    await page.evaluate(() => {
      void Promise.reject({
        token: "fixture-never-send",
        message: "fixture-sensitive-reason",
      });
    });
    assert.deepEqual(reports, [
      { kind: "runtime", platform: "web", releaseVersion },
    ]);
    const rows = await pg.pool.query(
      "SELECT kind,platform,release_version,request_id,trace_id FROM warehouse.client_diagnostics",
    );
    assert.equal(rows.rowCount, 1);
    assert.equal(rows.rows[0].kind, "runtime");
    assert.match(rows.rows[0].trace_id, /^[a-f0-9]{32}$/);
    assert.doesNotMatch(
      JSON.stringify(rows.rows),
      /fixture-sensitive|private-stack|must-not-send|fixture-never/,
    );
    await page
      .getByRole("button", { name: "Обновить состояние системы", exact: true })
      .click();
    await page
      .getByText("Ошибка приложения", { exact: true })
      .first()
      .waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "Поиск: Очереди", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("textbox", {
          name: "Поиск: Приложения за 5 мин",
          exact: true,
        })
        .count(),
      0,
    );
    await page
      .getByRole("button", { name: "Вид таблицы: Очереди", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "Плотность", exact: true })
      .selectOption("comfortable");
    assert.equal(
      await page.evaluate(() =>
        localStorage.getItem("register-density:Очереди"),
      ),
      "comfortable",
    );
    await page
      .getByRole("combobox", { name: "Плотность", exact: true })
      .selectOption("compact");
    await page
      .getByRole("button", { name: "Вид таблицы: Очереди", exact: true })
      .click();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: path.join(dir, "monitoring-" + width + ".png"),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
    }
    const historyResponse = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/background-jobs?name=maintenance") &&
        r.status() === 200,
    );
    await page.getByText("ППР и обслуживание", { exact: true }).first().click();
    const history = await (await historyResponse).json();
    assert.ok(
      history.items.find((row) => row.name === "maintenance")?.lastSuccessAt,
    );
    assert.ok(history.history.some((row) => row.status === "succeeded"));
    const detail = page.getByRole("dialog", {
      name: "ППР и обслуживание",
      exact: true,
    });
    await detail.getByText("Успешное завершение", { exact: true }).waitFor();
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: path.join(dir, `job-history-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
    }
    await page.keyboard.press("Escape");
    await detail.waitFor({ state: "hidden" });
    await page.evaluate(() => window.clearFixtureSession());
    await page.evaluate(() =>
      window.dispatchEvent(
        new ErrorEvent("error", { message: "fixture-after-logout" }),
      ),
    );
    await page.waitForTimeout(150);
    assert.equal(reports.length, 1);
    fs.writeFileSync(
      path.join(dir, "proof.json"),
      JSON.stringify(
        {
          actualSourceMonitoring: true,
          actualPostgresHttp: true,
          administratorOnly: true,
          codedBrowserReport: true,
          rawMessageStackUrlPersisted: false,
          reportCount: 1,
          actualJobHistory: true,
          widths: [320, 390, 1440],
          nativeRuntime: false,
        },
        null,
        2,
      ),
    );
    console.log(
      "Operational monitoring evidence:",
      path.relative(process.cwd(), dir),
    );
  },
);
