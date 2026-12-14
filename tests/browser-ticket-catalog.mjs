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
  "Actual catalog HTTP, common editors and initial-photo creation align at five widths",
  { timeout: 210000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const portal = f.db.getTenantPortalUser(f.tenant.id);
    const { base: api, call, pg, secret } = await startBusinessHttp(t, f);
    const dir = fs.mkdtempSync(path.resolve(".local/crm-browser-")),
      screens = path.join(dir, "screens");
    fs.mkdirSync(screens);
    const context = path.join(dir, "workspace.jsx"),
      managerToken = createFixtureAccessToken(
        { sub: f.manager.id, role: f.manager.role },
        secret,
      );
    const tenantToken = createFixtureAccessToken({ sub: portal.id, role: portal.role }, secret);
    fs.writeFileSync(
      context,
      `import React,{createContext,useContext,useState}from'react';import{copy}from'../../apps/web/src/projectData.ts';const Context=globalThis.__crmFixtureContext??(globalThis.__crmFixtureContext=createContext(null));export function FixtureProvider({children}){const[ticketForm,setTicketForm]=useState({unitId:${JSON.stringify(f.unit.id)},category:'other',priority:'medium',title:'',description:'',ticketTypeId:null,customFields:{},preferredVisit:null,initialComment:'',initialPhotos:[],equipmentId:null,serviceId:null}),[error,setError]=useState(''),[ticketPhotoPending,setTicketPhotoPending]=useState(false);return <Context.Provider value={{t:copy.ru,locale:'ru',session:new URLSearchParams(location.search).has('tenant')?{token:${JSON.stringify(tenantToken)},user:{id:${JSON.stringify(portal.id)},role:'tenant'}}:{token:${JSON.stringify(managerToken)},user:{id:${JSON.stringify(f.manager.id)},role:'manager'}},overview:{properties:[{id:${JSON.stringify(f.property.id)},name:'Склад Север'}],team:[{id:${JSON.stringify(f.manager.id)},role:'manager',fullName:'Ирина Волкова'}]},ticketUnits:[{id:${JSON.stringify(f.unit.id)},number:'101',propertyId:${JSON.stringify(f.property.id)},propertyName:'Склад Север'}],ticketForm,setTicketForm,setError,ticketPhotoPending,setTicketPhotoPending,busyAction:'',operations:{equipment:[],services:[{id:'one-service',name:'Осмотр',active:true,propertyId:${JSON.stringify(f.property.id)}}]}}}>{children}{error&&<p role="alert">{error}</p>}</Context.Provider>}export const useWorkspace=()=>useContext(Context);`,
    );
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React,{useState,useEffect}from'react';import{createRoot}from'react-dom/client';import{FixtureProvider,useWorkspace}from'./workspace.jsx';import{DispatchWorkspace}from'../../apps/web/src/features/business/DispatchWorkspace.tsx';import{TicketCreateFields}from'../../apps/web/src/features/tickets/TicketCreateFields.tsx';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../apps/web/src/ui/SidePanel.tsx';import{Button}from'../../apps/web/src/ui/index.tsx';import{apiRequest}from'../../apps/web/src/api/client.ts';import'../../apps/web/src/styles.css';function Placement({children}){const[mobile,setMobile]=useState(innerWidth<=1080);useEffect(()=>{const q=matchMedia('(max-width:1080px)');const update=()=>setMobile(q.matches);q.addEventListener('change',update);return()=>q.removeEventListener('change',update)},[]);return<SidePanelPlacementProvider value={mobile?'bottom':'side'}>{children}</SidePanelPlacementProvider>}function View(){const[mode,setMode]=useState(location.search?'create':'settings'),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');const{session,ticketForm}=useWorkspace();return<main style={{padding:16,maxWidth:1100,margin:'auto'}}><nav><Button onClick={()=>setMode('settings')}>Настройки</Button><Button onClick={()=>setMode('create')}>Создание заявки</Button></nav>{mode==='settings'?<DispatchWorkspace/>:<form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{const r=await apiRequest('/api/tickets',{token:session.token,method:'POST',body:ticketForm});setResult(r.item)}catch(e){setError(e.message)}finally{setBusy(false)}}}><TicketCreateFields showChecklist/><Button busy={busy} type="submit">Создать заявку</Button></form>}{error&&<p role="alert">{error}</p>}{result&&<p role="status">Создано: {result.ticketTypeTitle} · {result.title}</p>}</main>}createRoot(document.getElementById('root')).render(<RealtimeProvider><FixtureProvider><Placement><View/></Placement></FixtureProvider></RealtimeProvider>);`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(api),
      },
      plugins: [
        {
          name: "catalog-fixture-context",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext"))
              return context.replaceAll("\\\\", "/");
          },
        },
      ],
      build: { outDir: path.join(dir, "dist") },
    });
    const root = path.join(dir, "dist"),
      server = http.createServer((req, res) => {
        const relative =
            new URL(req.url, "http://fixture.local").pathname.slice(1) ||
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
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "ru-RU" });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin);
    await page.getByPlaceholder("Поиск", { exact: true }).fill("Другое");
    await page.getByRole("row", { name: /Другое.*Основной/ }).click();
    const panel = page.getByRole("dialog");
    await panel
      .getByLabel("Название", { exact: true })
      .fill("Осмотр помещения");
    await panel.getByRole("button", { name: "Сохранить", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    assert.equal(
      (
        await call(`/api/ticket-types?propertyId=${f.property.id}`, f.manager)
      ).body.items.some((row) => row.title === "Осмотр помещения"),
      true,
    );
    await page.getByPlaceholder("Поиск", { exact: true }).fill("Осмотр");
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page
        .getByRole("row", { name: /Осмотр помещения.*Основной/ })
        .click();
      await panel.waitFor();
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished.catch(() => {})),
        ),
      );
      await page.screenshot({
        path: path.join(screens, `type-editor-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        `No horizontal overflow at ${width}`,
      );
      const close = panel.getByRole("button", {
        name: "Закрыть панель",
        exact: true,
      });
      await close.click();
      await panel.waitFor({ state: "detached" });
    }
    await page
      .getByRole("button", { name: "Создание заявки", exact: true })
      .click();
    await page
      .getByLabel("Тип обращения", { exact: true })
      .selectOption({ label: "Осмотр помещения" })
      .catch(async (e) => {
        fs.writeFileSync(
          path.join(dir, "failure.private.json"),
          JSON.stringify(
            {
              phase: "type-select",
              pageErrors,
              text: await page.locator("body").innerText(),
            },
            null,
            2,
          ),
        );
        throw e;
      });
    await page
      .getByLabel("Тема", { exact: true })
      .fill("Осмотр перед ремонтом");
    await page
      .getByLabel("Описание", { exact: true })
      .fill("Проверить состояние щита перед ремонтом");
    await page
      .getByLabel("Комментарий при создании", { exact: true })
      .fill("Доступ открыт");
    await page
      .locator('input[type="datetime-local"]')
      .nth(0)
      .fill("2026-12-01T10:00");
    await page
      .locator('input[type="datetime-local"]')
      .nth(1)
      .fill("2026-12-01T12:00");
    await page
      .locator('input[type="file"][multiple]')
      .setInputFiles({
        name: "initial.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8ioAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    await page.getByRole("img", { name: "initial.png" }).waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page.screenshot({
        path: path.join(screens, `create-photo-visit-${width}.png`),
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
      .getByRole("button", { name: "Создать заявку", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "Создано: Осмотр помещения" })
      .waitFor();
    const state = await pg.readState(),
      ticket = state.tickets.find(
        (row) => row.title === "Осмотр перед ремонтом",
      );
    assert.ok(ticket);
    assert.equal(
      state.ticket_comments.filter((row) => row.ticket_id === ticket.id).length,
      1,
    );
    assert.equal(
      state.document_links.filter(
        (row) => row.entityId === ticket.id && row.phase === "general",
      ).length,
      1,
    );
    assert.ok(ticket.preferred_visit.from);
    assert.equal(await page.getByRole("combobox", {name:"Приоритет", exact:true}).isVisible(), true);
    await page.goto(origin + "?tenant");
    // Tenant form: plain problem kind; optional service, priority and checklist stay with staff.
    await page.getByLabel("Что за проблема", {exact:true}).selectOption({label:"Осмотр помещения"});
    await page.getByLabel("Что случилось?", {exact:true}).waitFor();
    assert.equal(await page.getByRole("combobox", {name:/^Услуга/}).count(), 0);
    assert.equal(await page.getByRole("combobox", {name:"Приоритет", exact:true}).count(), 0);
    assert.equal(await page.getByText("Чек-лист", {exact:true}).count(), 0);
    assert.deepEqual(pageErrors, []);
    fs.writeFileSync(
      path.join(dir, "result.private.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Actual source components with isolated PostgreSQL HTTP; not complete production shell or native-device proof",
          widths: [320, 360, 390, 768, 1440],
          screens: fs.readdirSync(screens),
          ticketId: ticket.id,
          pageErrors,
        },
        null,
        2,
      ),
    );
    console.log(`Evidence directory: ${dir}`);
  },
);
