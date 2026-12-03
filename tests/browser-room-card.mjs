import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";
import { roomFixture } from "./room-context-fixture.mjs";

test("Room cards show real scoped fields, exact linked records and accessible mobile navigation", { timeout: 90000 }, async t => {
  const f = roomFixture();
  const base = path.resolve(".local/room-card-tests"); fs.mkdirSync(base, { recursive: true });
  const directory = fs.mkdtempSync(path.join(base, "run-")), dist = path.join(directory, "dist");
  let browser, server;
  t.after(async () => { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } f.cleanup(); });
  const cases = {};
  for (const role of ["tenant", "owner", "manager", "restricted", "mixed-identities"]) {
    f.assign(role === "owner" ? "owner" : "tenant");
    const actor = role === "manager" ? f.manager : role === "restricted" ? { ...f.manager, permissions: ["workspace.read"] } : f.user;
    const data = await f.payload(actor);
    data.session.token = "room-component-" + role;
    if (role === "mixed-identities") {
      const foreign = await f.payload(f.admin);
      data.overview.leases = foreign.overview.leases;
      data.accounting.accounts = foreign.accounting.accounts;
    }
    cases[role] = data;
  }
  const accountReads = [];
  server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method !== "GET") { response.writeHead(405).end(); return; }
    if (url.pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    if (url.pathname === "/fixture") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(cases[url.searchParams.get("case")])); return; }
    if (url.pathname === "/api/floorplans") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ items: [] })); return; }
    if (url.pathname === "/api/accounting") {
      const role = String(request.headers.authorization).replace("Bearer room-component-", "");
      accountReads.push(role); response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(cases[role].accounting)); return;
    }
    const file = path.resolve(dist, "." + url.pathname), selected = file === dist ? path.join(dist, "index.html") : file;
    if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected) || !fs.statSync(selected).isFile()) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", selected.endsWith(".js") ? "text/javascript" : selected.endsWith(".css") ? "text/css" : "text/html"); response.end(fs.readFileSync(selected));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(directory, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
  const workspace = path.join(directory, "workspace.jsx").replaceAll("\\", "/");
  fs.writeFileSync(workspace, `import{copy}from'../../../apps/web/src/projectData.ts';import{managerCopy}from'../../../apps/web/src/shared/copy.ts';const value=await(await fetch('/fixture?case='+new URLSearchParams(location.search).get('case'))).json();export function useWorkspace(){const unit=value.overview.units[0];return {...value,t:copy.ru,managerUi:managerCopy.ru,selectedUnit:unit,selectedUnitLeases:value.overview.leases.filter(l=>l.unitId===unit.id),selectedUnitTickets:[],canManagePortfolio:false,canDeletePortfolioItems:false,unitExportLabel:'Выгрузка',adminEditLabel:'Изменить',unitSplitForm:{number:'',area:''},setManagerScreen:()=>{},downloadUnitExport:()=>{},openManagerUnitEdit:()=>{},setUnitSplitForm:()=>{},handleFieldChange:()=>()=>{},handleUnitSplitSubmit:()=>{},handleDelete:()=>{},openTicketDetail:()=>{}}}`);
  fs.writeFileSync(path.join(directory, "entry.jsx"), `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{RoomCards}from'../../../apps/web/src/features/portfolio/RoomCards.tsx';import{ManagerUnitDetail}from'../../../apps/web/src/features/portfolio/ManagerUnitDetail.tsx';import{WorkspaceTabs}from'../../../apps/web/src/ui/WorkspaceTabs.tsx';import{useWorkspace}from'./workspace.jsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import'../../../apps/web/src/styles.css';function App(){const[value,setValue]=useState('accounts'),{session}=useWorkspace();if(session.user.role==='manager')return <main style={{maxWidth:1120,margin:'0 auto',padding:16,paddingTop:matchMedia('(max-width:1080px)').matches?76:16}}><ManagerUnitDetail/></main>;return <main style={{maxWidth:760,margin:'0 auto',padding:16}}><h1>Моя аренда</h1><WorkspaceTabs label="Моя аренда" idPrefix="rooms-test" mobilePrimary={['accounts','readings']} items={[{id:'accounts',label:'Оплаты'},{id:'leases',label:'Договоры'},{id:'rooms',label:'Помещения'},{id:'readings',label:'Показания'},{id:'documents',label:'Документы'},{id:'services',label:'Услуги'},{id:'connection',label:'Связь'}]} value={value} onChange={setValue}/>{value==='rooms'&&<section role="tabpanel" id="rooms-test-panel-rooms" aria-labelledby="rooms-test-tab-rooms"><RoomCards/></section>}</main>}createRoot(document.getElementById('root')).render(<RealtimeProvider><App/></RealtimeProvider>);`);
  await build({ root: directory, configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" }, plugins: [{ name: "room-component-context", enforce: "pre", resolveId(source) { if (/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source)) return workspace; } }], define: { "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin) }, build: { outDir: dist } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  for (const width of [390, 1120]) for (const role of Object.keys(cases)) await t.test(`${width}px ${role}`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, locale: "ru-RU" }), page = await context.newPage();
    page.setDefaultTimeout(10000); const errors = []; page.on("pageerror", error => errors.push(error.message));
    await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
    try {
      await page.goto(`${origin}/?case=${role}`);
      if (cases[role].session.user.role === "manager") {
        const tab = page.getByRole("tab", { name: "Помещение", exact: true }); await tab.waitFor();
        assert.equal(await tab.evaluate(element => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true);
      }
      else if (width === 390) { await page.getByRole("button", { name: "Ещё", exact: true }).click(); await page.getByRole("button", { name: "Помещения", exact: true }).click(); }
      else await page.getByRole("tab", { name: "Помещения", exact: true }).click();
      const card = page.getByRole("article", { name: "Помещение 101", exact: true }); await card.waitFor();
      const accounts = card.getByRole("region", { name: "Лицевые счета помещения", exact: true });
      if (role === "restricted") await accounts.getByText("Нет доступа к лицевым счетам", { exact: true }).waitFor();
      else await accounts.getByText("ЛС-000101", { exact: true }).waitFor();
      assert.equal(await card.getByText("Москва, Складская улица, 12", { exact: true }).count(), 1);
      assert.equal(await card.locator("dd").filter({ hasText: /^А$/ }).count(), 1);
      assert.equal(await card.getByText("Офис", { exact: true }).count(), 1);
      assert.equal(await card.getByRole("region", { name: "Договоры помещения", exact: true }).locator("li").count(), role === "restricted" ? 0 : 1);
      if (role !== "restricted") await accounts.getByText("ЛС-000102", { exact: true }).waitFor();
      assert.equal(await accounts.locator("li").count(), role === "restricted" ? 0 : 2, "Equal-number foreign-source accounts never attach to this room");
      const text = await page.locator("body").innerText(); assert.doesNotMatch(text, /Чужой логопарк|Закрытый адрес/);
      await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      fs.writeFileSync(path.join(directory, `${role}-${width}.dom.txt`), await page.locator("body").innerText());
      await page.screenshot({ path: path.join(directory, `${role}-${width}.png`), fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  assert.equal(accountReads.includes("restricted"), false, "No financial request is made without the existing permission");
});
