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
      `import React,{createContext,useContext,useState,useRef}from'react';import{brand,copy}from'../../../apps/web/src/projectData.ts';import{managerCopy}from'../../../apps/web/src/shared/copy.ts';const C=createContext(null);export function Fixture({children}){const[managerScreen,setManagerScreen]=useState('dashboard'),[largeCounts,setLargeCounts]=useState(false),[agendaCount,setAgendaCount]=useState(null),[mobileNavOpen,setMobileNavOpen]=useState(false),mobileMenuButton=useRef(null);window.setScreen=setManagerScreen;window.setLargeCounts=setLargeCounts;window.setAgendaCount=setAgendaCount;const ticket={id:'owned',number:'SD-2026-0025',title:'Осмотреть гидравлическую платформу',status:'accepted',category:'other',priority:'medium',assignedTo:'worker',assignedToName:'Алексей Крылов',propertyId:'p',propertyName:'Логопарк Северный',unitNumber:'А-101',createdAt:'2026-11-28T10:00:00Z',updatedAt:'2026-11-29T10:00:00Z',slaDueAt:'2026-11-30T10:00:00Z'};const tickets=Array.from({length:largeCounts?1234:12},(_,i)=>({...ticket,id:'owned-'+i,title:i===0?ticket.title:'Проверить освещение в помещении '+(i+1),status:largeCounts?(i<1000?'new':'accepted'):(i<7?'new':i<10?'accepted':'in_progress')}));return <C.Provider value={{productBrand:brand.ru,mobileMenuButton,mobileNavOpen,setMobileNavOpen,activeManagerNav:managerScreen,managerScreen,setManagerScreen,managerUi:managerCopy.ru,openTicketCount:tickets.length,chatThreads:[],overview:{notifications:largeCounts?Array.from({length:120},(_,i)=>({id:'owned-note-'+i,unread:true})):[],properties:[],units:[],leases:[],expiringLeaseCount:agendaCount??(largeCounts?12345:3)},session:{token:'x.'+btoa(JSON.stringify({sub:'fixture',sid:'one'}))+'.x',user:{id:'fixture',role:'manager',fullName:'Андрей Соколов'}},t:copy.ru,locale:'ru',handleLogout:()=>{},error:'',notice:'',serviceTickets:tickets,openTicketDetail:()=>{},isManagerShell:true}}>{children}</C.Provider>}export const useWorkspace=()=>useContext(C);`,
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
      checks = [],
      countChecks = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const width of [320, 360, 390, 420, 768, 844, 1024, 1440]) {
      await page.setViewportSize({ width, height: 755 });
      await page.goto("http://127.0.0.1:" + server.address().port);
      await page
        .getByText("Осмотреть гидравлическую платформу", { exact: true })
        .waitFor();
      assert.equal(await page.locator(".mvp-brand strong").textContent(), "bytrix");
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
          Math.abs(
            chips.y + chips.height / 2 - actions.y - actions.height / 2,
          ) < 1,
          "Actions share the existing status row",
        );
        assert.ok(chips.x + chips.width <= actions.x + 1);
        if (width === 390 || width === 420) {
          assert.ok(
            await page.locator(".dash-status").evaluate((strip) => {
              const bounds = strip.getBoundingClientRect();
              return [...strip.querySelectorAll("button")]
                .slice(0, 3)
                .every((button) => {
                  const b = button.getBoundingClientRect();
                  return b.left >= bounds.left && b.right <= bounds.right;
                });
            }),
            "All/New/Accepted with 12/7/3 are fully visible at the common phone widths",
          );
        }
        assert.equal(
          await page.locator(".manager-page-actions").count(),
          0,
          "No separate action band on the dashboard",
        );
        // Notifications and account; sections moved to the bottom bar's "Ещё".
        assert.equal(await header.getByRole("button").count(), 2);
        const signal = header.locator(".server-connection-indicator");
        assert.equal(await signal.evaluate((e) => e.tagName), "SPAN");
        // Hidden while the server answers; at most 18px when it is shown.
        assert.ok(((await signal.boundingBox())?.width ?? 0) <= 18);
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
          assert.equal(
            await page.locator(".manager-page-actions").count(),
            0,
            "Page actions stay in the page, not in a band above it",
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
        await page.screenshot({
          path: path.join(dir, "dashboard-" + width + ".png"),
        });
      }
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      checks.push({ width, passed: true });
    }
    for (const width of [320, 360, 390, 420]) {
      await page.setViewportSize({ width, height: 755 });
      await page.goto("http://127.0.0.1:" + server.address().port);
      await page.evaluate(() => window.setLargeCounts(true));
      const status = page.getByRole("group", {
        name: "Открытые заявки по статусу",
        exact: true,
      });
      await status
        .getByRole("button", { name: "Все 1234", exact: true })
        .waitFor();
      const actions = page.getByRole("group", {
        name: "Действия главной",
        exact: true,
      });
      assert.equal(await page.locator(".mvp-brand strong").textContent(), "bytrix");
      await page.evaluate(() => document.fonts.ready);
      const bell = page
        .locator(".mvp-shell > .mobile-app-bar")
        .getByRole("button", { name: "Уведомления", exact: true });
      assert.match(
        await bell.locator(".ui-icon-button__count").innerText(),
        /99\+$/,
      );
      assert.ok(
        await bell.locator(".ui-icon-button__count").evaluate((badge) => {
          const count = badge.getBoundingClientRect(),
            button = badge.closest("button").getBoundingClientRect();
          return (
            count.left >= button.left &&
            count.right <= button.right &&
            count.top >= button.top &&
            count.bottom <= button.bottom
          );
        }),
        "Shared bell count keeps its original bounded badge geometry",
      );
      const geometry = await page
        .locator(".dashboard-status-toolbar")
        .evaluate((toolbar) => {
          const strip = toolbar.querySelector(".dash-status"),
            group = toolbar.querySelector(".dashboard-status-actions"),
            bounds = strip.getBoundingClientRect(),
            groupBounds = group.getBoundingClientRect();
          return {
            strip: {
              left: bounds.left,
              right: bounds.right,
              width: bounds.width,
              height: bounds.height,
            },
            actionsLeft: groupBounds.left,
            scrollable: strip.scrollWidth > strip.clientWidth,
            controls: [...group.querySelectorAll("button")].map((button) => {
              const b = button.getBoundingClientRect();
              return {
                name: button.getAttribute("aria-label"),
                width: b.width,
                height: b.height,
                childrenInside: [
                  ...button.querySelectorAll("svg,.dashboard-agenda-count"),
                ].every((child) => {
                  const c = child.getBoundingClientRect();
                  return (
                    c.left >= b.left &&
                    c.right <= b.right &&
                    c.top >= b.top &&
                    c.bottom <= b.bottom
                  );
                }),
                correctHitTarget: button.contains(
                  document.elementFromPoint(
                    b.left + b.width / 2,
                    b.top + b.height / 2,
                  ),
                ),
              };
            }),
            chipHeights: [...strip.querySelectorAll("button")].map(
              (button) => button.getBoundingClientRect().height,
            ),
          };
        });
      await page.screenshot({
        path: path.join(dir, "large-counts-" + width + ".png"),
      });
      fs.writeFileSync(
        path.join(dir, "large-counts-" + width + ".json"),
        JSON.stringify(geometry, null, 2),
      );
      assert.ok(
        geometry.scrollable,
        "Statuses remain available through their own horizontal scroll area",
      );
      assert.ok(
        geometry.strip.right < geometry.actionsLeft,
        "Status scroll area ends before the separate action group",
      );
      for (const control of geometry.controls) {
        assert.ok(
          control.width >= 44 && control.height >= 44,
          "Actions retain phone touch targets",
        );
        assert.ok(
          control.childrenInside,
          "Calendar icon and full count fit inside their own action target",
        );
        assert.ok(
          control.correctHitTarget,
          "Status content never intercepts an action target",
        );
      }
      assert.ok(
        geometry.chipHeights.every((height) => height >= 44),
        "Every status filter retains a 44px target",
      );
      const lastStatus = status.getByRole("button").last();
      await status.getByRole("button").first().focus();
      for (
        let index = 1;
        index < (await status.getByRole("button").count());
        index++
      )
        await page.keyboard.press("Tab");
      assert.equal(
        await lastStatus.evaluate(
          (button) => button === document.activeElement,
        ),
        true,
      );
      await page
        .waitForFunction(
          () => {
            const button = document.activeElement,
              strip = button?.closest(".dash-status");
            if (!strip) return false;
            const b = button.getBoundingClientRect(),
              s = strip.getBoundingClientRect();
            return b.left >= s.left - 1 && b.right <= s.right + 1;
          },
          null,
          { timeout: 2000 },
        )
        .catch(() => {});
      const focusedGeometry = await lastStatus.evaluate((button) => {
        const b = button.getBoundingClientRect(),
          s = button.closest(".dash-status").getBoundingClientRect();
        const strip = button.closest(".dash-status");
        return {
          left: b.left,
          right: b.right,
          width: b.width,
          stripLeft: s.left,
          stripRight: s.right,
          stripWidth: s.width,
          scrollLeft: strip.scrollLeft,
          scrollWidth: strip.scrollWidth,
          clientWidth: strip.clientWidth,
          overflowX: getComputedStyle(strip).overflowX,
        };
      });
      fs.writeFileSync(
        path.join(dir, "keyboard-" + width + ".json"),
        JSON.stringify(focusedGeometry, null, 2),
      );
      assert.ok(
        focusedGeometry.left >= focusedGeometry.stripLeft - 1 &&
          focusedGeometry.right <= focusedGeometry.stripRight + 1,
        "Keyboard focus reveals the final status without moving the action group",
      );
      await lastStatus.click();
      assert.equal(await lastStatus.getAttribute("aria-pressed"), "true");
      await lastStatus.click();
      assert.equal(await lastStatus.getAttribute("aria-pressed"), "false");
      const calendar = actions.getByRole("button", {
        name: "Сроки и работы · К продлению: 12345",
        exact: true,
      });
      assert.equal(
        await calendar.locator(".ui-icon-button__count").innerText(),
        "99+",
      );
      await calendar.click();
      await page.waitForFunction(
        () =>
          document.querySelector(".mvp-main").dataset.workspaceScreen ===
          "agenda",
      );
      await page
        .getByRole("navigation", { name: "Быстрые переходы", exact: true })
        .getByRole("button", { name: "Главная", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Создать заявку", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector(".mvp-main").dataset.workspaceScreen ===
          "ticket-create",
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      countChecks.push({
        width,
        geometry,
        keyboardRevealsLastStatus: true,
        repeatedFilterToggle: true,
        calendarAndCreateActions: true,
      });
    }
    await page.setViewportSize({ width: 390, height: 755 });
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.evaluate(() => window.setAgendaCount(0));
    const emptyCalendar = page
      .getByRole("group", { name: "Действия главной", exact: true })
      .getByRole("button", { name: "Сроки и работы", exact: true });
    await emptyCalendar.waitFor();
    assert.equal(
      await emptyCalendar.locator(".ui-icon-button__count").count(),
      0,
    );
    assert.equal((await emptyCalendar.boundingBox()).width, 44);
    await page.screenshot({ path: path.join(dir, "zero-calendar-390.png") });
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, "proof.json"),
      JSON.stringify(
        {
          passed: true,
          scope:
            "Actual ManagerShell/ManagerDashboard components with isolated context; geometry, not real API/phone",
          checks,
          countChecks,
          errors,
        },
        null,
        2,
      ),
    );
    console.log("Evidence directory: " + dir);
  },
);
