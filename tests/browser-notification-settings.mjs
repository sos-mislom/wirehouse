import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Notification controls preserve mutes, show honest provider availability, and align at every supported width",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/notification-settings-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(directory, "workspace.jsx"),
      `export function useWorkspace(){return {session:{token:'fixture-layout-token',user:{id:'fixture-user',role:new URLSearchParams(location.search).get('role')||'admin'}},locale:'ru'}}`,
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';import{NotificationSettingsControls}from'../../../apps/web/src/features/dashboard/NotificationSettings.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';function App(){const[mobile,setMobile]=useState(innerWidth<=1080);useEffect(()=>{const q=matchMedia('(max-width:1080px)');const fn=()=>setMobile(q.matches);q.addEventListener('change',fn);return()=>q.removeEventListener('change',fn)},[]);return<RealtimeProvider><SidePanelPlacementProvider value={mobile?'bottom':'side'}><main style={{padding:16}}><NotificationSettingsControls/></main></SidePanelPlacementProvider></RealtimeProvider>}createRoot(document.getElementById('root')).render(<App/>);`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": "location.origin",
      },
      plugins: [
        {
          name: "fixture-workspace",
          enforce: "pre",
          resolveId(source) {
            if (source.endsWith("/app/WorkspaceContext"))
              return path.join(directory, "workspace.jsx");
          },
        },
      ],
      build: { outDir: path.join(directory, "dist") },
    });
    let settings = {
      categories: Object.fromEntries(
        ["tickets", "messages", "readings", "billing", "documents", "announcements"].map(
          (key) => [key, { push: true, email: true }],
        ),
      ),
    };
    let puts = 0;
    const root = path.join(directory, "dist");
    const server = http.createServer(async (request, response) => {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/api/notifications/preferences") {
        if (request.method === "PUT") {
          let body = "";
          for await (const chunk of request) body += chunk;
          settings = JSON.parse(body);
          puts++;
        }
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            ...settings,
            inboxRequired: true,
            channels: {
              pushAvailable: false,
              emailAvailable: false,
              emailAddressAvailable: false,
            },
          }),
        );
        return;
      }
      if (url.pathname === "/api/notifications/deliveries") {
        const items = [
          {
            id: "failed",
            type: "ticket_updated",
            channel: "push",
            status: "failed",
            errorCode: "FCM_HTTP_403",
            attempts: 1,
            createdAt: "2026-11-29T10:00:00Z",
            finishedAt: "2026-11-29T10:00:01Z",
            outcomes: [],
          },
          {
            id: "skipped",
            type: "statement_updated",
            channel: "email",
            status: "skipped",
            errorCode: "PROVIDER_UNAVAILABLE",
            attempts: 0,
            createdAt: "2026-11-29T10:00:00Z",
            finishedAt: null,
            outcomes: [],
          },
        ].filter(
          (row) =>
            !url.searchParams.get("status") ||
            row.status === url.searchParams.get("status"),
        );
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({ items, total: items.length, offset: 0, limit: 50 }),
        );
        return;
      }
      const file = path.resolve(
        root,
        "." + (url.pathname === "/" ? "/index.html" : url.pathname),
      );
      if (
        !file.startsWith(root + path.sep) ||
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile()
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.setHeader(
        "Content-Type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".woff2")
              ? "font/woff2"
              : "text/html",
      );
      response.end(fs.readFileSync(file));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 320, height: 800 },
      locale: "ru-RU",
      reducedMotion: "reduce",
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const address = `http://127.0.0.1:${server.address().port}`;
    await page.goto(address);
    const loaded = page.waitForResponse(
      (response) =>
        response.url().startsWith(address + "/api/notifications/preferences") &&
        response.request().method() === "GET" &&
        response.ok(),
    );
    await page
      .getByRole("button", { name: "Настройки уведомлений", exact: true })
      .click();
    await loaded;
    const dialog = page.getByRole("dialog", {
      name: "Настройки уведомлений",
      exact: true,
    });
    await dialog
      .getByText("Уведомления на почту пока недоступны.", { exact: true })
      .waitFor();
    assert.equal(
      await dialog
        .getByRole("checkbox", { name: "Заявки: почта", exact: true })
        .isDisabled(),
      true,
    );
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        ),
        false,
        `${width}px document overflow`,
      );
      const problems = await dialog
        .locator(".notification-preference-row")
        .evaluateAll((rows) =>
          rows.flatMap((row) => {
            const label = row.querySelector("legend").getBoundingClientRect();
            const boxes = Array.from(row.querySelectorAll(".ui-checkbox")).map(
              (element) => element.getBoundingClientRect(),
            );
            return boxes.some((box) => box.width < 44 || box.height < 44) ||
              Math.abs(boxes[0].top - boxes[1].top) > 1 ||
              label.right > boxes[0].left - 4 ||
              Math.abs(
                label.top +
                  label.height / 2 -
                  (boxes[0].top + boxes[0].height / 2),
              ) > 12
              ? [row.textContent]
              : [];
          }),
        );
      assert.deepEqual(
        problems,
        [],
        `${width}px preferences alignment/hit area`,
      );
      await page.screenshot({
        path: path.join(directory, `preferences-${width}.png`),
      });
    }
    const push = dialog.getByRole("checkbox", {
      name: "Начисления: на телефоне",
      exact: true,
    });
    await push.uncheck();
    await dialog
      .getByRole("button", { name: "Сохранить", exact: true })
      .click();
    await dialog.getByText("Настройки сохранены", { exact: true }).waitFor();
    assert.equal(puts, 1);
    assert.equal(settings.categories.billing.push, false);
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Настройки уведомлений", exact: true })
      .click();
    assert.equal(
      await page
        .getByRole("checkbox", { name: "Начисления: на телефоне", exact: true })
        .isChecked(),
      false,
    );
    await page
      .getByRole("checkbox", { name: "Начисления: на телефоне", exact: true })
      .check();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Закрыть без сохранения", exact: true })
      .click();
    assert.equal(
      settings.categories.billing.push,
      false,
      "Discarding a draft must not change saved preferences",
    );
    assert.equal(puts, 1);
    await page
      .getByRole("button", { name: "Журнал доставки", exact: true })
      .click();
    const log = page.getByRole("dialog", {
      name: "Журнал доставки",
      exact: true,
    });
    await log
      .locator(".notification-deliveries")
      .getByText("Ошибка отправки", { exact: true })
      .waitFor();
    await log
      .getByRole("combobox", { name: "Статус доставки", exact: true })
      .selectOption("failed");
    await log
      .locator(".notification-deliveries")
      .getByText("Ошибка отправки", { exact: true })
      .waitFor();
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".notification-deliveries>li").length === 1,
    );
    await page.screenshot({
      path: path.join(directory, "delivery-history-1440.png"),
    });
    await page.goto(address + "/?role=tenant");
    await page
      .getByRole("button", { name: "Настройки уведомлений", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Журнал доставки", exact: true })
        .count(),
      0,
    );
    assert.deepEqual(errors, []);
  },
);
