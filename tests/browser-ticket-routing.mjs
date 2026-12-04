import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";
import { routingFixture } from "./ticket-routing-fixture.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";
import { createFixtureAccessToken } from "./session-fixtures.mjs";

test(
  "Dispatcher classifies and routes a real ticket; scoped HTTP, history, inbox, replay and started-work locks persist",
  { timeout: 420000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = routingFixture();
    t.after(f.cleanup);
    const foreignTeam = {
      ...f.team,
      id: crypto.randomUUID(),
      propertyId: f.other.id,
    };
    f.db.data.service_teams.push(foreignTeam);
    const type = f.db.data.ticket_types.find(
      (row) => row.baseCategory === "gates_ramps",
    );
    Object.assign(type, {
      teamId: f.team.id,
      reviewerId: f.manager.id,
      fields: [
        {
          key: "location_note",
          title: "Место работ",
          type: "text",
          required: true,
          maxLength: 100,
        },
      ],
    });
    const {
      pg,
      base: api,
      secret,
      call,
    } = await startBusinessHttp(t, f, { startupTimeoutMs: 90000 });
    const before = await pg.readState(),
      route = "/api/tickets/" + f.ticket.id;
    const body = {
      dispatchTeamId: f.otherTeam.id,
      dispatchReviewerId: f.reviewer.id,
      assignedTo: f.second.id,
      updatedAt: f.ticket.updated_at,
    };
    assert.equal((await call(route, f.worker, "PUT", body)).status, 403);
    assert.equal(
      (
        await call(route, f.manager, "PUT", {
          ...body,
          dispatchTeamId: foreignTeam.id,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await call(route, f.manager, "PUT", {
          ...body,
          assignedTo: f.worker.id,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await call(route, f.manager, "PUT", {
          ...body,
          updatedAt: "2020-01-01T00:00:00Z",
        })
      ).status,
      409,
    );
    assert.deepEqual(
      (await pg.readState()).ticket_history,
      before.ticket_history,
    );
    const initialWorkflow = await call(route + "/workflow", f.manager);
    assert.equal(
      initialWorkflow.status,
      200,
      JSON.stringify(initialWorkflow.body),
    );
    assert.ok(
      initialWorkflow.body.routing?.types?.length,
      "Real workflow GET exposes scoped dispatcher options",
    );
    const dir = fs.mkdtempSync(path.resolve(".local/ticket-routing-browser-")),
      screens = path.join(dir, "screens");
    fs.mkdirSync(screens);
    const token = createFixtureAccessToken(
      { sub: f.manager.id, role: f.manager.role },
      secret,
    );
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    const contextFile = path.join(dir, "workspace.jsx");
    fs.writeFileSync(
      contextFile,
      [
        "import React,{createContext,useContext}from'react';",
        "const C=globalThis.__routingFixture??(globalThis.__routingFixture=createContext(null));",
        "const session=" +
          JSON.stringify({
            token,
            user: { id: f.manager.id, role: "manager" },
          }) +
          ";",
        "export const Provider=({children})=><C.Provider value={{session,locale:'ru'}}>{children}</C.Provider>;",
        "export const useWorkspace=()=>useContext(C);",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      [
        "import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';",
        "import{Provider,useWorkspace}from'./workspace.jsx';import{apiRequest}from'../../apps/web/src/api/client.ts';",
        "import{TicketRoutingEditor}from'../../apps/web/src/features/tickets/TicketRoutingEditor.tsx';import'../../apps/web/src/styles.css';",
        "const route=" + JSON.stringify(route) + ";",
        "function View(){const{session}=useWorkspace(),[ticket,setTicket]=useState(null),[data,setData]=useState(null),[error,setError]=useState('');",
        "const load=async()=>{const[t,w]=await Promise.all([apiRequest(route,{token:session.token}),apiRequest(route+'/workflow',{token:session.token})]);setTicket(t.item);setData(w);};",
        "useEffect(()=>{load().catch(e=>setError(e.message))},[]);",
        "return<main style={{padding:16,maxWidth:400,margin:'auto'}}>{error&&<p role='alert'>{error}</p>}{ticket&&data&&<aside className='workspace-surface ticket-work-context'><h2 style={{fontSize:18,margin:'0 0 12px'}}>Назначение заявки</h2><p>{ticket.number} · {ticket.title}</p><TicketRoutingEditor ticket={ticket} workflow={data.item} options={data.routing} onSaved={load}/></aside>}</main>}",
        "createRoot(document.getElementById('root')).render(<Provider><View/></Provider>);",
      ].join("\n"),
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
          name: "routing-fixture-context",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext"))
              return contextFile.replaceAll("\\", "/");
          },
        },
      ],
      build: { outDir: path.join(dir, "dist") },
    });
    const dist = path.join(dir, "dist"),
      server = http
        .createServer((req, res) => {
          const relative =
              new URL(req.url, "http://fixture.local").pathname.slice(1) ||
              "index.html",
            file = path.resolve(dist, relative);
          if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) {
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
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
    browser = await chromium.launch(
      process.platform === "win32" ? { channel: "msedge" } : {},
    );
    const page = await browser.newPage({
        locale: "ru-RU",
        viewport: { width: 390, height: 900 },
      }),
      errors = [],
      checks = [],
      frames = [];
    let submitted = null;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === route &&
        request.method() === "PUT"
      )
        submitted = {
          body: request.postDataJSON(),
          key: request.headers()["idempotency-key"],
        };
    });
    const check = (name, value) => {
      checks.push({ name, passed: !!value });
      assert.ok(value, name);
    };
    const capture = async (name) => {
      const file = path.join(screens, name);
      await page.screenshot({ path: file, fullPage: true });
      frames.push({
        path: file,
        sha256: crypto
          .createHash("sha256")
          .update(fs.readFileSync(file))
          .digest("hex"),
      });
    };
    try {
      await page.goto("http://127.0.0.1:" + server.address().port);
      await page
        .getByRole("combobox", { name: "Тип заявки", exact: true })
        .waitFor();
      await page
        .getByRole("combobox", { name: "Тип заявки", exact: true })
        .selectOption(type.id);
      await page.getByRole("combobox", { name: "Приоритет", exact: true }).selectOption("urgent");
      await page
        .getByRole("combobox", { name: "Служба", exact: true })
        .selectOption(f.otherTeam.id);
      check(
        "Changing team clears out-of-team assignee",
        (await page
          .getByRole("combobox", { name: "Исполнитель", exact: true })
          .inputValue()) === "",
      );
      check(
        "Only team members are selectable",
        await page
          .getByRole("combobox", { name: "Исполнитель", exact: true })
          .locator("option:not([disabled])")
          .allTextContents()
          .then(
            (names) => names.includes("Механик") && !names.includes("Электрик"),
          ),
      );
      await page
        .getByRole("combobox", { name: "Принимающий", exact: true })
        .selectOption(f.reviewer.id);
      await page
        .getByRole("combobox", { name: "Исполнитель", exact: true })
        .selectOption(f.second.id);
      await page
        .getByRole("textbox", { name: "Место работ *", exact: true })
        .fill("Северная рампа");
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        check(
          "No horizontal overflow " + width,
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await capture("ticket-routing-" + width + ".png");
      }
      const saving = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === route && r.request().method() === "PUT",
      );
      await page
        .getByRole("button", { name: "Сохранить назначение", exact: true })
        .click();
      check("Real typed PUT200", (await saving).status() === 200);
      await page
        .getByRole("status")
        .filter({ hasText: "Назначение сохранено" })
        .waitFor();
      await page.setViewportSize({ width: 390, height: 900 });
      await capture("ticket-routing-saved-390.png");
      const actual = (await call(route, f.manager)).body.item,
        workflow = (await call(route + "/workflow", f.manager)).body;
      check(
        "Actual type and fields persisted",
        actual.ticketTypeId === type.id &&
          actual.customFields.location_note === "Северная рампа",
      );
      check(
        "Exact route and assignee persisted",
        workflow.item.teamId === f.otherTeam.id &&
          workflow.item.reviewerId === f.reviewer.id &&
          actual.assignedTo === f.second.id,
      );
      const state = await pg.readState(),
        history = state.ticket_history.filter(
          (row) => row.ticket_id === f.ticket.id,
        );
      check(
        "Durable human assignment history",
        history.some(
          (row) =>
            row.type === "assignment_changed" && row.reason.includes("Механик"),
        ) &&
          history.some(
            (row) =>
              row.type === "routing_changed" &&
              row.reason.includes("Механическая служба"),
          ),
      );
      const eventIds = state.notification_events
        .filter(
          (row) =>
            row.entity_id === f.ticket.id && row.type === "ticket_updated",
        )
        .map((row) => row.id);
      check(
        "Assigned worker has persisted inbox delivery",
        state.notification_deliveries.some(
          (row) =>
            eventIds.includes(row.notification_id) &&
            row.recipient_user_id === f.second.id &&
            row.channel === "in_app",
        ),
      );
      check("Dispatcher classification persisted in the same assignment",
        actual.priority === "urgent" && history.some(event =>
          event.type === "priority_changed" && event.created_by === f.manager.id));
      assert.ok(submitted?.key);
      const replay = await call(
        route,
        f.manager,
        "PUT",
        submitted.body,
        submitted.key,
      );
      check(
        "Exact replay returns cached receipt",
        replay.status === 200 && replay.replayed === "true",
      );
      assert.deepEqual(
        (await pg.readState()).ticket_history,
        state.ticket_history,
      );
      check(
        "Worker has no dispatch catalog",
        (await call(route + "/workflow", f.second)).body.routing === null,
      );
      const terms = await call(route + "/workflow/terms", f.manager, "POST", {
        updatedAt: workflow.item.updatedAt,
        paid: false,
        amount: 0,
        accountId: null,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      });
      assert.equal(terms.status, 200, JSON.stringify(terms.body));
      const started = await call(
        route + "/workflow/decision",
        f.second,
        "POST",
        {
          updatedAt: terms.body.item.updatedAt,
          action: "start",
          reason: "",
        },
      );
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const current = (await call(route, f.manager)).body.item,
        locked = await call(route, f.manager, "PUT", {
          dispatchTeamId: f.team.id,
          dispatchReviewerId: f.manager.id,
          assignedTo: f.worker.id,
          updatedAt: current.updatedAt,
        });
      check(
        "Started work reroute denied409",
        locked.status === 409 && locked.body.code === "TICKET_ROUTE_LOCKED",
      );
      await page.reload();
      await page
        .getByRole("combobox", { name: "Тип заявки", exact: true })
        .waitFor();
      check(
        "Started route fields read-only",
        (await page
          .getByRole("combobox", { name: "Тип заявки", exact: true })
          .isDisabled()) &&
          (await page
            .getByRole("combobox", { name: "Служба", exact: true })
            .isDisabled()) &&
          (await page
            .getByRole("combobox", { name: "Принимающий", exact: true })
            .isDisabled()),
      );
      await capture("ticket-routing-started-390.png");
      check("No browser runtime errors", errors.length === 0);
      fs.writeFileSync(
        path.join(dir, "result.private.json"),
        JSON.stringify(
          {
            passed: true,
            checks,
            frames,
            errors,
            scope:
              "Isolated real PostgreSQL/HTTP and shared routing editor, valid fixture sessions; no native/prod/external delivery/fullapp/physical claim",
          },
          null,
          2,
        ) + "\n",
      );
      console.log(
        JSON.stringify({
          ticketRoutingPassed: true,
          checks: checks.length,
          frames: frames.length,
          evidenceDirectory: dir,
        }),
      );
    } catch (error) {
      await capture("failure.png").catch(() => {});
      fs.writeFileSync(
        path.join(dir, "failure.private.json"),
        JSON.stringify(
          {
            checks,
            frames,
            errors,
            error: { name: error.name, message: error.message },
            body: await page
              .locator("body")
              .innerText()
              .catch(() => ""),
          },
          null,
          2,
        ) + "\n",
      );
      throw error;
    }
  },
);
