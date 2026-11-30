import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";
import { readingFixture } from "./reading-photo-fixture.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";
import { createFixtureAccessToken } from "./session-fixtures.mjs";
test(
  "Actual tenant reading form queues its photo atomically offline and displays the one submitted record after reload",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    let browser, server;
    // Stop polling clients before the API fixture's graceful shutdown hook.
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        if (server) {
          server.closeAllConnections();
          await new Promise((resolve, reject) => server.close(error => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
        }
      }
    });
    const f = readingFixture();
    t.after(f.cleanup);
    const { base: api, secret, call, pg } = await startBusinessHttp(t, f);
    const token = createFixtureAccessToken(
      { sub: f.actor.id, role: "tenant" },
      secret,
    );
    const dir = fs.mkdtempSync(path.resolve(".local/reading-offline-browser-")),
      dist = path.join(dir, "dist");
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.jsx"></script></html>',
    );
    const workspace = path.join(dir, "workspace.jsx");
    fs.writeFileSync(
      workspace,
      `const state=${JSON.stringify({ session: { token, user: { id: f.actor.id, role: "tenant", tenantId: f.tenant.id } }, overview: { properties: [{ id: f.property.id, name: "Склад Север" }], units: [{ id: f.unit.id, number: "101" }], leases: [] }, readingNotification: null })};export const useWorkspace=()=>({...state,refreshWorkspace:async()=>{},setReadingNotification:()=>{}});`,
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React from'react';import{createRoot}from'react-dom/client';import{ReadingsWorkspace}from'../../apps/web/src/features/business/ReadingsWorkspace.tsx';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import*as queue from'../../apps/web/src/platform/outbox.ts';import{sendQueuedCommands}from'../../apps/web/src/api/client.ts';import'../../apps/web/src/styles.css';window.queue=queue;window.flush=sendQueuedCommands;createRoot(document.getElementById('root')).render(<RealtimeProvider><main style={{padding:16}}><ReadingsWorkspace initialMeterId=${JSON.stringify(f.meter.id)}/></main></RealtimeProvider>);`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(api),
        "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES":
          JSON.stringify("tenant,worker"),
      },
      plugins: [
        {
          name: "owned-source-workspace-fixture",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext")) return workspace;
          },
        },
      ],
      build: { outDir: dist },
    });
    server = http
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
    browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" ? "msedge" : undefined)});
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      locale: "ru-RU",
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const origin = "http://127.0.0.1:" + server.address().port;
    await page.goto(origin);
    await page.getByLabel("Новое показание", { exact: true }).waitFor();
    await page.getByLabel("Новое показание", { exact: true }).fill("120");
    await page.locator('select[name="accountId"]').selectOption(f.account.id);
    await page
      .locator('input[name="photo"]')
      .setInputFiles({
        name: "meter.jpg",
        mimeType: "image/jpeg",
        buffer: f.content,
      });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: path.join(dir, "reading-form-" + width + ".png"),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.context().setOffline(true);
    await page
      .getByRole("button", { name: "Отправить на проверку", exact: true })
      .click();
    await page.waitForFunction(
      () => window.queue.outboxStatus.get().length === 1,
    );
    const queued = await page.evaluate(
      () => window.queue.outboxStatus.get()[0],
    );
    assert.equal(queued.path, "/api/readings/submissions/with-photo");
    assert.equal(queued.body.photo.contentBase64, f.body.photo.contentBase64);
    assert.equal(Object.hasOwn(queued.body, "photoDocumentId"), false);
    await page
      .getByRole("dialog", { name: "Передать показание" })
      .waitFor({ state: "hidden" });
    await page.context().setOffline(false);
    await page.reload();
    await page.waitForFunction(() => window.queue);
    await page.evaluate((token) => window.flush(token), token);
    assert.equal(
      await page.evaluate(() => window.queue.outboxStatus.get().length),
      0,
    );
    const result = await call("/api/readings", f.actor);
    assert.equal(result.status, 200);
    assert.equal(result.body.submissions.length, 1);
    assert.equal(result.body.submissions[0].value, 120);
    assert.equal(result.body.submissions[0].status, "pending");
    const counts = await pg.pool.query(
      "SELECT (SELECT count(*) FROM warehouse.entity_documents)::int documents,(SELECT count(*) FROM warehouse.reading_submissions)::int readings",
    );
    assert.deepEqual(counts.rows[0], { documents: 1, readings: 1 });
    await page.reload();
    await page
      .getByText("Показание уже на проверке", { exact: true })
      .waitFor();
    await page.screenshot({
      path: path.join(dir, "submitted-once-390.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "proof.json"),
      JSON.stringify(
        {
          actualSourceForm: true,
          actualPgHttp: true,
          offlinePhotoQueued: true,
          reloadPreserved: true,
          exactlyOneReadingAndDocument: true,
          status: "pending",
          browserWidths: [320, 390, 1440],
          physicalNative: false,
        },
        null,
        2,
      ),
    );
    console.log(
      "Source reading form evidence:",
      path.relative(process.cwd(), dir),
    );
  },
);
