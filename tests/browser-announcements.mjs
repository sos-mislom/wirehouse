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
  "Actual segmented announcement editor previews recipients, sends once and opens the tenant target at mobile/desktop widths",
  { timeout: 210000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    f.db.getById("users", tenant.id).full_name = "Ирина Савельева";
    const { base: api, call, pg, secret } = await startBusinessHttp(t, f);
    const token = (actor) =>
      createFixtureAccessToken({ sub: actor.id, role: actor.role }, secret);
    const dir = fs.mkdtempSync(path.resolve(".local/announcement-browser-"));
    fs.mkdirSync(path.join(dir, "screens"));
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{useOperationsModel}from'../../apps/web/src/features/operations/useOperationsModel.tsx';import{OperationEditor}from'../../apps/web/src/features/operations/OperationEditor.tsx';import{AnnouncementDetail}from'../../apps/web/src/features/operations/AnnouncementDetail.tsx';import{SidePanelPlacementProvider}from'../../apps/web/src/ui/SidePanel.tsx';import{Button}from'../../apps/web/src/ui/index.tsx';import'../../apps/web/src/styles.css';function View(){const[compact,setCompact]=useState(innerWidth<=1080),[read,setRead]=useState(false);useEffect(()=>{const q=matchMedia('(max-width:1080px)'),change=()=>setCompact(q.matches);q.addEventListener('change',change);return()=>q.removeEventListener('change',change)},[]);const model=useOperationsModel({token:${JSON.stringify(token(f.manager))},user:${JSON.stringify({ id: f.manager.id, role: "manager" })},overview:${JSON.stringify({ properties: [{ id: f.property.id, name: "Склад Север" }], units: [{ id: f.unit.id, propertyId: f.property.id, number: "101", floor: 1, area: 100, status: "active" }] })},tickets:[],onRefresh:async()=>{},onUnit:()=>{},onTicket:()=>{},initialTab:'news'});return<SidePanelPlacementProvider value={compact?'bottom':'side'}><main style={{padding:16,maxWidth:1100,margin:'auto'}}><Button onClick={model.create}>Новое объявление</Button>{model.notice&&<p role='status'>{model.notice}</p>}{model.error&&<p role='alert'>{model.error}</p>}{model.data.news.map(n=><article key={n.id}><h2>{n.name}</h2><p>{n.content}</p><Button onClick={()=>setRead(n.id)}>Открыть как получатель</Button></article>)}{model.draft&&<OperationEditor model={model}/ >}{read&&<AnnouncementDetail token=${JSON.stringify(token(tenant))} id={read} onClose={()=>setRead(false)}/>}</main></SidePanelPlacementProvider>}createRoot(document.getElementById('root')).render(<RealtimeProvider><View/></RealtimeProvider>);`,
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
      .getByRole("button", { name: "Новое объявление", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^Название/).fill("Промывка водоснабжения");
    await dialog
      .getByLabel(/^Текст объявления/)
      .fill("В четверг с 10 до 12 часов будет отключена вода.");
    await dialog.getByRole("checkbox", { name: "А", exact: true }).check();
    await dialog
      .getByRole("checkbox", { name: "Арендаторы", exact: true })
      .check();
    await dialog
      .getByRole("checkbox", { name: "Ирина Савельева", exact: true })
      .check();
    await dialog
      .getByRole("button", { name: "Проверить получателей", exact: true })
      .click();
    await dialog.getByText("Получателей: 1", { exact: true }).waitFor();
    await dialog
      .getByLabel(/^Текст объявления/)
      .fill("В четверг с 10 до 12 часов. Приносим извинения за неудобства.");
    await dialog
      .getByText("Получателей: 1", { exact: true })
      .waitFor({ state: "detached" });
    await dialog
      .getByRole("button", { name: "Проверить получателей", exact: true })
      .click();
    await dialog.getByText("Получателей: 1", { exact: true }).waitFor();
    await dialog
      .getByRole("checkbox", {
        name: "Опубликовать и отправить при сохранении",
        exact: true,
      })
      .check();
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await dialog
        .getByText("Получателей: 1", { exact: true })
        .scrollIntoViewIfNeeded();
    await settle();
      await page.screenshot({
        path: path.join(dir, "screens", `preview-${width}.png`),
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
      .getByRole("button", { name: "Опубликовать и отправить", exact: true })
      .click();
    await dialog.waitFor({ state: "detached" });
    await page
      .getByRole("status")
      .filter({ hasText: "Изменения сохранены" })
      .waitFor();
    const state = await pg.readState(),
      announcement = state.announcements.find(
        (n) => n.name === "Промывка водоснабжения",
      );
    assert.ok(announcement);
    assert.deepEqual(announcement.recipientIds, [tenant.id]);
    assert.equal(
      state.notification_events.filter((n) => n.entity_id === announcement.id)
        .length,
      1,
    );
    const inbox = await call("/api/notifications", tenant);
    assert.ok(
      inbox.body.items.some(
        (n) =>
          n.entityType === "announcement" && n.entityId === announcement.id,
      ),
    );
    await page.getByRole("button", { name: "Открыть как получатель" }).click();
    await dialog.getByText(announcement.content, { exact: true }).waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
    await settle();
      await page.screenshot({
        path: path.join(dir, "screens", `recipient-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "result.private.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Actual source OperationEditor/recipient detail and isolated PostgreSQL HTTP; no full-shell/native/provider acceptance claim",
          screens: fs.readdirSync(path.join(dir, "screens")),
          announcementId: announcement.id,
          recipientCount: 1,
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
    console.log("Evidence directory: " + dir);
  },
);
