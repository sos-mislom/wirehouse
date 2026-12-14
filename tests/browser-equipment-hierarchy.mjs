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
  "Actual hierarchy UI creates zone/system/equipment and follows the reciprocal equipment card at phone/desktop widths",
  { timeout: 210000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const { base: api, call, pg, secret } = await startBusinessHttp(t, f);
    const token = createFixtureAccessToken(
        { sub: f.manager.id, role: f.manager.role },
        secret,
      ),
      dir = fs.mkdtempSync(path.resolve(".local/equipment-hierarchy-browser-"));
    fs.mkdirSync(path.join(dir, "screens"));
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{useOperationsModel}from'../../apps/web/src/features/operations/useOperationsModel.tsx';import{EquipmentHierarchy}from'../../apps/web/src/features/operations/EquipmentHierarchy.tsx';import{OperationEditor}from'../../apps/web/src/features/operations/OperationEditor.tsx';import{OperationCard}from'../../apps/web/src/features/operations/OperationCard.tsx';import{SidePanel,SidePanelPlacementProvider}from'../../apps/web/src/ui/SidePanel.tsx';import{Button}from'../../apps/web/src/ui/index.tsx';import'../../apps/web/src/styles.css';function View(){const[compact,setCompact]=useState(innerWidth<=1080),[selected,setSelected]=useState('');useEffect(()=>{const q=matchMedia('(max-width:1080px)'),change=()=>setCompact(q.matches);q.addEventListener('change',change);return()=>q.removeEventListener('change',change)},[]);const model=useOperationsModel({token:${JSON.stringify(token)},user:${JSON.stringify({ id: f.manager.id, role: "manager" })},overview:${JSON.stringify({ properties: [{ id: f.property.id, name: "Склад Север" }], units: [{ id: f.unit.id, propertyId: f.property.id, number: "101", floor: 1, area: 100, status: "active" }] })},tickets:[],onRefresh:async()=>{},onUnit:()=>{},onTicket:()=>{},initialTab:'equipment'});const equipment=model.data.equipment.find(e=>e.id===selected);return<SidePanelPlacementProvider value={compact?'bottom':'side'}><main style={{padding:16,maxWidth:1100,margin:'auto'}}><Button onClick={model.create}>Новое оборудование</Button>{model.notice&&<p role='status'>{model.notice}</p>}{model.error&&<p role='alert'>{model.error}</p>}<EquipmentHierarchy token=${JSON.stringify(token)} properties={model.overview.properties} units={model.overview.units} equipment={model.data.equipment} propertyId={model.property} onPropertyChange={model.setProperty} canWrite onSaved={model.load} onEquipment={setSelected}/>{equipment&&!model.draft&&<SidePanel title={equipment.name} onClose={()=>setSelected('')}><OperationCard row={equipment} model={model}/></SidePanel>}{model.draft&&<OperationEditor model={model}/>}</main></SidePanelPlacementProvider>}createRoot(document.getElementById('root')).render(<RealtimeProvider><View/></RealtimeProvider>);`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(api),
      },
      build: { outDir: path.join(dir, "dist") },
    });
    const root = path.join(dir, "dist"),
      server = http.createServer((req, res) => {
        const relative =
            new URL(req.url, "http://fixture").pathname.slice(1) ||
            "index.html",
          file = path.resolve(root, relative);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          file.endsWith(".js")
            ? "application/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(fs.readFileSync(file));
      });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((r) => server.close(r)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
        viewport: { width: 390, height: 960 },
        locale: "ru-RU",
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
  const settle=()=>page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page
      .getByRole("button", { name: "Зоны объекта", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Добавить зону", exact: true })
      .click();
    let dialog = page.getByRole("dialog").last();
    await dialog
      .getByLabel("Название", { exact: true })
      .fill("Технический двор");
    await dialog
      .getByLabel("Строение", { exact: true })
      .selectOption({ label: "А" });
    await dialog
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll('[role="dialog"]').length === 1,
    );
    await page.getByRole("row", { name: /Технический двор/ }).waitFor();
    await page
      .getByRole("button", { name: "Закрыть панель", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Добавить систему", exact: true })
      .click();
    dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("Название", { exact: true })
      .fill("Наружное освещение");
    await dialog
      .getByLabel("Место установки", { exact: true })
      .selectOption({ label: "Технический двор" });
    await dialog
      .getByLabel("Описание", { exact: true })
      .fill("Освещение двора и подъездных путей.");
    await dialog
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    await dialog.waitFor({ state: "detached" });
    await page
      .getByRole("button", { name: "Новое оборудование", exact: true })
      .click();
    dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^Название/).fill("Шкаф освещения");
    await dialog
      .getByLabel("Место установки", { exact: true })
      .selectOption({ label: "Технический двор" });
    await dialog
      .getByLabel("Инженерная система", { exact: true })
      .selectOption({ label: "Наружное освещение" });
    await dialog.getByLabel(/^Тип оборудования/).fill("Щит управления");
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
    await settle();
      await page.screenshot({
        path: path.join(dir, "screens", `equipment-location-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    await dialog
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    await dialog.waitFor({ state: "detached" });
    await page
      .getByRole("status")
      .filter({ hasText: "Изменения сохранены" })
      .waitFor();
  assert.equal(await page.getByRole('status').filter({hasText:/Сохранено|Изменения сохранены/}).count(),1,'Save feedback appears once');
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page
        .getByRole("row", { name: /Наружное освещение.*Технический двор.*1/ })
        .waitFor();
    await settle();
    const propertyBox=await page.getByRole('combobox',{name:'Объект систем'}).boundingBox(),addBox=await page.getByRole('button',{name:'Добавить систему',exact:true}).boundingBox();assert.ok(propertyBox&&addBox&&Math.abs(propertyBox.y-addBox.y)<1,'Hierarchy controls stay on one row');
      await page.screenshot({
        path: path.join(dir, "screens", `systems-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    await page
      .getByRole("row", { name: /Наружное освещение.*Технический двор.*1/ })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Шкаф освещения", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .locator(".equipment-facts > div", { hasText: "Система" })
      .getByText("Наружное освещение", { exact: true })
      .waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
    await settle();
      await page.screenshot({
        path: path.join(dir, "screens", `equipment-card-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    const state = await pg.readState(),
      equipment = state.equipment.find((e) => e.name === "Шкаф освещения"),
      system = state.engineering_systems.find(
        (s) => s.name === "Наружное освещение",
      );
    assert.equal(equipment.systemId, system.id);
    assert.equal(equipment.unitId, null);
    assert.equal(equipment.zoneId, system.zoneId);
    assert.equal((await call("/api/operations", f.manager)).status, 200);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "result.private.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Actual source hierarchy/editor/card and isolated PostgreSQL HTTP; no complete-shell/native acceptance claim",
          screens: fs.readdirSync(path.join(dir, "screens")),
          systemId: system.id,
          equipmentId: equipment.id,
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
    console.log("Evidence directory: " + dir);
  },
);
