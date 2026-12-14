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
  "Manager controls and repeat reports work through real HTTP; tenant initial photo/comment/visit keeps client audience",
  { timeout: 240000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    const parent = f.db.createTicket({
      unitId: f.unit.id,
      category: "other",
      priority: "medium",
      title: "Первичный осмотр щита",
      description: "Осмотр",
      createdBy: f.manager.id,
    });
    const { pg, base: api, secret, call } = await startBusinessHttp(t, f);
    const dir = fs.mkdtempSync(path.resolve(".local/crm-control-browser-")),
      screens = path.join(dir, "screens");
    fs.mkdirSync(screens);
    const tokens = {
      manager: createFixtureAccessToken(
        { sub: f.manager.id, role: f.manager.role },
        secret,
      ),
      tenant: createFixtureAccessToken(
        { sub: tenant.id, role: tenant.role },
        secret,
      ),
    };
    const seed = {
      tokens,
      managerId: f.manager.id,
      tenantId: tenant.id,
      propertyId: f.property.id,
      unitId: f.unit.id,
      parent: {
        id: parent.id,
        number: parent.number,
        title: parent.title,
        propertyId: f.property.id,
        unitId: f.unit.id,
        tenantId: null,
        updatedAt: parent.updated_at,
        status: "new",
      },
    };
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    const context = path.join(dir, "workspace.jsx");
    fs.writeFileSync(
      context,
      `import React,{createContext,useContext,useState}from'react';import{copy}from'../../apps/web/src/projectData.ts';import{apiRequest}from'../../apps/web/src/api/client.ts';const Context=globalThis.__crmControlFixture??(globalThis.__crmControlFixture=createContext(null)),seed=${JSON.stringify(seed)};export function FixtureProvider({children}){const role=new URLSearchParams(location.search).get('role')==='tenant'?'tenant':'manager',session={token:seed.tokens[role],user:{id:role==='tenant'?seed.tenantId:seed.managerId,role}},[ticketForm,setTicketForm]=useState({unitId:seed.unitId,category:'other',priority:'medium',title:'',description:'',ticketTypeId:null,customFields:{},preferredVisit:null,initialComment:'',initialPhotos:[],equipmentId:null,serviceId:null}),[ticketPhotoPending,setTicketPhotoPending]=useState(false),[currentTicket,setCurrentTicket]=useState(null),[tickets,setTickets]=useState([seed.parent]),[error,setError]=useState('');const refreshWorkspace=async()=>{const all=await apiRequest('/api/tickets',{token:session.token});setTickets(all.items);setCurrentTicket(current=>all.items.find(row=>row.id===current?.id)??current)};return<Context.Provider value={{session,t:copy.ru,locale:'ru',overview:{properties:[{id:seed.propertyId,name:'Склад Север'}],team:[{id:seed.managerId,role:'manager',fullName:'Ирина Волкова'}]},ticketUnits:[{id:seed.unitId,propertyId:seed.propertyId,number:'101',propertyName:'Склад Север'}],ticketForm,setTicketForm,ticketPhotoPending,setTicketPhotoPending,currentTicket,setCurrentTicket,tickets,refreshWorkspace,openTicketDetail:id=>{globalThis.lastOpenedTicket=id},setError,busyAction:'',operations:{equipment:[],services:[]}}}>{children}{error&&<p role="alert">{error}</p>}</Context.Provider>}export const useWorkspace=()=>useContext(Context);`,
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{FixtureProvider,useWorkspace}from'./workspace.jsx';import{RealtimeProvider}from'../../apps/web/src/realtime/RealtimeContext.tsx';import{TicketCreateFields}from'../../apps/web/src/features/tickets/TicketCreateFields.tsx';import{TicketControl}from'../../apps/web/src/features/tickets/TicketControl.tsx';import{TicketOversightWorkspace}from'../../apps/web/src/features/tickets/TicketOversightWorkspace.tsx';import{Button}from'../../apps/web/src/ui/index.tsx';import{apiRequest}from'../../apps/web/src/api/client.ts';import'../../apps/web/src/styles.css';function View(){const c=useWorkspace(),[mode,setMode]=useState('create'),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);return<main style={{padding:16,maxWidth:1200,margin:'auto'}}><nav style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:16}}><Button onClick={()=>setMode('create')}>Новая заявка</Button>{c.currentTicket&&<><Button onClick={()=>setMode('timing')}>Сроки заявки</Button><Button onClick={()=>setMode('context')}>Связи заявки</Button></>}{c.session.user.role==='manager'&&<Button onClick={()=>setMode('report')}>Контроль заявок</Button>}</nav>{mode==='create'?<form onSubmit={async e=>{e.preventDefault();if(c.ticketPhotoPending)return;setBusy(true);setError('');try{const r=await apiRequest('/api/tickets',{token:c.session.token,method:'POST',body:c.ticketForm});c.setCurrentTicket(r.item);setNotice('Заявка создана');await c.refreshWorkspace()}catch(e){setError(e.message)}finally{setBusy(false)}}}><TicketCreateFields/><Button type="submit" busy={busy}>Создать заявку</Button></form>:mode==='report'?<TicketOversightWorkspace/>:c.currentTicket&&<TicketControl ticket={c.currentTicket} mode={mode} canAcknowledge={c.session.user.role==='manager'} onAcknowledge={async()=>{const w=await apiRequest('/api/tickets/'+c.currentTicket.id+'/workflow',{token:c.session.token});await apiRequest('/api/tickets/'+c.currentTicket.id+'/workflow/decision',{token:c.session.token,method:'POST',body:{updatedAt:w.item.updatedAt,action:'acknowledge',reason:''}});await c.refreshWorkspace()}}/>}{notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}</main>}createRoot(document.getElementById('root')).render(<RealtimeProvider><FixtureProvider><View/></FixtureProvider></RealtimeProvider>);`,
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
          name: "control-fixture-context",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext"))
              return context.replaceAll("\\", "/");
          },
        },
      ],
      build: { outDir: path.join(dir, "dist") },
    });
    const root = path.join(dir, "dist"),
      server = http
        .createServer((req, res) => {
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
        })
        .listen(0, "127.0.0.1");
    await once(server, "listening");
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const page = await browser.newPage({ locale: "ru-RU" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(origin);
    await page.getByLabel('Источник обращения',{exact:true}).selectOption('email');
    await page
      .getByLabel("Тип обращения", { exact: true })
      .selectOption({ label: "Другое" });
    await page
      .getByLabel("Тема", { exact: true })
      .fill("Повторный осмотр щита");
    await page
      .getByLabel("Описание", { exact: true })
      .fill("Проверить состояние щита после повторного обращения");
    await page.setViewportSize({width:390,height:960});await page.screenshot({path:path.join(screens,'manual-email-create-390.png'),fullPage:true});await page.setViewportSize({width:1440,height:960});
    await page
      .getByRole("button", { name: "Создать заявку", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "Заявка создана" })
      .waitFor();
    const sourceCreated=(await call('/api/tickets',f.manager)).body.items.find(t=>t.title==='Повторный осмотр щита');assert.equal(sourceCreated.sourceChannel,'email');
    await page
      .getByRole("button", { name: "Сроки заявки", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Подтвердить получение", exact: true })
      .click();
    await page.getByText(/Ответили:/).waitFor();
    await page
      .getByRole("button", { name: "Изменить срок", exact: true })
      .click();
    await page
      .getByLabel("Новый срок", { exact: true })
      .fill("2026-12-04T10:00");
    await page
      .getByLabel("Причина переноса", { exact: true })
      .fill("Деталь доставят к следующей смене");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await page
      .getByRole("button", { name: "Изменить срок", exact: true })
      .waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page.screenshot({
        path: path.join(screens, `timing-${width}.png`),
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
      .getByRole("button", { name: "Связи заявки", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Связать с заявкой", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: /Исходная заявка/ })
      .selectOption(parent.id);
    await page
      .getByLabel("Причина", { exact: true })
      .fill("Повторная неисправность того же щита");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await page
      .getByText("Повторное обращение к", { exact: true })
      .waitFor()
      .catch(async (e) => {
        fs.writeFileSync(
          path.join(dir, "failure.private.json"),
          JSON.stringify(
            {
              phase: "parent",
              errors,
              text: await page.locator("body").innerText(),
            },
            null,
            2,
          ),
        );
        throw e;
      });
    await page.getByRole("button", { name: new RegExp(parent.number) }).click();
    assert.equal(
      await page.evaluate(() => globalThis.lastOpenedTicket),
      parent.id,
    );
    await page.screenshot({
      path: path.join(screens, "reciprocal-link-1440.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Контроль заявок", exact: true })
      .click();
    await page.getByRole("row", { name: /Повторный осмотр щита/ }).waitFor();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      await page.screenshot({
        path: path.join(screens, `report-${width}.png`),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    }
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Экспорт: Контроль сроков", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Excel (.xlsx)", exact: true })
      .click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), "Контроль заявок.xlsx");
    assert.ok(fs.statSync(await download.path()).size > 1000);
    await page.getByRole('tab',{name:'Сводка',exact:true}).click();await page.getByRole('combobox',{name:'Группировка сводки'}).selectOption('source');
    await page.getByRole('row').filter({hasText:'Электронная почта'}).waitFor();
    for(const width of [320,390,1440]){await page.setViewportSize({width,height:960});await page.screenshot({path:path.join(screens,`source-workload-${width}.png`),fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    await page.getByRole('button',{name:'Фильтры отчёта',exact:true}).click();const reportFilters=page.getByRole('dialog').last();await reportFilters.getByLabel('Источник',{exact:true}).selectOption('email');await reportFilters.getByLabel('Статус',{exact:true}).selectOption('new');await reportFilters.getByRole('button',{name:'Готово'}).click();
    await page.waitForFunction(()=>document.querySelector('tbody')?.querySelectorAll('tr').length===1&&document.querySelector('tbody')?.textContent?.includes('Электронная почта'));
    await page.getByRole('button',{name:'Сбросить фильтры',exact:true}).click();
    await page
      .getByRole("tab", { name: "Повторные обращения", exact: true })
      .click();
    await page
      .getByRole("combobox", {
        name: "Группировать повторные обращения",
        exact: true,
      })
      .selectOption("category");
    await page.getByRole("row").filter({ hasText: parent.number }).waitFor();
    assert.equal(await page.getByRole("alert").count(),0,"Changing report filters after downloading must not expose a cancelled reload as an action failure");
    await page.screenshot({
      path: path.join(screens, "repeat-category-1440.png"),
      fullPage: true,
    });
    await page.goto(origin + "/?role=tenant");
    await page.setViewportSize({ width: 390, height: 960 });
    // Tenant form: one text (title is its first sentence), default kind
    // «Не знаю / другое», visit window picked in 24-hour time.
    assert.equal(
      await page.getByLabel("Что за проблема", { exact: true }).locator("option:checked").innerText(),
      "Не знаю / другое",
    );
    assert.equal(await page.getByLabel("Тема", { exact: true }).count(), 0);
    assert.equal(await page.getByLabel("Комментарий при создании", { exact: true }).count(), 0);
    await page
      .getByLabel("Что случилось?", { exact: true })
      .fill("Проверить освещение коридора. Не горит свет у входа в помещение");
    await page.getByRole("button", { name: "Указать удобное время визита", exact: true }).click();
    const visitDay = page.getByLabel("День визита", { exact: true });
    await visitDay.selectOption({ index: 2 });
    await page.getByLabel("Визит с", { exact: true }).selectOption("10:00");
    await page.getByLabel("Визит до", { exact: true }).selectOption("12:00");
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
    await page.screenshot({
      path: path.join(screens, "tenant-create-photo-visit-390.png"),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "Создать заявку", exact: true })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: "Заявка создана" })
      .waitFor();
    const state = await pg.readState(),
      created = state.tickets.find(
        (row) => row.title === "Проверить освещение коридора",
      );
    assert.ok(created);
    assert.equal(created.created_by, tenant.id);
    assert.equal(created.lease_id, f.lease.id);
    assert.ok(created.preferred_visit.from);
    assert.equal(new Date(created.preferred_visit.to) - new Date(created.preferred_visit.from), 2 * 3600 * 1000);
    assert.equal(created.description, "Проверить освещение коридора. Не горит свет у входа в помещение");
    assert.equal(
      state.document_links.filter(
        (row) => row.entityId === created.id && row.phase === "general",
      ).length,
      1,
    );
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "result.private.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Real source components + isolated PostgreSQL HTTP; manager and tenant actors, no full-shell/native/provider claim",
          screens: fs.readdirSync(screens),
          tenantTicketId: created.id,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(`Evidence directory: ${dir}`);
  },
);
