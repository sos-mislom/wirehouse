import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test("Building cards load authenticated lightweight previews, open full plans on demand and discard revoked/context data", { timeout: 90000 }, async t => {
  const root = path.resolve(".local/floorplan-preview-ui-tests"); fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, "run-")), dist = path.join(directory, "dist");
  let browser, server, denied = false; const requests = [];
  t.after(async () => { await browser?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
  const metadata = { id: "site", propertyId: "property", name: "Складской комплекс Северный", kind: "site", buildingId: null, floorId: null, isDefault: false, version: 3, updatedAt: "2026-12-03T10:00:00Z", hasImage: false, thumbnailAvailable: true, truncated: false, geometryCounts: { shapes: 1, points: 4 } };
  const floor = { ...metadata, id: "floor", kind: "floor", floorId: "floor-1", name: "Первый этаж" };
  const full = value => ({ ...value, image: "", layers: ["ROOMS"], markers: [], sourceName: "warehouse.dxf", geometry: [{ id: "room", layer: "ROOMS", type: "polygon", unitId: "unit", label: "Помещение 101", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }] });
  const send = (response, status, value) => { response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "private, no-store" }); response.end(JSON.stringify(value)); };
  server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1"), pathname = url.pathname.replace(/^\/api\/v1\//, "/api/");
    if (pathname.startsWith("/api/")) {
      requests.push({ path: pathname + url.search, method: request.method, authorization: request.headers.authorization });
      if (request.headers.authorization !== "Bearer isolated-plan-session") { send(response, 401, { error: "Требуется вход", code: "AUTH_REQUIRED" }); return; }
      if (denied && pathname.startsWith("/api/floorplans")) { send(response, 403, { error: "Нет доступа к плану", code: "FLOORPLAN_FORBIDDEN" }); return; }
      if (pathname === "/api/accounting") { send(response, 200, { sources: [], accounts: [], statements: [], links: [] }); return; }
      if (pathname === "/api/floorplans") { send(response, 200, { items: url.searchParams.get("propertyId") === "property" ? url.searchParams.get("unitId") ? [floor, metadata] : [metadata, floor] : [] }); return; }
      if (pathname === "/api/structure") { send(response, 200, { buildings: [], entrances: [], floors: [{ id: "floor-1", propertyId: "property", entranceId: "entrance", number: 1, name: "Этаж 1" }] }); return; }
      if (/^\/api\/floorplans\/(site|floor)\/full$/.test(pathname)) { send(response, 200, { item: full(pathname.includes("/floor/") ? floor : metadata) }); return; }
      if (/^\/api\/floorplans\/(site|floor)\/thumbnail\.svg$/.test(pathname)) { response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" }); response.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect x="20" y="20" width="280" height="200" fill="#eef5f2" stroke="#00856b"/></svg>'); return; }
      send(response, 404, { error: "Unexpected API path" }); return;
    }
    if (pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    const file = path.resolve(dist, "." + pathname), selected = file === dist ? path.join(dist, "index.html") : file;
    if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected) || !fs.statSync(selected).isFile()) { response.writeHead(404).end(); return; }
    response.setHeader("Content-Type", selected.endsWith(".js") ? "text/javascript" : selected.endsWith(".css") ? "text/css" : "text/html"); response.end(fs.readFileSync(selected));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(directory, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
  const workspace = path.join(directory, "workspace.jsx").replaceAll("\\", "/");
  fs.writeFileSync(workspace, `import{copy}from'../../../apps/web/src/projectData';const noop=()=>{};const unit={id:'unit',propertyId:'property',propertyName:'Склад Северный',number:'101',type:'office',area:100,floor:1,floorId:'floor-1',status:'occupied',tenantName:'Северная логистика'};export function useWorkspace(){return{session:{token:'isolated-plan-session',user:{id:'manager',role:'manager'}},overview:{properties:[{id:'property',name:unit.propertyName,address:'Складская улица, 1'}],units:[unit],leases:[]},selectedUnit:unit,selectedUnitLeases:[],selectedUnitTickets:[],setManagerScreen:noop,downloadUnitExport:noop,openManagerUnitEdit:noop,handleDelete:noop,openTicketDetail:noop,locale:'ru',t:copy.ru,managerUi:{back:'Назад',titles:{unitDetail:'Помещение'},leaseHistory:'Договоры',linkedTickets:'Заявки'},unitExportLabel:'Скачать паспорт',adminEditLabel:'Изменить',canDeletePortfolioItems:false,canManagePortfolio:false}}`);
  fs.writeFileSync(path.join(directory, "entry.jsx"), `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{BuildingPlanCard}from'../../../apps/web/src/features/platform/plans/viewer/BuildingPlanCard.tsx';import{ManagerUnitDetail}from'../../../apps/web/src/features/portfolio/ManagerUnitDetail.tsx';import{RealtimeProvider,useQueryClient}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';
function Demo(){const[property,setProperty]=useState('property'),client=useQueryClient();return <main className="mvp-page"><button onClick={()=>setProperty(value=>value==='property'?'other':'property')}>Сменить объект</button><button onClick={()=>client.invalidate('isolated-plan-session')}>Обновить</button><BuildingPlanCard token="isolated-plan-session" propertyId={property} units={[{id:'unit',propertyId:'property',number:'101',area:100,floor:1,floorId:'floor-1',status:'occupied',tenantName:'Северная логистика'}]} tickets={[]}/></main>};
createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}>{location.search.includes('unit-card')?<ManagerUnitDetail/>:<Demo/>}</SidePanelPlacementProvider></RealtimeProvider>);`);
  await build({ root: directory, configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" }, plugins: [{ name: "own-floorplan-preview-context", enforce: "pre", resolveId(source) { if (/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source)) return workspace; } }], define: { "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin) }, build: { outDir: dist } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const settlePanel = page => page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  for (const width of [390, 1280]) await t.test(`${width}px preview, full plan, selection, context and revoke`, async () => {
    denied = false; requests.length = 0;
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "ru-RU" }), page = await context.newPage();
    const errors = []; page.setDefaultTimeout(10000); page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(origin);
      const card = page.getByRole("region", { name: "План здания" });
      await card.locator("img").waitFor(); await page.waitForFunction(() => document.querySelector('.building-plan-preview img')?.naturalWidth > 0);
      assert.equal(requests.some(row => row.path === "/api/operations" || row.path.includes("/full") || row.path === "/api/structure"), false, JSON.stringify(requests));
      assert.ok(requests.filter(row => row.path.includes("thumbnail.svg")).every(row => row.authorization === "Bearer isolated-plan-session"));
      await page.screenshot({ path: path.join(directory, `preview-${width}.png`), fullPage: true });
      await card.getByRole("button", { name: "Открыть план здания: Складской комплекс Северный" }).click();
      const panel = page.getByRole("dialog", { name: "Генплан", exact: true }); await panel.waitFor();
      await panel.getByRole("button", { name: "Помещение 101", exact: true }).click();
      await panel.getByText("Северная логистика", { exact: true }).waitFor();
      await panel.getByLabel("План", { exact: true }).selectOption("floor");
      const floorPanel = page.getByRole("dialog", { name: "План этажа", exact: true }); await floorPanel.waitFor();
      assert.ok(requests.some(row => row.path === "/api/floorplans/floor/full"));
      await settlePanel(page);
      await page.screenshot({ path: path.join(directory, `full-${width}.png`), fullPage: true });
      await floorPanel.getByRole("button", { name: "Закрыть панель", exact: true }).click(); await floorPanel.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Сменить объект" }).click();
      await page.getByText("План не добавлен", { exact: true }).waitFor(); assert.equal(await card.locator("img").count(), 0);
      await page.getByRole("button", { name: "Сменить объект" }).click(); await card.locator("img").waitFor();
      denied = true; await page.getByRole("button", { name: "Обновить", exact: true }).click();
      await card.getByRole("alert").waitFor(); assert.equal(await card.locator("img").count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  await t.test("Actual unit card chooses its floor preview and opens with the room already selected", async () => {
    denied = false; requests.length = 0;
    const context = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "ru-RU" }), page = await context.newPage();
    const errors = []; page.setDefaultTimeout(10000); page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(origin + "/?unit-card");
      const card = page.getByRole("region", { name: "План помещения" });
      await card.locator("img").waitFor();
      assert.ok(requests.some(row => row.path === "/api/floorplans?propertyId=property&unitId=unit"));
      assert.ok(requests.some(row => row.path === "/api/floorplans/floor/thumbnail.svg"));
      assert.equal(requests.some(row => row.path.includes("/full") || row.path === "/api/operations"), false);
      await page.screenshot({ path: path.join(directory, "unit-card-390.png"), fullPage: true });
      await card.getByRole("button", { name: "Открыть план помещения: Первый этаж" }).click();
      const panel = page.getByRole("dialog", { name: "План этажа", exact: true });
      await panel.getByText("Северная логистика", { exact: true }).waitFor();
      assert.ok(requests.some(row => row.path === "/api/floorplans/floor/full"));
      assert.equal(await panel.locator('polygon[fill="#e4f1fb"]').count(), 1);
      await settlePanel(page);
      await page.screenshot({ path: path.join(directory, "unit-card-open-390.png"), fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
});
