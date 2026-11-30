import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test("Contract views show the source enum and missing legacy fact without guessing a rental type", { timeout: 60000 }, async t => {
  const root = path.resolve(".local/native-contract-type-tests"); fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, "run-")), dist = path.join(directory, "dist");
  let browser, server;
  t.after(async () => {
    await browser?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
  fs.writeFileSync(path.join(directory, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
  fs.writeFileSync(path.join(directory, "entry.jsx"), `import React from'react';import{createRoot}from'react-dom/client';import{LeaseLines}from'../../../apps/web/src/features/leases/LeaseLines.tsx';import{NativeContractType}from'../../../apps/web/src/features/leases/NativeContractType.tsx';import{ResponsiveTable}from'../../../apps/web/src/ResponsiveTable.tsx';import'../../../apps/web/src/styles.css';
const source={code:'СПокупателем',name:'С покупателем',refType:'EnumRef.ВидыДоговоровКонтрагентов'},long={...source,code:'СКомитентом',name:'С комитентом (принципалом) на продажу'};
const leases=[{id:'source',contractNumber:'Договор аренды № 101',contractType:source},{id:'legacy',contractNumber:'Аренда № 102'},{id:'long',contractNumber:'Договор № 103',contractType:long}].map(x=>({...x,stage:'active',startDate:'2026-01-01',endDate:'2027-12-31',indexationPct:0,tenantName:'Арендатор',unitNumber:'А-101',propertyName:'Склад'}));
createRoot(document.getElementById('root')).render(<main className="mvp-page"><article className="mvp-card lease-lines-card"><LeaseLines leases={leases} stageLabels={{active:'Действует'}} actions={()=>null}/></article><article className="mvp-card"><div className="mvp-table-wrap"><ResponsiveTable className="mvp-table"><thead><tr><th>Договор</th></tr></thead><tbody>{leases.map(x=><tr key={x.id}><td>{x.contractNumber}<NativeContractType value={x.contractType}/></td></tr>)}</tbody></ResponsiveTable></div></article></main>);`);
  await build({ root: directory, configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" }, build: { outDir: dist } });
  server = http.createServer((request, response) => {
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    const file = path.resolve(dist, "." + url.pathname), selected = file === dist ? path.join(dist, "index.html") : file;
    if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected) || !fs.statSync(selected).isFile()) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", selected.endsWith(".js") ? "text/javascript" : selected.endsWith(".css") ? "text/css" : "text/html");
    response.end(fs.readFileSync(selected));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  for (const width of [390, 1120]) await t.test(`${width}px source, legacy and long enum`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 960 }, locale: "ru-RU" }), page = await context.newPage();
    const errors = []; page.setDefaultTimeout(10000);
    page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
    try {
      await page.goto(origin); await page.locator(".lease-native-type").first().waitFor({ state: "visible" });
      for (const name of ["С покупателем", "Не передан", "С комитентом (принципалом) на продажу"])
        assert.equal(await page.getByText("Вид договора (1С): " + name, { exact: true }).count(), 2);
      assert.equal(await page.getByText("Вид договора (1С): Аренда", { exact: true }).count(), 0);
      const boxes = await page.locator(".lease-native-type").evaluateAll(rows => rows.map(row => { const b = row.getBoundingClientRect(); return { x: b.x, right: b.right, height: b.height, visible: getComputedStyle(row).display !== "none" }; }));
      await page.screenshot({ path: path.join(directory, `contract-types-${width}.png`), fullPage: true });
      assert.equal(boxes.length, 6); assert.ok(boxes.every(b => b.visible && b.height > 0 && b.x >= 0 && b.right <= width + 1), JSON.stringify(boxes));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
});
