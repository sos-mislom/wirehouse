import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";
import { build } from "vite";
import ExcelJS from "exceljs";
import { resolveHttpApiPath } from "../packages/contracts/src/api-version.ts";
import { createAccountingRoutes } from "../apps/api/src/routes/accounting.js";
import { journalFixtureRows } from "./exchange-journal-fixture.mjs";

test(
  "Exchange filters apply to the downloaded workbook across pages; pending age is distinct from processing latency",
  { timeout: 100000 },
  async (t) => {
    const base = path.resolve(".local/exchange-journal-ui");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-")),
      dist = path.join(directory, "dist");
    const fixture = journalFixtureRows(),
      requests = [];
    const matching = (query) =>
      fixture.filter(
        (row) =>
          (!query.direction || query.direction === row.direction) &&
          (!query.status || query.status === row.status) &&
          (!query.sourceId || query.sourceId === row.sourceId) &&
          (!query.q ||
            row.messageId
              .toLocaleLowerCase("ru")
              .includes(query.q.toLocaleLowerCase("ru"))),
      );
    const db = {
      async exchangePage(q) {
        const items = matching(q);
        return {
          total: items.length,
          offset: q.offset,
          limit: q.limit,
          items: items.slice(q.offset, q.offset + q.limit),
        };
      },
      async exchangeExportRows(q) {
        requests.push(q);
        return matching(q);
      },
    };
    const json = (res, status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const route = createAccountingRoutes({
      db,
      json,
      ok: (res, data) => json(res, 200, data),
      requireAuth: (req, res) => {
        const role = req.headers.authorization?.replace("Bearer ", "");
        if (!role) {
          json(res, 401, { error: "Требуется вход" });
          return null;
        }
        return {
          id: "actor-" + role,
          fullName: "Сотрудник",
          role: role === "restricted" ? "admin" : role,
          permissions: role === "restricted" ? ["workspace.read"] : null,
        };
      },
    });
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname.startsWith("/api/")) {
        const version = resolveHttpApiPath(url.pathname);
        if (!version.supported) { json(res, 404, {}); return; }
        url.pathname = version.canonicalPath;
        if (!(await route(req, res, url))) json(res, 404, {});
        return;
      }
      const target = path.resolve(
        dist,
        url.pathname === "/" ? "index.html" : "." + url.pathname,
      );
      if (!target.startsWith(dist + path.sep) || !fs.existsSync(target)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        target.endsWith(".js")
          ? "text/javascript"
          : target.endsWith(".css")
            ? "text/css"
            : "text/html",
      );
      fs.createReadStream(target).pipe(res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const get = (role, suffix) =>
      fetch(
        origin + "/api/accounting/exchange" + suffix,
        role ? { headers: { authorization: "Bearer " + role } } : {},
      );
    for (const suffix of ["", ".xlsx"]) {
      for (const [role, status] of [
        [null, 401],
        ["manager", 403],
        ["restricted", 403],
        ["worker", 403],
      ])
        assert.equal((await get(role, suffix)).status, status);
    }
    assert.equal((await get("admin", ".xlsx?offset=25")).status, 400);
    assert.equal((await get("admin", ".xlsx?direction=in")).status, 400);
    assert.equal(requests.length, 0);
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `import React from "react";import{createRoot}from"react-dom/client";import{RealtimeProvider}from"../../../apps/web/src/realtime/RealtimeContext";import{ExchangeJournal}from"../../../apps/web/src/features/business/ExchangeJournal";import "../../../apps/web/src/styles.css";createRoot(document.getElementById("root")).render(<RealtimeProvider><main style={{padding:24}}><ExchangeJournal token="admin" sources={[{id:"source-a",name:"Аренда"},{id:"source-b",name:"Аренда"}]}/></main></RealtimeProvider>);`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin),
      },
      build: { outDir: dist },
    });
    const browser = await chromium.launch(
      process.env.PLAYWRIGHT_CHANNEL
        ? { channel: process.env.PLAYWRIGHT_CHANNEL }
        : {},
    );
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1366, height: 850 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    await page
      .getByRole("heading", { name: /Сообщения/ })
      .waitFor({ timeout: 30000 })
      .catch(async (e) => {
        throw new Error(
          JSON.stringify({
            errors,
            body: (await page.locator("body").innerText()).slice(0, 320),
            cause: e.message,
          }),
        );
      });
    const source = page.getByRole("combobox", { name: /^Источник/ });
    await source.selectOption("source-a");
    await page
      .getByRole("combobox", { name: /^Направление/ })
      .selectOption("outbox");
    const status = page.getByRole("combobox", { name: /^Результат/ });
    await status.selectOption("pending");
    await page.getByText("Ожидает подтверждения", { exact: true }).waitFor();
    assert.match(await page.getByRole("row").last().innerText(), /1 ч 2 мин/);
    await page.screenshot({ path: path.join(directory, "pending.png") });
    await status.selectOption("failed");
    await page.getByRole("searchbox").fill("Осмотр-");
    await page.getByText("Осмотр-0", { exact: true }).waitFor();
    assert.match(await page.getByRole("row").nth(1).innerText(), /1 мин/);
    assert.equal(await page.getByText("Осмотр-30", { exact: true }).count(), 0);
    await page.screenshot({ path: path.join(directory, "messages.png") });
    const saving = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Скачать журнал обмена в Excel" })
      .click();
    const download = await saving,
      file = path.join(directory, download.suggestedFilename());
    await download.saveAs(file);
    assert.deepEqual(requests, [
      {
        direction: "outbox",
        sourceId: "source-a",
        status: "failed",
        q: "Осмотр-",
      },
    ]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(file);
    const sheet = book.worksheets[0];
    assert.equal(sheet.rowCount, 32);
    assert.equal(sheet.getCell("A32").value, "Осмотр-30");
    assert.equal(sheet.getCell("J2").value, 77);
    assert.equal(
      sheet.getCell("F2").value,
      "Показание за период уже зарегистрировано",
    );
    assert.ok(sheet.getCell("H2").value instanceof Date);
    t.diagnostic("Exchange evidence: " + directory);
  },
);
