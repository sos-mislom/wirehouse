import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Manager keeps full titles, page actions and readable ticket rows at phone widths",
  { timeout: 90000 },
  async (t) => {
    const parent = path.resolve(".local/manager-header-tests");
    fs.mkdirSync(parent, { recursive: true });
    const dir = fs.mkdtempSync(path.join(parent, "run-")),
      dist = path.join(dir, "dist");
    const context = path.join(dir, "workspace.jsx"),
      screen = path.join(dir, "screen.jsx"),
      empty = path.join(dir, "empty.jsx");
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(empty, "export function DocumentPanel(){return null}");
    fs.writeFileSync(
      screen,
      `import React from'react';import{ManagerDashboard}from'../../../apps/web/src/features/dashboard/ManagerDashboard.tsx';import{useWorkspace}from'./workspace.jsx';export function ManagerScreen(){const w=useWorkspace();return w.managerScreen==='dashboard'?<ManagerDashboard/>:<section className="mvp-page"><div className="mvp-page-header"><h2>{w.managerUi.nav[w.managerScreen]}</h2></div><p>Записи раздела</p></section>}`,
    );
    fs.writeFileSync(
      context,
      `import React,{createContext,useContext,useState,useRef}from'react';import{copy}from'../../../apps/web/src/projectData.ts';import{managerCopy}from'../../../apps/web/src/shared/copy.ts';const C=createContext(null);export function Fixture({children}){const[managerScreen,setManagerScreen]=useState('dashboard'),[mobileNavOpen,setMobileNavOpen]=useState(false),mobileMenuButton=useRef(null);window.setScreen=setManagerScreen;const ticket={id:'owned',number:'SD-2026-0025',title:'Осмотреть гидравлическую платформу',status:'accepted',category:'other',priority:'medium',assignedTo:'worker',assignedToName:'Алексей Крылов',propertyId:'p',propertyName:'Логопарк Северный',unitNumber:'А-101',createdAt:'2026-11-28T10:00:00Z',updatedAt:'2026-11-29T10:00:00Z',slaDueAt:'2026-11-30T10:00:00Z'};return <C.Provider value={{productBrand:{name:'Склад Контур'},mobileMenuButton,mobileNavOpen,setMobileNavOpen,activeManagerNav:managerScreen,managerScreen,setManagerScreen,managerUi:managerCopy.ru,openTicketCount:1,chatThreads:[],overview:{notifications:[],properties:[],units:[],leases:[],expiringLeaseCount:0},session:{token:'x.'+btoa(JSON.stringify({sub:'fixture',sid:'one'}))+'.x',user:{id:'fixture',role:'manager',fullName:'Андрей Соколов'}},t:copy.ru,locale:'ru',handleLogout:()=>{},error:'',notice:'',serviceTickets:[ticket],openTicketDetail:()=>{},isManagerShell:true}}>{children}</C.Provider>}export const useWorkspace=()=>useContext(C);`,
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React from'react';import{createRoot}from'react-dom/client';import{Fixture}from'./workspace.jsx';import{ManagerShell}from'../../../apps/web/src/features/shell/ManagerShell.tsx';import'../../../apps/web/src/styles.css';createRoot(document.getElementById('root')).render(<Fixture><ManagerShell/></Fixture>);`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      plugins: [
        {
          name: "fixture-boundaries",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext"))
              return context.replaceAll("\\", "/");
            if (source === "./ManagerScreen")
              return screen.replaceAll("\\", "/");
            if (source.endsWith("/leases/DocumentPanel"))
              return empty.replaceAll("\\", "/");
          },
        },
      ],
      build: { outDir: dist },
    });
    const server = http
      .createServer((req, res) => {
        const p = path.resolve(
            dist,
            "." + new URL(req.url, "http://fixture").pathname,
          ),
          f = p === dist ? path.join(dist, "index.html") : p;
        if (!f.startsWith(dist + path.sep) || !fs.existsSync(f)) {
          res.writeHead(404).end();
          return;
        }
        res.setHeader(
          "Content-Type",
          f.endsWith(".js")
            ? "application/javascript"
            : f.endsWith(".css")
              ? "text/css"
              : f.endsWith(".svg")
                ? "image/svg+xml"
                : f.endsWith(".woff2")
                  ? "font/woff2"
                  : "text/html",
        );
        res.end(fs.readFileSync(f));
      })
      .listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage(),
      errors = [],
      checks = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const width of [320, 360, 390, 844, 1440]) {
      await page.setViewportSize({ width, height: 755 });
      await page.goto("http://127.0.0.1:" + server.address().port);
      await page
        .getByText("Осмотреть гидравлическую платформу", { exact: true })
        .waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (width <= 1080) {
        const header = page.locator(".mvp-shell > .mobile-app-bar"),
          title = header.locator("h1"),
          toolbar = page.getByRole("group", { name: "Действия главной" });
        assert.equal(await title.innerText(), "Главная");
        assert.ok(await title.evaluate((e) => e.scrollWidth <= e.clientWidth));
        assert.equal(
          await header.getByRole("button", { name: "Создать заявку" }).count(),
          0,
        );
        assert.equal(
          await toolbar.getByRole("button", { name: "Создать заявку" }).count(),
          1,
        );
        assert.ok(
          (await toolbar.boundingBox()).y >=
            (await header.boundingBox()).height,
        );
        const chips = await page.locator(".dash-status").boundingBox(),
          actions = await toolbar.boundingBox();
        assert.ok(
          Math.abs(chips.y + chips.height/2 - actions.y - actions.height/2) < 1,
          "Actions share the existing status row",
        );
        assert.ok(chips.x + chips.width <= actions.x + 1);
        assert.equal(
          await page
            .locator(".manager-page-actions")
            .evaluate((e) => e.getBoundingClientRect().height),
          0,
          "No separate action band on the dashboard",
        );
        assert.equal(await header.getByRole("button").count(), 3);
        const signal = header.locator(".server-connection-indicator");
        assert.equal(await signal.evaluate((e) => e.tagName), "SPAN");
        assert.ok((await signal.boundingBox()).width <= 18);
        const children = await header
          .locator(".account-profile-controls")
          .evaluate((e) => [...e.children].map((x) => x.className));
        assert.match(children[0], /server-connection-indicator/);
        assert.match(children[1], /account-profile-button/);
        const cards = page.locator(".dashboard-ticket-list > button"),
          card = cards.first();
        if (width <= 620) {
          const search = await page
            .getByRole("searchbox", { name: "Поиск", exact: true })
            .boundingBox();
          assert.ok(
            search.width >= width - 70,
            "Search occupies the full working row",
          );
          const a = await card
              .locator(".dashboard-ticket-assignee")
              .boundingBox(),
            m = await card.locator(".metro-mini").boundingBox(),
            s = await card.locator(".dashboard-ticket-sla").boundingBox();
          assert.ok(a.y + a.height <= Math.min(m.y, s.y) + 1);
          assert.ok(
            await card
              .locator(".dashboard-ticket-assignee")
              .evaluate((e) => e.getBoundingClientRect().height <= 21),
          );
          assert.ok(m.x + m.width <= s.x + 1);
        }
        await page.screenshot({
          path: path.join(dir, "dashboard-" + width + ".png"),
        });
        for (const screen of ["operations", "import", "notifications"]) {
          await page.evaluate((s) => window.setScreen(s), screen);
          await page.waitForFunction(
            (s) =>
              document.querySelector(".mvp-main").dataset.workspaceScreen === s,
            screen,
          );
          assert.ok(
            await title.evaluate((e) => e.scrollWidth <= e.clientWidth),
          );
          assert.ok(
            await page
              .locator(".manager-page-actions")
              .evaluate((e) => e.getBoundingClientRect().height === 0),
            "Empty toolbar consumes no space",
          );
          assert.equal(
            await page.locator(".mvp-page-header h2:visible").count(),
            0,
          );
        }
      } else {
        assert.equal(
          await page.locator(".mvp-shell > .mobile-app-bar").isVisible(),
          false,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "Создать заявку", exact: true })
            .count(),
          1,
        );
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      checks.push({ width, passed: true });
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "proof.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Actual ManagerShell/ManagerDashboard components with isolated context; geometry, not real API/phone",
          checks,
          errors,
        },
        null,
        2,
      ),
    );
    console.log("Evidence directory: " + dir);
  },
);
