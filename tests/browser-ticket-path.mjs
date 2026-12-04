import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";

test(
  "Ticket timeline follows assignment, workflow and newer status events; execution actions stay together",
  { timeout: 90000 },
  async (t) => {
    const entry = "/__ticket_path_test.jsx";
    const web = await createServer({
      root: path.resolve("apps/web"),
      logLevel: "error",
      server: { host: "127.0.0.1", port: 0 },
      plugins: [
        {
          name: "ticket-path-fixture",
          resolveId(id) {
            if (id === entry) return id;
          },
          load(id) {
            if (id !== entry) return;
            return `
          import React from 'react';
          import {createRoot} from 'react-dom/client';
          import {TicketPath,ticketProgress} from '/src/features/tickets/TicketPath.tsx';
          import {TicketWorkflowView} from '/src/features/business/TicketWorkflowPanel.tsx';
          import '/src/styles.css';
          import '/src/features/tickets/workspace.css';
          import '/src/features/tickets/mobile-service.css';
          import '/src/features/tickets/ticket-conversation.css';
          const root=createRoot(document.getElementById('root'));
          window.showTicket=(status, state, options={})=>{
            const ticket={id:'ticket',status,assignedTo:'worker',createdAt:'2026-12-01T09:00:00Z',
              updatedAt:'2026-12-01T10:00:00Z',...options.ticket};
            const w={ticketId:'ticket',state,updatedAt:options.workTime??ticket.updatedAt};
            const progress=ticketProgress(ticket,w,options.history??[],'ru');
            const model={ticket,user:{id:'worker',role:'worker'},w,worker:true,resource:{data:{capabilities:{}}}};
            root.render(<main className="ticket-record ticket-record--personal ticket-record--worker">
              <TicketPath ticket={ticket} progress={progress} locale="ru"/>
              <TicketWorkflowView model={model} section="work"/>
            </main>);
          };
          window.showTicket('new','assigned');
        `;
          },
          configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
              if (req.url !== "/__timeline") return next();
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.end(
                await server.transformIndexHtml(
                  "/__timeline",
                  `<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="${entry}"></script>`,
                ),
              );
            });
          },
        },
      ],
    });
    t.after(() => web.close());
    await web.listen();
    const browser = await chromium.launch({
      channel: process.platform === "win32" ? "msedge" : undefined,
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(
      "http://127.0.0.1:" + web.httpServer.address().port + "/__timeline",
    );
    const start = page.getByRole("button", { name: "Начать работу" });
    const refuse = page.getByRole("button", { name: "Отказаться от задания" });
    await start.waitFor();
    for (const width of [320, 390, 540, 900, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const [a, b] = await Promise.all([
        start.boundingBox(),
        refuse.boundingBox(),
      ]);
      assert.ok(
        Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= 1 &&
          b.x >= a.x + a.width - 1 &&
          b.x + b.width <= width,
        "execution actions at " + width,
      );
    }
    async function step(status, state, options, index, label) {
      await page.evaluate(
        (args) => window.showTicket(...args),
        [status, state, options],
      );
      await page
        .getByRole("region", { name: "Путь заявки: " + label, exact: true })
        .locator("li[aria-current=step]:nth-child(" + (index + 1) + ")")
        .waitFor();
    }
    await step(
      "new",
      "registered",
      { ticket: { assignedTo: null } },
      0,
      "Новая",
    );
    await step("new", "assigned", {}, 1, "Назначена");
    await step(
      "new",
      "awaiting_approval",
      { ticket: { assignedTo: null } },
      1,
      "На согласовании",
    );
    await step("deferred", "refused", {}, 1, "Ожидает переназначения");
    await step("new", "in_progress", {}, 2, "В работе");
    await step("in_progress", "paused", {}, 2, "Приостановлена");
    await step("completed", "awaiting_acceptance", {}, 3, "На приёмке");
    await step("completed", "accepted", {}, 3, "Результат принят");
    await step("closed", "closed", {}, 4, "Закрыта");
    await step(
      "new",
      "assigned",
      {
        history: [
          {
            ticketId: "other",
            toStatus: "closed",
            createdAt: "2026-12-01T12:00:00Z",
          },
          {
            ticketId: "ticket",
            fromStatus: "completed",
            toStatus: "in_progress",
            createdAt: "2026-12-01T11:00:00Z",
          },
        ],
      },
      2,
      "В работе",
    );
    await step(
      "deferred",
      "paused",
      {
        history: [
          {
            ticketId: "ticket",
            fromStatus: "in_progress",
            toStatus: "deferred",
            createdAt: "2026-12-01T10:00:00Z",
          },
        ],
      },
      2,
      "Отложена",
    );
  },
);
