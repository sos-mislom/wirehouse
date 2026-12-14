import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Accounting detail renders source status/tax and honest legacy gaps at every supported width",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/statement-detail-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {AccountStatementLines} from '../../../apps/web/src/features/business/AccountStatementLines.tsx';
    import '../../../apps/web/src/styles.css';
    import '../../../apps/web/src/features/billing/workspace.css';
    import './harness.css';
    const lines=[
      {service:'Аренда · прежний формат источника',amount:100},
      {externalId:'native-line-1',service:'Эксплуатация инженерных систем и обслуживание оборудования помещения 101',amount:100,status:'active',vatRate:'20/120',vatAmount:17.13,currency:'RUB'},
      {externalId:'native-line-2',service:'Нулевая ставка из источника',amount:42,status:'posted',vatRate:0,vatAmount:0},
      {externalId:'native-line-3',service:'Услуга по валютному договору',amount:99.99,status:'На сверке в бухгалтерии',vatRate:'Без НДС',currency:'EUR'},
    ];
    createRoot(document.getElementById('root')).render(<main><h2>ЛС ТЕСТ-001</h2><section className="account-statement-detail"><h3>Услуги · ноябрь 2026</h3><AccountStatementLines lines={lines} locale="ru"/></section></main>);
  `,
    );
    fs.writeFileSync(
      path.join(directory, "harness.css"),
      "body{margin:0;background:var(--ui-surface);color:var(--ui-text)}main{box-sizing:border-box;padding:16px;max-width:720px;margin-inline:auto}h2{font-size:22px;margin:0}",
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, "http://localhost");
      const file = path.resolve(
        root,
        "." + (url.pathname === "/" ? "/index.html" : url.pathname),
      );
      if (
        !file.startsWith(root + path.sep) ||
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile()
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.setHeader(
        "Content-Type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "text/html",
      );
      response.end(fs.readFileSync(file));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "ru-RU" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const rows = page.locator(".account-statement-lines > li");
    await rows.nth(3).waitFor();
    assert.equal(await rows.count(), 4);
    assert.equal(
      await rows.nth(0).getByText("Не передан", { exact: true }).count(),
      2,
    );
    assert.equal(
      await rows
        .nth(0)
        .getByText(/Оплачено|Проведено|0 %/)
        .count(),
      0,
    );
    await rows.nth(1).getByText("Активна", { exact: true }).waitFor();
    await rows.nth(1).getByText("20/120", { exact: true }).waitFor();
    assert.match(await rows.nth(1).innerText(), /17,13/);
    assert.doesNotMatch(await rows.nth(1).innerText(), /16,67/);
    await rows.nth(2).getByText("Проведено", { exact: true }).waitFor();
    await rows.nth(2).getByText("0 %", { exact: true }).waitFor();
    assert.match(await rows.nth(2).innerText(), /НДС\s+0\s*₽/);
    await rows
      .nth(3)
      .getByText("На сверке в бухгалтерии", { exact: true })
      .waitFor();
    await rows.nth(3).getByText("Без НДС", { exact: true }).waitFor();
    assert.match(await rows.nth(3).innerText(), /99,99\s*€/);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(() => document.fonts.ready);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        `${width}px document overflows`,
      );
      const clipped = await page
        .locator(
          ".account-statement-line-heading > strong, .account-statement-line-money",
        )
        .evaluateAll((elements) =>
          elements
            .filter((element) => element.scrollWidth > element.clientWidth + 1)
            .map((element) => element.textContent),
        );
      assert.deepEqual(clipped, [], `${width}px money is clipped`);
      await page.screenshot({
        path: path.join(directory, `statement-details-${width}.png`),
        fullPage: true,
      });
    }
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        componentHarness: true,
        productionRequests: 0,
        widths: [320, 390, 1440],
        screenshots: directory,
      }),
    );
  },
);
