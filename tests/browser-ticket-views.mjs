import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Ticket list, board and schedule share filters; two accounts restore their own state across reload and account switches",
  { timeout: 90000 },
  async (t) => {
    const base = path.resolve(".local/ticket-views");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-")),
      dist = path.join(directory, "dist");
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    const ticket = {
      id: "a",
      number: "SD-2030-0001",
      title: "Осмотр погрузочных ворот",
      description: "",
      category: "damage",
      priority: "high",
      status: "new",
      sourceChannel: "web",
      slaDueAt: "2030-02-14T12:15:00Z",
      createdAt: "2030-02-10T12:00:00Z",
      propertyId: "p",
      propertyName: "Склад Северный",
      unitId: "u",
      unitNumber: "А-101",
      createdBy: "requester",
      createdByName: "Иван Серов",
      assignedTo: "assignee",
      assignedToName: "Павел Власов",
      preferredVisit: {
        from: "2030-02-12T03:00:00Z",
        to: "2030-02-12T03:45:00Z",
      },
    };
    const tickets = [
      ticket,
      {
        ...ticket,
        id: "b",
        number: "SD-2030-0002",
        title: "Замена счётчика",
        priority: "medium",
        status: "in_progress",
        preferredVisit: null,
        slaDueAt: null,
      },
      {
        ...ticket,
        id: "c",
        number: "SD-2030-0003",
        title: "Плановый обход щитовой",
        priority: "medium",
        preferredVisit: null,
      },
    ];
    const context = path.join(directory, "workspace.jsx");
    fs.writeFileSync(
      context,
      `import React,{createContext,useContext,useEffect}from"react";import{useWorkspaceState}from"../../../apps/web/src/state/useWorkspaceState";import{useWorkspaceView}from"../../../apps/web/src/state/useWorkspaceView";const C=createContext(null),tickets=${JSON.stringify(tickets)};export const useWorkspace=()=>useContext(C);export function Fixture({children}){const s=useWorkspaceState(),choose=id=>{history.replaceState(null,"","?owner="+id);s.setSession({token:id,user:{id,role:"manager",fullName:"Диспетчер",permissions:["workspace.read","tickets.write"]}})};useEffect(()=>{choose(new URLSearchParams(location.search).get("owner")||"one")},[]);globalThis.chooseAccount=choose;const state={...s,tickets},view=useWorkspaceView(state);return <C.Provider value={{...state,...view,openTicketDetail:id=>globalThis.openedTicket=id}}>{s.session&&children}</C.Provider>}`,
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `import React from"react";import{createRoot}from"react-dom/client";import{ManagerTickets}from"../../../apps/web/src/features/tickets/ManagerTickets";import{RealtimeProvider}from"../../../apps/web/src/realtime/RealtimeContext";import{Fixture}from"./workspace";import"../../../apps/web/src/styles.css";createRoot(document.getElementById("root")).render(<RealtimeProvider><Fixture><main style={{padding:16}}><ManagerTickets/></main></Fixture></RealtimeProvider>);`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": "location.origin",
      },
      plugins: [
        {
          name: "fixture-workspace",
          enforce: "pre",
          resolveId(id) {
            if (id.endsWith("/app/WorkspaceContext"))
              return context.replaceAll("\\", "/");
          },
        },
      ],
      build: { outDir: dist },
    });
    const server = http
      .createServer((req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        if (url.pathname === "/api/search") {
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              ids: tickets
                .filter((r) =>
                  r.title
                    .toLowerCase()
                    .includes(url.searchParams.get("q").toLowerCase()),
                )
                .map((r) => r.id),
              truncated: false,
              totalAtLeast: 1,
            }),
          );
          return;
        }
        const f = path.resolve(
          dist,
          url.pathname === "/" ? "index.html" : "." + url.pathname,
        );
        if (!f.startsWith(dist + path.sep) || !fs.existsSync(f)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          f.endsWith(".js")
            ? "text/javascript"
            : f.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        fs.createReadStream(f).pipe(res);
      })
      .listen(0, "127.0.0.1");
    await once(server, "listening");
    const browser = await chromium.launch(
      process.env.PLAYWRIGHT_CHANNEL
        ? { channel: process.env.PLAYWRIGHT_CHANNEL }
        : {},
    );
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage({
      locale: "ru-RU",
      timezoneId: "Asia/Yekaterinburg",
      viewport: { width: 1366, height: 800 },
    });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto("http://127.0.0.1:" + server.address().port);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const pressed = async (mode) =>
      assert.equal(await button(mode).getAttribute("aria-pressed"), "true");
    const search = page.getByRole("searchbox"),
      status = page.getByLabel("Статус заявки", { exact: true });
    await button("Список").click();
    await page.getByText(ticket.title, { exact: true }).waitFor();
    await page.screenshot({ path: path.join(directory, "01-list.png") });
    await status.selectOption("new");
    await button("Фильтры заявок").click();
    await page.getByLabel("Приоритет", { exact: true }).selectOption("high");
    await button("Готово").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const found = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/search" && r.ok(),
    );
    await search.fill("Осмотр");
    await found;
    await button("Канбан").click();
    await page.getByText(ticket.title, { exact: true }).waitFor();
    assert.equal(await page.locator(".kanban-ticket").count(), 1);
    await page.screenshot({ path: path.join(directory, "02-board.png") });
    await button("Расписание").click();
    await page.getByRole("button", { name: /Визит.*Осмотр/ }).waitFor();
    await pressed("Расписание");
    const schedule = page.getByRole("region", { name: "Расписание заявок" });
    assert.equal(
      await schedule
        .getByRole("button", { name: /Осмотр погрузочных ворот/ })
        .count(),
      2,
    );
    assert.match(await schedule.innerText(), /08:00 — 08:45/);
    await page.screenshot({ path: path.join(directory, "03-schedule.png") });
    await schedule.getByLabel("Дата", { exact: true }).fill("2030-02-14");
    assert.equal(
      await schedule
        .getByRole("button", { name: /Осмотр погрузочных ворот/ })
        .count(),
      1,
    );
    await schedule
      .getByRole("button", { name: /Срок выполнения.*Осмотр/ })
      .click();
    assert.equal(await page.evaluate(() => globalThis.openedTicket), "a");
    assert.equal(
      await search.inputValue(),
      "Осмотр",
      JSON.stringify(
        await page.evaluate(() =>
          Object.entries(localStorage).filter(([k]) =>
            k.startsWith("wirehouse.ticket"),
          ),
        ),
      ),
    );
    assert.equal(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("wirehouse.ticket-filters:one"))
            .query,
      ),
      "Осмотр",
    );
    await page.reload();
    await schedule.waitFor();
    await pressed("Расписание");
    assert.equal(await status.inputValue(), "new");
    assert.equal(await search.inputValue(), "Осмотр");
    await button("Фильтры заявок").click();
    assert.equal(
      await page.getByLabel("Приоритет", { exact: true }).inputValue(),
      "high",
    );
    await button("Готово").click();
    await page.evaluate(() => globalThis.chooseAccount("two"));
    await page.locator(".kanban-ticket").first().waitFor();
    await pressed("Канбан");
    assert.equal(await status.inputValue(), "all");
    assert.equal(await search.inputValue(), "");
    assert.equal(await page.locator(".kanban-ticket").count(), 3);
    await button("Расписание").click();
    await schedule.getByText("Без назначенной даты").waitFor();
    await button("Список").click();
    await status.selectOption("in_progress");
    await page.getByText("Замена счётчика", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("Замена счётчика", { exact: true }).waitFor();
    await pressed("Список");
    assert.equal(await status.inputValue(), "in_progress");
    assert.equal(await page.locator("tbody tr").count(), 1);
    await page.screenshot({
      path: path.join(directory, "04-second-account.png"),
    });
    await page.evaluate(() => globalThis.chooseAccount("one"));
    await schedule.waitFor();
    await pressed("Расписание");
    assert.equal(await search.inputValue(), "Осмотр");
    assert.equal(await status.inputValue(), "new");
    assert.equal(
      await schedule.getByLabel("Дата", { exact: true }).inputValue(),
      "2030-02-14",
    );
    await schedule.getByRole("button", { name: "Все даты" }).click();
    assert.equal(
      await schedule
        .getByRole("button", { name: /Осмотр погрузочных ворот/ })
        .count(),
      2,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(directory, "05-mobile.png") });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.deepEqual(errors, []);
    t.diagnostic("Ticket evidence: " + directory);
  },
);
