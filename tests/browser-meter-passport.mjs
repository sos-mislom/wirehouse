import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { getOperations, saveOperation } from "../apps/api/src/operations.js";

test("Meter passport renders permission-filtered physical history and preserves authorized financial zero", { timeout: 90000 }, async (t) => {
  const base = path.resolve(".local/meter-passport-tests");
  fs.mkdirSync(base, { recursive: true });
  const directory = fs.mkdtempSync(path.join(base, "run-")), dist = path.join(directory, "dist");
  let browser, server;
  const f = fixture();
  t.after(async () => {
    await browser?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    f.cleanup();
  });
  const meter = saveOperation(f.db, f.admin, "meters", null, { propertyId: f.property.id, unitId: f.unit.id,
    name: "Водомер ХВС санузла А-101", resource: "water", scope: "individual", serialNumber: "99138606",
    tariff: 95, initialValue: 70, active: true, coefficient: 1, digits: 5, decimalPlaces: 3 });
  f.db.data.resource_readings.push({ id: "physical-reading", propertyId: f.property.id, meterId: meter.id,
    period: "2026-11", previous: 70, value: 70.812, consumption: .812, amount: 0, tariff: 0, unallocated: 0,
    allocations: [{ tenantId: f.tenant.id, unitId: f.unit.id, amount: 0, share: 1 }] });
  const engineer = { ...f.manager, specialty: "engineer", permissions: ["workspace.read", "readings.review"] };
  const redacted = getOperations(f.db, engineer), authorized = getOperations(f.db, f.admin);
  const redactedReading = redacted.readings.find(r => r.meterId === meter.id);
  for (const field of ["amount", "tariff", "allocations", "unallocated"])
    assert.equal(Object.hasOwn(redactedReading, field), false, `${field} is deliberately omitted by the real API projection`);
  const cases = [{ key: "engineer-redacted", data: redacted, meterId: meter.id, financial: false, user: { id: engineer.id, role: engineer.role, permissions: engineer.permissions } },
    { key: "finance-known-zero", data: authorized, meterId: meter.id, financial: true, user: { id: f.admin.id, role: f.admin.role } }];
  if (process.env.WAREHOUSE_METER_PASSPORT_FIXTURE) {
    // Optional private, already captured API body: no token, login, or deployed request.
    const data = JSON.parse(fs.readFileSync(process.env.WAREHOUSE_METER_PASSPORT_FIXTURE, "utf8"));
    const reading = data.readings.find(r => !Object.hasOwn(r, "allocations") && r.previous === 70 && r.value === 70.812);
    assert.ok(reading, "Captured engineer DTO contains the actual permission-filtered history");
    const identityFile = path.join(path.dirname(process.env.WAREHOUSE_METER_PASSPORT_FIXTURE), "auth-me.private.json");
    const actor = fs.existsSync(identityFile) ? JSON.parse(fs.readFileSync(identityFile, "utf8")).user : engineer;
    // Copy role context only: never browser-publish session IDs or authentication data.
    cases.push({ key: "actual-engineer-dto", data, meterId: reading.meterId, financial: false, user: { id: actor.id, role: actor.role, permissions: actor.permissions } });
  }
  server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    if (pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    if (pathname.startsWith("/fixture/")) {
      const item = cases.find(c => pathname === "/fixture/" + c.key);
      response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(item)); return;
    }
    const file = path.resolve(dist, "." + pathname), selected = file === dist ? path.join(dist, "index.html") : file;
    if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected) || !fs.statSync(selected).isFile()) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", selected.endsWith(".js") ? "text/javascript" : selected.endsWith(".css") ? "text/css" : "text/html"); response.end(fs.readFileSync(selected));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(directory, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
  fs.writeFileSync(path.join(directory, "entry.jsx"), `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{OperationCard}from'../../../apps/web/src/features/operations/OperationCard.tsx';import{PageBoundary}from'../../../apps/web/src/app/PageBoundary.tsx';import'../../../apps/web/src/styles.css';
const item=await(await fetch('/fixture/'+new URLSearchParams(location.search).get('case'))).json(),row=item.data.meters.find(m=>m.id===item.meterId);
function App(){const[open,setOpen]=useState(false);const model={overview:{properties:[],tenants:[]},tab:'meters',data:item.data,tickets:[],user:item.user,unitName:()=> 'А-101',onUnit:()=>{},onTicket:()=>{},setDraft:()=>{},setError:()=>{},setReadingMeter:()=>{},busy:false};return <main><button onClick={()=>setOpen(true)}>Открыть паспорт</button>{open&&<PageBoundary><OperationCard row={row} model={model}/></PageBoundary>}</main>}createRoot(document.getElementById('root')).render(<App/>);`);
  await build({ root: directory, configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" }, build: { outDir: dist } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  for (const width of [390, 1120]) for (const item of cases) {
    await t.test(`${width}px ${item.key}`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, locale: "ru-RU" }), page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = []; page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
      try {
        await page.goto(`${origin}/?case=${item.key}`); await page.getByRole("button", { name: "Открыть паспорт", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.reading-row') || document.querySelector('.loading-shell [role="alert"]'), null, { timeout: 10000 });
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        await page.screenshot({ path: path.join(directory, `${item.key}-${width}.png`), fullPage: true });
        fs.writeFileSync(path.join(directory, `${item.key}-${width}.console.json`), JSON.stringify(errors, null, 2));
        const history = page.getByRole("region", { name: "История показаний", exact: true });
        assert.equal(await history.count(), 1, "Physical history opens instead of the error boundary");
        assert.equal(await page.getByText("Распределение для проверки.", { exact: false }).count(), 0);
        assert.equal(await page.getByText("Не удалось открыть страницу", { exact: true }).count(), 0);
        const row = history.locator('.reading-row'); assert.equal(await row.count(), 1);
        const text = await row.innerText(); assert.match(text, /2026-11: 70 → 70\.812 · расход 0\.812/);
        if (item.financial) {
          assert.match(text, /0,00\s*₽/, "An explicit authorized zero remains visible");
          assert.match(text, /100\.0%/, "Authorized allocations remain visible");
        } else {
          assert.doesNotMatch(text, /₽|Тариф|%/, "Omitted financial fields are not invented as zero or exposed");
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }
});
