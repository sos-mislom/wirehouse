import { saveReadingPeriod } from "../apps/api/src/domain/readings.js";
import { saveSource } from "../apps/api/src/domain/accounting.js";
import { scheduleFile } from "./maintenance-fixtures.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fixture } from "./fixtures.mjs";
import { postgresFixture } from "./postgres/helpers.mjs";
import { saveOperation } from "../apps/api/src/operations.js";
import { createFixtureAccessToken as createToken, fixtureSessionId } from "./session-fixtures.mjs";
import { createDocumentAccess } from "../apps/api/src/services/document-access.js";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
if (!process.env.TEST_POSTGRES_URL)
  throw new Error("TEST_POSTGRES_URL is required for browser tests");
fs.mkdirSync(".deploy", { recursive: true });
const webRoot = path.resolve(process.env.BROWSER_WEB_DIST || "apps/web/dist");
assert.ok(
  fs.existsSync(path.join(webRoot, "index.html")),
  "Build the web app before starting browser checks",
);
const f = fixture();
const secret = crypto.randomBytes(32).toString("hex");
async function openWorkspaceTab(page, label) {
  await page.getByRole("tablist").first().waitFor();
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const name = new RegExp(`^${escaped}(?:\\s+[\\d\\s]+)?$`);
  const direct = page.getByRole("tab", { name });
  if ((await direct.count()) === 1) {
    await direct.click();
    return;
  }
  const titled = page
    .getByRole("tab")
    .and(page.getByTitle(label, { exact: true }));
  if ((await titled.count()) === 1) {
    if ((await titled.getAttribute("aria-selected")) !== "true")
      await titled.click();
    return;
  }
  const compactBars = page.locator(".ui-workspace-tabs-mobile");
  for (const bar of await compactBars.all()) {
    if (!(await bar.locator("span[hidden]").allTextContents()).includes(label))
      continue;
    const more = bar.getByRole("button", { name: "Ещё", exact: true });
    if (await more.count()) await more.click();
    else await bar.locator(".ui-workspace-tab--more").click();
    const title = await bar.getByRole("tablist").getAttribute("aria-label");
    await page
      .getByRole("dialog", { name: title, exact: true })
      .getByRole("button", { name })
      .click();
    return;
  }
  throw new Error(
    `Workspace tab is unavailable through visible navigation: ${label}`,
  );
}
const journalSource = saveSource(f.db, f.admin, null, {
  name: "Бухгалтерия производственно-складского комплекса для проверки журнала",
  environment: "test",
  active: true,
});
for (const direction of ["inbox", "outbox"])
  for (let i = 0; i < (direction === "inbox" ? 120 : 12); i++) {
    f.db.data[`exchange_${direction}`].push({
      id: `journal-${direction}-${i}`,
      sourceId: journalSource.id,
      messageId: `journal-${direction}-${String(i).padStart(3, "0")}`,
      kind: "accounts",
      payloadHash: "browser-hash",
      payload: {},
      status: "failed",
      attempts: 1,
      error:
        "Ошибка тестового обмена: договор с указанным внешним идентификатором не сопоставлен",
      result: null,
      correlationId: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      nextAttemptAt: null,
    });
  }
const browserTicket = f.db.createTicket({
  unitId: f.unit.id,
  tenantId: f.tenant.id,
  leaseId: f.lease.id,
  createdBy: f.admin.id,
  assignedTo: f.worker.id,
  title: "Проверка переписки арендатора",
  description: "Проверить переход между списком и перепиской",
  category: "maintenance",
  priority: "medium",
});
saveOperation(f.db, f.admin, "meters", null, {
  name: "Счётчик исполнителя",
  propertyId: f.property.id,
  unitId: f.unit.id,
  scope: "individual",
  resource: "water",
  tariff: 1,
  initialValue: 10,
  responsibleId: f.worker.id,
});
const period = new Date().toISOString().slice(0, 7);
f.db.updateLease(f.lease.id, {
  endDate: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
});
f.db.createBillingInvoice({
  leaseId: f.lease.id,
  period,
  rentAmount: 1000,
  variableAmount: 50,
  dueDate: `${period}-01`,
});
saveReadingPeriod(f.db, f.admin, {
  propertyId: f.property.id,
  name: "Период для проверки",
  startsOn: period + "-01",
  endsOn: new Date().toISOString().slice(0, 10),
  photoRequired: false,
  thresholdPercent: 50,
});
const pg = await postgresFixture(f.db.data);
// A private launcher can put the API next to a disposable remote PostgreSQL;
// Chromium still drives the same real HTTP endpoints through loopback.
const child = spawn(
  process.env.BROWSER_API_LAUNCHER ? "python" : process.execPath,
  process.env.BROWSER_API_LAUNCHER
    ? [process.env.BROWSER_API_LAUNCHER]
    : ["--import", "./tests/bot-fetch-fixture.mjs", "apps/api/src/index.js"],
  {
    env: {
      ...process.env,
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      DATABASE_URL: pg.url,
      POSTGRES_URL: "",
      REDIS_URL: "",
      JWT_ACCESS_SECRET: secret,
      NOTIFICATION_CHANNELS: "in_app",
      // Only the owned local fixture advertises a configured messenger. Its
      // existing test preload intercepts all Telegram/VK provider requests.
      ...(!process.env.BROWSER_API_LAUNCHER ? {
        TEST_BOT_OUTBOX: f.dir + "/bot-provider-outbox.jsonl",
        TELEGRAM_BOT_TOKEN: "",
        VK_GROUP_TOKEN: "fake-vk-browser-fixture",
        VK_GROUP_ID: "123",
        VK_WEBHOOK_SECRET: "fake-vk-browser-webhook",
      } : {}),
      WAREHOUSE_DOCUMENTS_PATH: f.dir + "/documents",
      WAREHOUSE_TICKET_ATTACHMENTS_PATH: f.dir + "/tickets",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let apiLogs = "";
child.stdout.on("data", (d) => {
  apiLogs = (apiLogs + d).slice(-512000);
});
child.stderr.on("data", (d) => (apiLogs += d));
const server = http.createServer((req, res) => {
  let file = path.join(webRoot, new URL(req.url, "http://localhost").pathname);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
    file = path.join(webRoot, "index.html");
  res.setHeader(
    "Content-Type",
    file.endsWith(".js")
      ? "application/javascript"
      : file.endsWith(".css")
        ? "text/css"
        : file.endsWith(".woff2")
          ? "font/woff2"
          : "text/html",
  );
  res.end(fs.readFileSync(file));
});
let browser;
const capture = async (page, options) => {
  if (!process.env.SKIP_SCREENSHOTS) await page.screenshot(options);
};
try {
  server.listen(5173, "127.0.0.1");
  await once(server, "listening");
  const startup = performance.now();
  let healthStatus = null, healthError = null, healthAttempts = 0;
  for (let ready = false; !ready;) {
    if (
      child.exitCode !== null ||
      child.signalCode !== null ||
      performance.now() - startup > 90_000
    )
      throw Error("Browser API fixture startup failed: " + JSON.stringify({
        pid: child.pid, exitCode: child.exitCode, signalCode: child.signalCode,
        elapsedMs: Math.round(performance.now() - startup), healthAttempts, healthStatus, healthError,
      }));
    healthAttempts++;
    ready = await fetch("http://127.0.0.1:3001/health", {
      signal: AbortSignal.timeout(1500),
    }).then((response) => {
      healthStatus = response.status;
      healthError = null;
      return response.ok;
    }).catch((error) => {
      healthError = error.cause?.code ?? error.code ?? error.name;
      return false;
    });
    if (!ready) await new Promise((r) => setTimeout(r, 100));
  }
  console.info("Browser fixture API health passed:", JSON.stringify({
    elapsedMs: Math.round(performance.now() - startup), healthAttempts, healthStatus,
  }));
  browser = await chromium.launch({ headless: true });
  const watchPage = (opened) => {
    const safePath = (url) => new URL(url).pathname.replace(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, ":id",
    );
    opened.on("requestfailed", (request) => {
      if (new URL(request.url()).origin !== "http://127.0.0.1:3001") return;
      console.info("Browser fixture request failed:", request.method(),
        safePath(request.url()), request.failure()?.errorText);
    });
    opened.on("response", (response) => {
      if (
        new URL(response.url()).origin === "http://127.0.0.1:3001" &&
        /^\/api(?:\/v1)?\/(?:auth\/me|dashboard\/overview|tickets)$/.test(
          new URL(response.url()).pathname,
        )
      )
        console.info("Browser fixture bootstrap response:",
          safePath(response.url()), response.status(),
          Math.round(response.request().timing().responseStart), "ms");
    });
  };
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  watchPage(page);
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    window.__realtimeSockets = [];
    window.WebSocket = class extends NativeWebSocket {
      constructor(...args) {
        super(...args);
        if (String(args[0]).includes("/api/realtime")) {
          window.__realtimeSockets.push(this);
          this.addEventListener("message", (event) => {
            if (JSON.parse(event.data).type === "ready") this.__ready = true;
          });
        }
      }
    };
  });
  async function navigateManager(label) {
    const menu = page.getByRole("button", { name: "Ещё разделы", exact: true });
    if (await menu.isVisible()) await menu.click();
    // Section list only: the account card in the sidebar is also "Профиль".
    const nav = page.locator("#workspace-navigation").locator(".mvp-nav-button");
    const button = nav.filter({ visible: true }).and(page.getByRole("button", {
      name: new RegExp("^" + label + "(?: |$)"),
    }));
    assert.equal(
      await button.isVisible(),
      true,
      `Navigation ${label} is available without another disclosure`,
    );
    await button.click();
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const loginPage = await browser.newPage({
    viewport: { width: 320, height: 844 },
  });
  watchPage(loginPage);
  await loginPage.route("**/api/auth/tenant/onboarding", (route) =>
    route.fulfill({
      json: {
        channels: [
          {
            id: "telegram",
            label: "Telegram",
            url: "https://t.me/warehousecontourbot",
            enabled: true,
          },
          {
            id: "vk",
            label: "VK",
            url: "https://vk.me/warehouse_contour",
            enabled: true,
          },
          {
            id: "whatsapp",
            label: "WhatsApp",
            url: "https://example.com",
            enabled: true,
          },
        ],
      },
    }),
  );
  await loginPage.goto("http://127.0.0.1:5173");
  await loginPage
    .getByRole("tab", { name: "Арендатор", exact: true })
    .click();
  assert.equal(
    await loginPage
      .getByRole("tab", { name: "Арендатор", exact: true })
      .getAttribute("aria-selected"),
    "true",
  );
  assert.equal(
    await loginPage.locator(".tenant-channel").count(),
    0,
    "Returning users do not see setup instructions",
  );
  await loginPage.locator("input[name=phone]").fill("+79990000101");
  await capture(loginPage, {
    path: ".deploy/phone-login-mobile.png",
    fullPage: true,
  });
  await loginPage
    .getByRole("button", { name: "Подключить мессенджер", exact: true })
    .click();
  assert.equal(await loginPage.locator(".tenant-channel svg").count(), 2);
  assert.equal(
    await loginPage.getByText("WhatsApp", { exact: true }).count(),
    0,
  );
  assert.ok(
    await loginPage
      .locator(".tenant-channel")
      .evaluateAll((buttons) =>
        buttons.every((button) => button.scrollWidth <= button.clientWidth + 1),
      ),
    "Messenger labels are not clipped",
  );
  assert.equal(
    await loginPage
      .getByRole("link", { name: "Открыть Telegram" })
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(34, 158, 217)",
  );
  assert.equal(
    await loginPage
      .getByRole("link", { name: "Открыть VK" })
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(0, 119, 255)",
  );
  assert.ok(
    await loginPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
  );
  await capture(loginPage, {
    path: ".deploy/messenger-login-mobile.png",
    fullPage: true,
  });
  await loginPage
    .getByRole("button", { name: "← Ко входу", exact: true })
    .click();
  assert.equal(
    await loginPage.locator("input[name=phone]").inputValue(),
    "+79990000101",
  );
  await page.addInitScript(
    (token) => localStorage.setItem("warehouse-platform-token", token),
    createToken({ sub: f.admin.id, role: "admin" }, secret),
  );
  await page.goto("http://127.0.0.1:5173");
  await page.getByRole("heading", { name: "Главная", exact: true }).waitFor();
  await navigateManager("Сроки и работы");
  await page
    .getByRole("heading", { name: "Сроки и работы", exact: true })
    .waitFor();
  await page.getByLabel("Период", { exact: true }).selectOption("90");
  // Renewal opens in a side panel from the compact agenda row.
  await page.getByRole("button", { name: /^Продление: / }).first().click();
  await page.getByLabel("Следующий шаг", { exact: true }).first().waitFor();
  await page
    .getByLabel("Следующий шаг", { exact: true })
    .first()
    .selectOption("contacted");
  await page
    .getByLabel("Заметка по продлению", { exact: true })
    .first()
    .fill("Обсудить срок до конца недели");
  await page
    .getByRole("button", { name: "Сохранить решение", exact: true })
    .first()
    .click();
  await page.getByText("Решение сохранено", { exact: true }).waitFor();
  await page.reload();
  const renewal = page.getByRole("button", { name: /^Продление: / }).first();
  await renewal.waitFor();
  assert.match(await renewal.innerText(), /Обсуждаем условия/);
  const calendar = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Скачать календарь", exact: true })
    .click();
  assert.equal((await calendar).suggestedFilename(), "wirehouse-agenda.ics");
  await page.setViewportSize({ width: 320, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Agenda fits mobile",
  );
  await capture(page, { path: ".deploy/agenda-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Арендаторы");
  await page
    .getByRole("heading", { name: "Арендаторы", exact: true })
    .waitFor();
  await navigateManager("Договоры");
  await page.getByRole("heading", { name: "Договоры", exact: true }).waitFor();
  await page.goBack();
  await page
    .getByRole("heading", { name: "Арендаторы", exact: true })
    .waitFor();
  await page.locator(".mvp-table tbody tr").first().click();
  await page
    .getByRole("heading", { name: f.tenant.name, exact: true })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  await page
    .getByRole("heading", { name: "Сохранить изменения", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await page
    .getByRole("heading", { name: f.tenant.name, exact: true })
    .first()
    .waitFor();
  await navigateManager("Помещения");
  await page
    .locator(".workspace-context-row select")
    .selectOption(f.property.id);
  await page.getByRole("tab", { name: "Планы", exact: true }).click();
  await page.locator(".plan-selection-toolbar select:not(:disabled)").waitFor();
  await page.getByRole("button", { name: "Новый план", exact: true }).click();
  const dxf = [
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    "0",
    "LINE",
    "8",
    "Walls",
    "10",
    "0",
    "20",
    "0",
    "11",
    "100",
    "21",
    "100",
    "0",
    "ENDSEC",
    "0",
    "EOF",
  ].join("\n");
  await page
    .locator('input[type="file"][aria-label="Импорт DXF / изображения"]')
    .setInputFiles({
      name: "floor.dxf",
      mimeType: "application/dxf",
      buffer: Buffer.from(dxf),
    });
  await page.getByText(/Импортировано 1 элементов/).waitFor();
  await page
    .getByRole("button", { name: "Нарисовать контур", exact: true })
    .click();
  for (const position of [
    { x: 100, y: 100 },
    { x: 300, y: 100 },
    { x: 300, y: 300 },
  ])
    await page.locator(".plan-canvas").click({ position });
  await page.getByRole("button", { name: "Замкнуть", exact: true }).click();
  const drawingLayer = page.getByRole("combobox", { name: "Слой элемента" });
  await drawingLayer.waitFor({ state: "visible" });
  const offeredLayers = await drawingLayer.locator("option").allTextContents();
  for (const layer of ["Проект и оси", "Технический план", "Кадастровое деление", "Пожарные зоны", "Номера помещений", "Функциональные помещения", "Walls"])
    assert.ok(offeredLayers.includes(layer), `Missing editor layer ${layer}: ${offeredLayers.join(", ")}`);
  await drawingLayer.selectOption("Пожарные зоны");
  await page
    .getByLabel("Помещение на плане", { exact: true })
    .selectOption(f.unit.id);
  await page
    .getByRole("button", { name: "Сохранить план", exact: true })
    .click();
  await page.getByText("План сохранён", { exact: true }).waitFor();
  await capture(page, {
    path: ".deploy/plan-editor-desktop.png",
    fullPage: true,
  });
  await page.reload();
  await page.getByRole("tab", { name: "Планы", exact: true }).click();
  await page
    .getByLabel("Выбор плана", { exact: true })
    .selectOption({ label: "Генплан · Новый план" });
  await page.locator(".plan-canvas polygon").waitFor();
  await page.getByRole("tab", { name: /^Слои/ }).click();
  const fire = page.getByRole("checkbox", { name: "Пожарные зоны", exact: true });
  const walls = page.getByRole("checkbox", { name: "Walls", exact: true });
  await fire.uncheck();
  assert.equal(await page.locator(".plan-canvas polygon").count(), 0);
  assert.ok(await page.locator(".plan-canvas polyline").count() > 0);
  await walls.uncheck();
  await fire.check();
  assert.equal(await page.locator(".plan-canvas polyline").count(), 0);
  await page.locator(".plan-canvas polygon").waitFor();
  await capture(page, { path: ".deploy/plan-discipline-layers.png" });
  await walls.check();
  await page.setViewportSize({ width: 320, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Plan editor fits mobile",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Эксплуатация");
  await page
    .getByRole("heading", { name: "Эксплуатация", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Добавить: Оборудование", exact: true })
    .click();
  await page
    .getByLabel("Название *", { exact: true })
    .fill("Тестовая вентиляция");
  await page.getByLabel(/^Объект \*/).selectOption(f.property.id);
  await page
    .getByRole("combobox", { name: "Место установки", exact: true })
    .selectOption("unit:" + f.unit.id);
  assert.equal(
    await page.getByRole("combobox", { name: "Место установки", exact: true }).inputValue(),
    "unit:" + f.unit.id,
  );
  await page
    .getByLabel("Тип оборудования *", { exact: true })
    .fill("Вентиляция");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.getByText("Тестовая вентиляция", { exact: true }).waitFor();
  const equipmentRow = page.getByRole("row").filter({ hasText: "Тестовая вентиляция" });
  await equipmentRow.getByText(f.property.name, { exact: true }).waitFor();
  await equipmentRow.getByText("Помещение " + f.unit.number, { exact: true }).waitFor();
  await page
    .getByRole("tablist", { name: "Разделы эксплуатации", exact: true })
    .getByRole("tab", { name: "ППР", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Добавить: ППР", exact: true })
    .click();
  await page.getByLabel("Название *", { exact: true }).fill("Тестовое ППР");
  await page.getByLabel(/^Объект \*/).selectOption(f.property.id);
  await page.getByLabel(/^Помещение \*/).selectOption(f.unit.id);
  await page
    .getByLabel("Чек-лист: один пункт на строку *", { exact: true })
    .fill("Осмотр\nПроверка");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page.getByText("Тестовое ППР", { exact: true }).waitFor();
  await page
    .getByRole("tablist", { name: "ППР: представление", exact: true })
    .getByRole("tab", { name: "Импорт", exact: true })
    .click();
  const schedule = scheduleFile(f);
  await page.getByLabel("Файл графика ППР", { exact: true }).setInputFiles({
    name: schedule.fileName,
    mimeType: "text/csv",
    buffer: Buffer.from(schedule.contentBase64, "base64"),
  });
  await page
    .getByRole("button", { name: "Проверить файл", exact: true })
    .click();
  await page
    .getByText("Строк: 1. Готово: 1. Уже загружено: 0. Ошибок: 0.", {
      exact: true,
    })
    .waitFor();
  await capture(page, {
    path: ".deploy/maintenance-import-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "PPR import fits mobile",
  );
  await capture(page, {
    path: ".deploy/maintenance-import-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Загрузить графики (1)", exact: true })
    .click();
  await page
    .getByText("Загружено графиков: 1. Уже существовали: 0.", { exact: true })
    .waitFor();
  await page.getByRole("tab", { name: "Графики", exact: true }).click();
  await page.getByText("Проверка фильтра", { exact: true }).waitFor();
  await page
    .getByRole("tablist", { name: "ППР: представление", exact: true })
    .locator("..")
    .getByRole("button", { name: "Ещё", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "ППР: представление", exact: true })
    .getByRole("button", { name: "Импорт", exact: true })
    .click();
  await page.getByRole("tab", { name: "Ещё: Импорт", exact: true }).waitFor();
  await page.getByLabel("Файл графика ППР", { exact: true }).setInputFiles({
    name: schedule.fileName,
    mimeType: "text/csv",
    buffer: Buffer.from(schedule.contentBase64, "base64"),
  });
  await page
    .getByRole("button", { name: "Проверить файл", exact: true })
    .click();
  await page
    .getByText("Строк: 1. Готово: 0. Уже загружено: 1. Ошибок: 0.", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Загрузить графики (0)", exact: true })
      .isDisabled(),
    true,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("tablist", { name: "Разделы эксплуатации", exact: true })
    .getByRole("tab", { name: "Услуги", exact: true })
    .click();
  await page.getByRole("tab", { name: "Материалы", exact: true }).click();
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await page.getByLabel(/^Название/).fill("Кабель ВВГ");
  await page.getByLabel(/^Объект/).selectOption(f.property.id);
  await page.getByLabel(/^Единица измерения/).fill("м");
  await page.getByLabel(/^Цена без НДС/).fill("125.50");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await page
    .getByRole("row")
    .getByText("Кабель ВВГ", { exact: true })
    .waitFor();
  await page.getByRole("tab", { name: "Сметы и акты", exact: true }).click();
  await page.getByRole("button", { name: "Новая смета", exact: true }).click();
  await page.getByLabel(/^Название/).fill("Проверка тарификации");
  await page.getByLabel(/^Объект/).selectOption(f.property.id);
  await page.getByLabel(/^Заявка/).selectOption(browserTicket.id);
  const estimateTicketId = await page.getByLabel(/^Заявка/).inputValue();
  await page.getByLabel(/^Наименование/).fill("Проверка оборудования");
  await page.getByLabel(/^Количество/).fill("2");
  await page.getByLabel(/^Цена, ₽/).fill("100");
  await page
    .getByRole("button", { name: "Сохранить черновик", exact: true })
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: "Проверка тарификации" })
    .click();
  await page
    .getByRole("button", { name: "На согласование", exact: true })
    .click();
  await page.getByRole("button", { name: "Утвердить", exact: true }).click();
  assert.equal(
    await page
      .getByRole("button", { name: "Выпустить акт", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByText(
      "Акт станет доступен после приемки результата и завершения обязательного чек-листа.",
      { exact: true },
    )
    .waitFor();
  await capture(page, {
    path: ".deploy/estimate-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Estimate fits mobile",
  );
  await capture(page, {
    path: ".deploy/estimate-mobile.png",
    fullPage: true,
  });
  const authorization = {
    Authorization: `Bearer ${createToken({ sub: f.admin.id, role: "admin" }, secret)}`,
  };
  const ticketResponse = await page.request.get(
    "http://127.0.0.1:3001/api/tickets",
    { headers: authorization },
  );
  const estimateTicket = (await ticketResponse.json()).items.find(
    (t) => t.id === estimateTicketId,
  );
  for (const item of estimateTicket.checklistItems) {
    const response = await page.request.put(
      `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/checklist/${item.id}`,
      {
        headers: authorization,
        data: { completed: true },
      },
    );
    assert.equal(response.status(), 200);
  }
  const sourceResponse = await page.request.post(
    "http://127.0.0.1:3001/api/accounting/sources",
    {
      headers: authorization,
      data: {
        name: "Учет для проверки",
        environment: "production",
        active: true,
      },
    },
  );
  assert.equal(sourceResponse.status(), 200);
  const source = (await sourceResponse.json()).item;
  const contextTicket = (
    await (
      await page.request.get("http://127.0.0.1:3001/api/tickets", {
        headers: authorization,
      })
    ).json()
  ).items.find((t) => t.id === estimateTicketId);
  if (!contextTicket.leaseId) {
    const linked = await page.request.put(
      `http://127.0.0.1:3001/api/tickets/${estimateTicketId}`,
      { headers: authorization, data: { leaseId: f.lease.id } },
    );
    assert.equal(linked.status(), 200);
  }
  const accountResponse = await page.request.post(
    "http://127.0.0.1:3001/api/accounting/accounts",
    {
      headers: authorization,
      data: {
        sourceId: source.id,
        leaseId: f.lease.id,
        externalId: "browser-account",
        number: "001",
        status: "active",
        validFrom: f.lease.start_date,
        validTo: null,
      },
    },
  );
  assert.equal(accountResponse.status(), 200);
  const account = (await accountResponse.json()).item;
  let workflow = (
    await (
      await page.request.get(
        `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/workflow`,
        { headers: authorization },
      )
    ).json()
  ).item;
  const terms = await page.request.post(
    `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/workflow/terms`,
    {
      headers: authorization,
      data: {
        updatedAt: workflow.updatedAt,
        paid: true,
        amount: 200,
        accountId: account.id,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      },
    },
  );
  assert.equal(terms.status(), 200);
  workflow = (await terms.json()).item;
  const agreement = await page.request.post(
    `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/workflow/decision`,
    {
      headers: authorization,
      data: { updatedAt: workflow.updatedAt, action: "approve", reason: "" },
    },
  );
  assert.equal(agreement.status(), 200);
  const started = await page.request.put(
    `http://127.0.0.1:3001/api/tickets/${estimateTicketId}`,
    { headers: authorization, data: { status: "in_progress" } },
  );
  assert.equal(started.status(), 200);
  const completed = await page.request.put(
    `http://127.0.0.1:3001/api/tickets/${estimateTicketId}`,
    {
      headers: authorization,
      data: { status: "completed" },
    },
  );
  assert.equal(completed.status(), 200);
  workflow = (
    await (
      await page.request.get(
        `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/workflow`,
        { headers: authorization },
      )
    ).json()
  ).item;
  const accepted = await page.request.post(
    `http://127.0.0.1:3001/api/tickets/${estimateTicketId}/workflow/decision`,
    {
      headers: authorization,
      data: { updatedAt: workflow.updatedAt, action: "accept", reason: "" },
    },
  );
  assert.equal(accepted.status(), 200);
  await page
    .getByRole("button", { name: "Выпустить акт", exact: true })
    .click();
  await page.getByRole("button", { name: /^Открыть АКТ-/ }).click();
  await page.locator("#service-act").waitFor();
  await page.emulateMedia({ media: "print" });
  assert.equal(
    await page
      .locator("#service-act table")
      .evaluate((el) => getComputedStyle(el).display),
    "table",
  );
  assert.equal(
    await page
      .locator("#service-act thead")
      .evaluate((el) => getComputedStyle(el).position),
    "static",
  );
  await page.pdf({ path: ".deploy/service-act.pdf", preferCSSPageSize: true });
  await page.emulateMedia({ media: "screen" });
  await page
    .getByRole("dialog", { name: /^Акт №/ })
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Проверка тарификации", exact: true })
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Заявки");
  await page.locator(".kanban-ticket").first().waitFor();
  // The status picker opens on request instead of sitting on every card.
  await page
    .locator(".kanban-ticket")
    .first()
    .getByRole("button", { name: /^Сменить статус / })
    .click();
  await page
    .locator(".kanban-ticket select")
    .first()
    .selectOption("in_progress");
  await page.waitForTimeout(250);
  await capture(page, { path: ".deploy/kanban-desktop.png", fullPage: true });
  await navigateManager("Пользователи");
  await page.getByRole("heading", { name: "Пользователи и доступ" }).waitFor();
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Электрик", { exact: true }) })
    .click();
  // The user panel opens straight in the edit form.
  await page
    .getByRole("dialog", { name: "Электрик", exact: true })
    .getByLabel("Имя *", { exact: true })
    .waitFor();
  await page.getByLabel("Имя *", { exact: true }).fill("Электрик обновлён");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  // Saving closes the panel and the table shows the new name.
  await page.getByText("Изменения сохранены", { exact: true }).waitFor();
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Электрик обновлён", { exact: true }) })
    .waitFor();
  await page
    .getByRole("row")
    .filter({ has: page.getByText("Иван", { exact: true }) })
    .click();
  const tenantCard = page.getByRole("dialog", { name: "Иван", exact: true });
  const invitedTenant = f.db.getTenantPortalUser(f.tenant.id);
  const invitationResponse = page.waitForResponse((response) =>
    /\/api(?:\/v1)?\/integrations\/link-code$/.test(new URL(response.url()).pathname) &&
    response.request().method() === "POST",
  );
  await tenantCard.getByRole("button", { name: "Создать ссылку VK", exact: true }).click();
  const invitationHttp = await invitationResponse;
  assert.equal(invitationHttp.status(), 200);
  assert.equal(invitationHttp.request().postDataJSON().userId, invitedTenant.id);
  const invitation = await invitationHttp.json();
  assert.equal(invitation.channel, "vk");
  const invitationUrl = new URL(invitation.url);
  assert.equal(invitationUrl.origin + invitationUrl.pathname, "https://vk.me/club123");
  assert.ok(/^wh_[A-F0-9]{24}$/.test(invitationUrl.searchParams.get("ref")));
  assert.equal(invitationUrl.searchParams.get("ref_source"), "wirehouse");
  assert.ok(invitationUrl.searchParams.get("ref") === "wh_" + invitation.code);
  assert.equal(invitation.url.includes(invitedTenant.id), false);
  assert.equal(invitation.url.includes(invitedTenant.phone), false);
  assert.ok(Date.parse(invitation.expiresAt) > Date.now());
  await tenantCard.getByRole("button", { name: "Скопировать ссылку", exact: true }).waitFor();
  assert.equal(await tenantCard.locator(".bot-link-result code").count(), 0);
  const invitations = (await pg.readState()).bot_link_codes.filter(
    (entry) => entry.userId === invitedTenant.id && entry.channel === "vk",
  );
  assert.equal(invitations.length, 1);
  assert.equal(JSON.stringify(invitations).includes(invitation.code), false);
  if (!process.env.BROWSER_API_LAUNCHER)
    assert.equal(fs.existsSync(f.dir + "/bot-provider-outbox.jsonl"), false,
      "Creating an invitation must not contact or message a provider");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, { path: ".deploy/users-mobile.png", fullPage: true });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "No horizontal page overflow on mobile",
  );
  await page
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  await page.getByRole("button", { name: "Ещё разделы", exact: true }).click();
  assert.equal(
    await page
      .locator(".mobile-primary-nav")
      .getByRole("button", { name: "Закрыть меню", exact: true })
      .getAttribute("aria-expanded"),
    "true",
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .getByRole("button", { name: "Ещё разделы", exact: true })
      .getAttribute("aria-expanded"),
    "false",
  );
  await page.getByRole("button", { name: "Ещё разделы", exact: true }).click();
  await navigateManager("Платежи");
  await page.getByRole("heading", { name: "Платежи", exact: true }).waitFor();
  await capture(page, { path: ".deploy/billing-mobile.png", fullPage: true });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Billing fits mobile",
  );
  for (const width of [320, 360, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    for (const section of [
      "Главная",
      "Сроки и работы",
      "Арендаторы",
      "Договоры",
      "Помещения",
      "Эксплуатация",
      "Платежи",
      "Пользователи",
      "Объекты",
      "Чат",
      "Уведомления",
      "Импорт / экспорт",
      "Профиль",
    ]) {
      await page.getByRole("button", { name: "Ещё разделы", exact: true }).click();
      await navigateManager(section);
      await page.waitForTimeout(100);
      assert.equal(
        await page
          .getByRole("button", { name: "Ещё разделы", exact: true })
          .getAttribute("aria-expanded"),
        "false",
      );
      const overflow = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
        offenders: Array.from(document.querySelectorAll("main *"))
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && (r.right > innerWidth + 2 || r.left < -2);
          })
          .slice(0, 8)
          .map((e) => e.className),
      }));
      assert.ok(
        overflow.scroll <= width + 2,
        `${section} at ${width}px: ${JSON.stringify(overflow)}`,
      );
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const quickNav = page.getByRole("navigation", { name: "Быстрые переходы" });
  await quickNav.getByRole("button", { name: "Главная", exact: true }).click();
  await page.getByRole("heading", { name: "Главная", exact: true }).waitFor();
  assert.equal(
    await quickNav
      .getByRole("button", { name: "Главная", exact: true })
      .getAttribute("aria-current"),
    "page",
  );
  assert.equal(
    await page.locator(".workspace-extra-nav").getAttribute("open"),
    null,
  );
  assert.equal(await page.locator(".dashboard-page .mvp-metric").count(), 0);
  assert.equal(
    await page.locator(".dashboard-page .billing-forecast-view").count(),
    0,
  );
  await quickNav.getByRole("button", { name: "Платежи", exact: true }).click();
  await openWorkspaceTab(page, "План доходов");
  const forecast = page.locator(".billing-forecast-view");
  await forecast.locator(".billing-summary").waitFor();
  assert.equal(await forecast.locator(".billing-forecast-month").count(), 3);
  await quickNav.getByRole("button", { name: "Главная", exact: true }).click();
  await page.getByRole("heading", { name: "Главная", exact: true }).waitFor();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await quickNav.getByRole("button", { name: /^(?:\d+\+?\s*)?Заявки$/ }).click();
  await page.getByRole("heading", { name: "Заявки", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => scrollY),
    0,
    "A new section opens from its heading",
  );
  const view = page.getByRole("group", { name: "Вид заявок" });
  await view.getByRole("button", { name: "Канбан", exact: true }).click();
  assert.equal(
    await view
      .getByRole("button", { name: "Канбан", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await quickNav.getByRole("button", { name: /^(?:\d+\+?\s*)?Чат$/ }).click();
  await page.getByRole("button", { name: "К списку чатов" }).click();
  assert.equal(await page.locator(".chat-thread-pane").isVisible(), true);
  assert.equal(
    await page.locator(".chat-conversation-pane").isVisible(),
    false,
  );
  await page.locator(".mvp-thread").first().click();
  assert.equal(await page.locator(".chat-conversation-pane").isVisible(), true);
  await page.getByRole("button", { name: "Ещё разделы", exact: true }).click();
  assert.equal(await page.locator(".mvp-main").getAttribute("inert"), "");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForFunction(
    () => !document.querySelector(".mvp-main").hasAttribute("inert"),
  );
  assert.equal(await page.locator("#workspace-navigation").isVisible(), true);
  assert.equal(await quickNav.isVisible(), false);

  await page.setViewportSize({ width: 1100, height: 900 });
  await navigateManager("Помещения");
  await page.getByRole("heading", { name: "Помещения", exact: true }).waitFor();
  await page.getByRole("tab", { name: "Структура", exact: true }).click();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    "Unit filters and expanded structure fit a narrow desktop",
  );

  // A tenant must reach its workspace without a finance object or staff-only access.
  const tenant = f.db.data.users.find((u) => u.tenant_id === f.tenant.id);
  const tenantPage = await browser.newPage();
  watchPage(tenantPage);
  tenantPage.on("pageerror", (e) => errors.push(e.message));
  await tenantPage.addInitScript(
    (token) => localStorage.setItem("warehouse-platform-token", token),
    createToken({ sub: tenant.id, role: "tenant" }, secret),
  );
  await tenantPage.goto("http://127.0.0.1:5173");
  await tenantPage.locator(".personal-rental").waitFor();
  await tenantPage.getByRole("tab", { name: "Услуги", exact: true }).click();
  await tenantPage
    .getByRole("heading", { name: "Объявления", exact: true })
    .waitFor();
  await tenantPage.setViewportSize({ width: 320, height: 844 });
  assert.ok(
    await tenantPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Tenant fits 320px",
  );
  await tenantPage
    .getByRole("button", { name: "Профиль", exact: true })
    .click();
  await tenantPage.keyboard.press("Escape");
  const workerPage = await browser.newPage({
    viewport: { width: 320, height: 844 },
  });
  watchPage(workerPage);
  workerPage.on("pageerror", (e) => errors.push(e.message));
  await workerPage.addInitScript(
    (token) => localStorage.setItem("warehouse-platform-token", token),
    createToken({ sub: f.worker.id, role: "worker" }, secret),
  );
  await workerPage.goto("http://127.0.0.1:5173");
  await workerPage
    .getByRole("button", { name: "Профиль", exact: true })
    .waitFor();
  await workerPage
    .getByRole("navigation", { name: "Разделы сотрудника", exact: true })
    .getByRole("button", { name: "Показания", exact: true })
    .click();
  await workerPage
    .getByRole("button", { name: "Прикрепить показания", exact: true })
    .click();
  await workerPage
    .getByRole("combobox", { name: "Прибор", exact: true })
    .selectOption({ label: "Счётчик исполнителя · 101" });
  await workerPage.getByLabel("Месяц показания", { exact: true }).fill(period);
  await workerPage.getByLabel("Новое показание", { exact: true }).fill("12");
  await workerPage
    .getByRole("button", { name: "Отправить на проверку", exact: true })
    .click();
  await workerPage
    .getByText("Показание отправлено на проверку", { exact: true })
    .waitFor();
  assert.ok(
    await workerPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
    "Worker fits 320px",
  );
  // Compact data composition and business functions share the actual working screens.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Платежи");
  const billingTabs = page.getByRole("tablist", {
    name: "Разделы платежей",
    exact: true,
  });
  await billingTabs.getByRole("tab", { name: /^Счета(?:\s|$)/ }).click();
  assert.equal(
    await billingTabs
      .getByRole("tab", { name: /^Сверка(?:\s|$)/ })
      .getAttribute("aria-selected"),
    "false",
  );
  const invoiceTableTop = await page
    .locator('.data-register[aria-label="Счета арендаторов"]')
    .evaluate((e) => e.getBoundingClientRect().top);
  assert.ok(
    invoiceTableTop < 500,
    "Invoices are visible above the fold on desktop",
  );
  await page.getByRole("tab", { name: "Лицевые счета", exact: true }).click();
  await page
    .getByRole("region", { name: "Лицевые счета", exact: true })
    .getByText("001", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Вид таблицы: Лицевые счета", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Плотность", exact: true })
    .selectOption("comfortable");
  assert.equal(
    await page
      .locator('.data-register--comfortable[aria-label="Лицевые счета"]')
      .count(),
    1,
  );
  await page.getByRole("checkbox", { name: "Договор", exact: true }).uncheck();
  assert.equal(
    await page
      .getByRole("columnheader", { name: "Договор", exact: true })
      .count(),
    0,
  );
  await page
    .getByRole("row")
    .filter({ has: page.getByText("001", { exact: true }) })
    .press("Enter");
  await page.getByRole("heading", { name: /^ЛС 001/ }).waitFor();
  await capture(page, {
    path: ".deploy/business-desktop-accounts.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  await page.getByRole("tab", { name: "Журнал обмена", exact: true }).click();
  const journal = page.getByRole("region", { name: "Сообщения", exact: true });
  const journalSearch = journal.getByRole("searchbox", {
    name: "Поиск: Сообщения",
    exact: true,
  });
  await journalSearch.fill("journal-");
  await journal
    .getByRole("status")
    .filter({ hasText: "1–25 из 132" })
    .waitFor();
  await journal.getByRole("button", { name: "Далее", exact: true }).click();
  await journal
    .getByRole("status")
    .filter({ hasText: "26–50 из 132" })
    .waitFor();
  await journalSearch.fill("journal-inbox-000");
  await journal.getByText("journal-inbox-000", { exact: true }).waitFor();
  assert.equal(
    await journal.locator("tbody tr").count(),
    1,
    "Server search reaches records older than the previous last-100 window",
  );
  let releaseOld, signalOld;
  const heldOld = new Promise((resolve) => {
      releaseOld = resolve;
    }),
    oldStarted = new Promise((resolve) => {
      signalOld = resolve;
    });
  const delayedSearch = async (route) => {
    if (new URL(route.request().url()).searchParams.get("q") !== "задержанный")
      return route.continue();
    signalOld();
    await heldOld;
    try {
      await route.fulfill({
        status: 500,
        json: { error: "Устаревшая ошибка", code: "TEST_ERROR" },
      });
    } catch {}
  };
  await page.route("**/api/accounting/exchange?**", delayedSearch);
  try {
    await journalSearch.fill("задержанный");
    await oldStarted;
    await journalSearch.fill("journal-inbox-001");
    await journal.getByText("journal-inbox-001", { exact: true }).waitFor();
    releaseOld();
    await page.waitForTimeout(250);
    assert.equal(
      await page.getByText("Устаревшая ошибка", { exact: true }).count(),
      0,
    );
    assert.equal(
      await journal.getByText("journal-inbox-001", { exact: true }).count(),
      1,
    );
  } finally {
    releaseOld();
    await page.unroute("**/api/accounting/exchange?**", delayedSearch);
  }
  let failNext = true;
  const failSearch = (route) => {
    if (failNext) {
      failNext = false;
      return route.fulfill({
        status: 503,
        json: { error: "Проверка повторной загрузки", code: "TEST_ERROR" },
      });
    }
    return route.continue();
  };
  await page.route("**/api/accounting/exchange?**", failSearch);
  try {
    await journalSearch.fill("journal-inbox-002");
    await page
      .getByRole("alert")
      .filter({ hasText: "Проверка повторной загрузки" })
      .waitFor();
    await journal.getByText("journal-inbox-002", { exact: true }).waitFor();
  } finally {
    await page.unroute("**/api/accounting/exchange?**", failSearch);
  }
  await journalSearch.fill("");
  await journal
    .getByRole("combobox", { name: "Источник", exact: true })
    .waitFor();
  await journal
    .getByRole("combobox", { name: "Источник", exact: true })
    .selectOption(journalSource.id);
  await journal
    .getByRole("combobox", { name: "Направление", exact: true })
    .selectOption("outbox");
  await journal
    .getByRole("combobox", { name: "Результат", exact: true })
    .selectOption("failed");
  await journal.getByText("journal-outbox-011", { exact: true }).waitFor();
  assert.equal(await journal.locator("tbody tr").count(), 12);
  await journal
    .getByRole("button", { name: "Повторить", exact: true })
    .first()
    .click();
  await page
    .getByText("Повторная обработка запрошена. Результат появится в журнале.", {
      exact: true,
    })
    .waitFor();
  await journal.getByText("journal-outbox-010", { exact: true }).waitFor();
  await journal.locator("tbody tr").nth(11).waitFor({ state: "hidden" });
  assert.equal(await journal.locator("tbody tr").count(), 11);
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await journal.getByRole("heading").scrollIntoViewIfNeeded();
    if (process.env.PAGED_SCREENSHOTS) {
      fs.mkdirSync("output/playwright", { recursive: true });
      await page.screenshot({
        path: `output/playwright/exchange-${width}.png`,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Пользователи");
  await page
    .getByRole("tablist", { name: "Пользователи и доступ", exact: true })
    .getByRole("tab", { name: "Аудит", exact: true })
    .click();
  const auditRegister = page.getByRole("region", {
    name: "Аудит изменений",
    exact: true,
  });
  await auditRegister.locator("tbody tr").first().waitFor();
  await auditRegister
    .getByRole("searchbox", { name: "Поиск: Аудит изменений", exact: true })
    .fill(f.worker.id);
  await auditRegister.locator("tbody tr").first().waitFor();
  await auditRegister
    .getByRole("button", { name: "Состав изменений", exact: true })
    .first()
    .click();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await auditRegister
      .getByRole("heading", { name: /^Аудит изменений/ })
      .scrollIntoViewIfNeeded();
    const detail = auditRegister.getByRole("region", {
      name: "Подробности изменения",
      exact: true,
    });
    assert.ok(
      (await detail.evaluate(
        (e) =>
          e.getBoundingClientRect().width /
          e.closest("table").getBoundingClientRect().width,
      )) > 0.8,
      "Audit details use the full record width",
    );
    if (process.env.PAGED_SCREENSHOTS)
      await page.screenshot({ path: `output/playwright/audit-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await auditRegister
    .getByRole("button", { name: "Закрыть подробности", exact: true })
    .click();
  assert.equal(
    await auditRegister
      .getByRole("button", { name: "Состав изменений", exact: true })
      .first()
      .evaluate((e) => e === document.activeElement),
    true,
  );
  await page
    .getByRole("tablist", { name: "Пользователи и доступ", exact: true })
    .getByRole("tab", { name: "Доступ", exact: true })
    .click();
  const accessRegister = page.getByRole("region", {
    name: "Доступы пользователей", exact: true,
  });
  await accessRegister.getByRole("heading", { name: /^Доступы пользователей/ }).waitFor();
  await accessRegister
    .getByRole("button", { name: "Назначить доступ", exact: true })
    .click();
  const accessDialog = page.getByRole("dialog", { name: "Назначить доступ", exact: true });
  await page
    .getByRole("combobox", { name: "Пользователь", exact: true })
    .selectOption({ label: "Иван" });
  await accessDialog
    .getByRole("combobox", { name: "Роль", exact: true })
    .selectOption("owner");
  await page
    .getByRole("combobox", { name: "Тип области", exact: true })
    .selectOption("property");
  assert.equal(
    await page
      .getByRole("checkbox", {
        name: "Просмотр начислений и оплат",
        exact: true,
      })
      .count(),
    0,
    "Property ownership does not offer account financial permissions",
  );
  await page
    .getByRole("combobox", { name: "Тип области", exact: true })
    .selectOption("lease");
  await page
    .getByRole("combobox", { name: "Область", exact: true })
    .selectOption(f.lease.id);
  const permissionOptions = page
    .locator(".permission-grid")
    .getByRole("checkbox");
  await permissionOptions.first().focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await permissionOptions
      .nth(1)
      .evaluate((e) => e === document.activeElement),
    true,
  );
  await page.keyboard.press("ArrowUp");
  assert.equal(
    await permissionOptions
      .first()
      .evaluate((e) => e === document.activeElement),
    true,
  );
  const historyOption = page.getByRole("checkbox", {
    name: "Сохранить просмотр истории после окончания срока",
    exact: true,
  });
  assert.equal(
    await historyOption.isChecked(),
    true,
    "Uncontrolled initial selection is preserved",
  );
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    const geometry = await historyOption.evaluate((e) => {
      const label = e.closest("label"),
        mark = label.querySelector(".ui-checkbox__mark"),
        caption = label.querySelector(".ui-checkbox__caption");
      const l = label.getBoundingClientRect(),
        m = mark.getBoundingClientRect(),
        c = caption.getBoundingClientRect();
      return {
        height: l.height,
        offset: m.top - c.top,
        gap: c.left - m.right,
        width: m.width,
      };
    });
    assert.ok(geometry.height >= (width < 760 ? 44 : 36));
    assert.ok(Math.abs(geometry.width - 18) <= 0.01);
    assert.ok(
      geometry.offset >= 0 && geometry.offset <= 2,
      "Marker stays aligned with the first caption line",
    );
    assert.equal(geometry.gap, 8);
    for (const control of [
      page.getByLabel("Доступ с", { exact: true }),
      page.getByRole("combobox", { name: "Тип области", exact: true }),
    ])
      assert.equal(
        await control.evaluate((e) => e.getBoundingClientRect().height),
        width < 760 ? 44 : 36,
        "Inputs and selects use the same control height",
      );
    assert.equal(
      await historyOption
        .locator("..")
        .locator(".ui-checkbox__caption")
        .evaluate((e) => getComputedStyle(e).color),
      "rgb(34, 34, 34)",
      "Enabled option captions retain the primary text color",
    );
    if (process.env.CHECKBOX_SCREENSHOTS) {
      fs.mkdirSync("output/playwright", { recursive: true });
      await page.locator(".permission-grid").screenshot({
        path: `output/playwright/checkbox-permissions-${width}.png`,
      });
      await historyOption
        .locator("..")
        .screenshot({ path: `output/playwright/checkbox-wrap-${width}.png` });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByLabel("Основание", { exact: true })
    .fill("Назначение собственника для проверки");
  await page
    .getByRole("button", { name: "Сохранить доступ", exact: true })
    .click();
  await page.getByText("Сохранено", { exact: true }).waitFor();
  await capture(page, {
    path: ".deploy/business-desktop-access.png",
    fullPage: true,
  });
  await navigateManager("Эксплуатация");
  await page
    .getByRole("tablist", { name: "Разделы эксплуатации", exact: true })
    .getByRole("tab", { name: "Счётчики", exact: true })
    .click();
  await page.getByRole("tab", { name: "Показания", exact: true }).click();
  await page
    .getByRole("region", { name: "Показания", exact: true })
    .getByRole("row")
    .filter({ hasText: "На проверке" })
    .first()
    .click();
  await page
    .getByRole("combobox", { name: "Решение по показанию", exact: true })
    .selectOption("false");
  assert.equal(
    await page
      .getByLabel("Обоснование", { exact: true })
      .evaluate((e) => e.required && !e.checkValidity()),
    true,
    "Rejecting a normal reading requires a reason before submission",
  );
  await page
    .getByRole("combobox", { name: "Решение по показанию", exact: true })
    .selectOption("true");
  await page
    .getByRole("button", { name: "Сохранить решение", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Счётчик исполнителя", exact: true })
    .getByText("Решение сохранено", { exact: true })
    .waitFor();
  await capture(page, {
    path: ".deploy/business-desktop-readings.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  await page
    .getByRole("tablist", { name: "Разделы эксплуатации", exact: true })
    .getByRole("tab", { name: "ППР", exact: true })
    .click();
  await page.getByRole("tab", { name: "План и факт", exact: true }).click();
  const pprProgressResponse = await page.request.get(
    "http://127.0.0.1:3001/api/maintenance/progress",
    { headers: authorization },
  );
  assert.equal(pprProgressResponse.status(), 200);
  const pprTask = (await pprProgressResponse.json()).items.find(
    (item) =>
      item.title.startsWith("ППР: Тестовое ППР · ") &&
      item.capabilities.reschedule,
  );
  assert.ok(pprTask, "The created PPR schedule issued a reschedulable task");
  const pprRow = page
    .getByRole("region", { name: "Задания ППР", exact: true })
    .getByRole("row")
    .filter({ hasText: pprTask.number });
  await pprRow.waitFor();
  assert.equal(await pprRow.count(), 1);
  await pprRow.click();
  const pprPanel = page.getByRole("dialog", {
    name: pprTask.number,
    exact: true,
  });
  const nextPprDeadline = await page.evaluate((dueAt) => {
    const date = new Date(Math.max(Date.parse(dueAt), Date.now()) + 86400000);
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
    return date.toISOString().slice(0, 16);
  }, pprTask.dueAt);
  const expectedPprDeadline = await page.evaluate(
    (value) => new Date(value).toISOString(),
    nextPprDeadline,
  );
  await pprPanel
    .getByLabel("Новый срок", { exact: true })
    .fill(nextPprDeadline);
  await pprPanel
    .getByLabel("Причина", { exact: true })
    .fill("Нет доступа в помещение");
  await pprPanel
    .getByLabel("Техническое замечание", { exact: true })
    .fill("Повторный осмотр после открытия помещения");
  const pprChangeResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/maintenance/tickets/${pprTask.ticketId}/change`) &&
      response.request().method() === "POST",
  );
  await pprPanel
    .getByRole("button", { name: "Сохранить изменение", exact: true })
    .click();
  assert.equal((await pprChangeResponse).status(), 200);
  await pprPanel
    .getByText("Изменение задания сохранено", { exact: true })
    .waitFor();
  const changedPprReport = await page.request.get(
    "http://127.0.0.1:3001/api/maintenance/progress",
    { headers: authorization },
  );
  assert.equal(changedPprReport.status(), 200);
  const changedPprTask = (await changedPprReport.json()).items.find(
    (item) => item.ticketId === pprTask.ticketId,
  );
  assert.equal(changedPprTask.dueAt, expectedPprDeadline);
  assert.ok(changedPprTask.changes.some(
    (change) =>
      change.fromDate === pprTask.dueAt &&
      change.toDate === expectedPprDeadline &&
      change.reason === "Нет доступа в помещение" &&
      change.remark === "Повторный осмотр после открытия помещения",
  ));
  await pprPanel.getByRole("button", { name: "Закрыть панель", exact: true }).click();
  await navigateManager("Объекты");
  await page.getByRole("tab", { name: "Документы", exact: true }).click();
  const documentRegister = page.getByRole("region", {
    name: "Документы",
    exact: true,
  });
  const actDocuments = await page.request.get(
    "http://127.0.0.1:3001/api/documents?entityType=tickets&entityId=" + estimateTicketId,
    { headers: authorization },
  );
  assert.equal(actDocuments.status(), 200);
  const issuedDocuments = (await actDocuments.json()).items.filter(
    (document) => document.category === "act" && /^АКТ-.*\.html$/.test(document.name),
  );
  assert.equal(issuedDocuments.length, 1);
  const issuedDocument = issuedDocuments[0];
  const documentGrant = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/documents/" + issuedDocument.id + "/access" &&
    response.request().method() === "POST",
  );
  await documentRegister.getByRole("row")
    .filter({ has: page.getByText(issuedDocument.name, { exact: true }) }).click();
  const grantResponse = await documentGrant;
  assert.equal(grantResponse.status(), 200, "Signed document access must succeed before downloading");
  const grant = await grantResponse.json();
  const grantUrl = new URL(grant.url, "http://127.0.0.1:3001");
  assert.equal(grantUrl.origin, "http://127.0.0.1:3001");
  assert.match(grantUrl.pathname, /^\/api\/documents\/access\/[A-Za-z0-9_.-]+$/);
  const claim = createDocumentAccess({ secret }).read(grantUrl.pathname.split("/").at(-1));
  assert.equal(claim.documentId, issuedDocument.id);
  assert.equal(claim.userId, f.admin.id);
  assert.equal(claim.sessionId, fixtureSessionId(f.admin.id));
  assert.equal(claim.version, issuedDocument.version ?? 1);
  assert.equal(new Date(claim.expiresAt).toISOString(), grant.expiresAt);
  const documentPreview = page.getByRole("dialog", {name: issuedDocument.name, exact: true})
    .filter({has: page.locator(".file-preview-content")});
  await documentPreview.getByRole("heading", {name: "Акт выполненных работ " + issuedDocument.name.slice(0, -5)}).waitFor();
  await documentPreview.getByRole("cell", {name: "Проверка оборудования"}).first().waitFor();
  const download = page.waitForEvent("download");
  await documentPreview.getByRole("button", {name: "Скачать версию 1", exact: true}).click();
  const downloaded = await download;
  assert.equal(downloaded.suggestedFilename(), issuedDocument.name);
  const downloadedPath = await downloaded.path();
  assert.ok(downloadedPath);
  const downloadedHtml = fs.readFileSync(downloadedPath, "utf8");
  assert.ok(downloadedHtml.startsWith("<!doctype html>"));
  assert.ok(downloadedHtml.includes("Акт выполненных работ " + issuedDocument.name.slice(0, -5)));
  assert.ok(downloadedHtml.includes("Проверка оборудования"));
  await capture(page, {
    path: ".deploy/business-desktop-documents.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Закрыть панель", exact: true })
    .click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ["Платежи", "Пользователи", "Эксплуатация", "Объекты"]) {
      await navigateManager(name);
      if (name === "Платежи")
        await page
          .getByRole("tab", { name: "Лицевые счета", exact: true })
          .click();
      if (name === "Пользователи")
        await page.getByRole("tab", { name: "Доступ", exact: true }).click();
      if (name === "Эксплуатация") {
        await openWorkspaceTab(page, "Счётчики");
        await page.getByRole("tab", { name: "Показания", exact: true }).click();
      }
      if (name === "Объекты") await openWorkspaceTab(page, "Документы");
      await page.waitForTimeout(100);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        `${name} business views fit ${width}`,
      );
      await capture(page, {
        path: `.deploy/business-${width}-${name}.png`,
        fullPage: true,
      });
    }
  }
  const accountingUrl = /\/api\/(?:v1\/)?accounting$/;
  await page.route(accountingUrl, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        accounts: Array.from({ length: 80 }, (_, i) => ({
          ...account,
          id: `account-${i}`,
          number: `ЛС-ТЕСТ-${String(i).padStart(3, "0")}`,
        })),
      },
    });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await navigateManager("Платежи");
  await page.getByRole("tab", { name: "Лицевые счета", exact: true }).click();
  // The synthetic list changes only the intercepted HTTP response. Start with a
  // cold page so a valid register cached by the preceding navigation cannot mask it.
  await Promise.all([page.waitForResponse(accountingUrl), page.reload()]);
  const denseRegister = page.getByRole("region", {
    name: "Лицевые счета",
    exact: true,
  });
  await denseRegister.getByText("ЛС-ТЕСТ-000", { exact: true }).waitFor();
  assert.equal(await denseRegister.locator("tbody tr").count(), 25);
  await denseRegister
    .getByRole("button", { name: "Вид таблицы: Лицевые счета", exact: true })
    .click();
  await denseRegister
    .getByRole("combobox", { name: "Записей на странице", exact: true })
    .selectOption("10");
  const pagination = denseRegister.getByRole("navigation", {
    name: "Страницы: Лицевые счета",
    exact: true,
  });
  await pagination.getByRole("button", { name: "Далее", exact: true }).click();
  await denseRegister.getByText("ЛС-ТЕСТ-010", { exact: true }).waitFor();
  assert.equal(await denseRegister.locator("tbody tr").count(), 10);
  await denseRegister
    .getByRole("searchbox", { name: "Поиск: Лицевые счета", exact: true })
    .fill("ЛС-ТЕСТ-079");
  await denseRegister.getByText("ЛС-ТЕСТ-079", { exact: true }).waitFor();
  assert.equal(
    await denseRegister.locator("tbody tr").count(),
    1,
    "Search includes records from all pages",
  );
  await denseRegister
    .getByRole("searchbox", { name: "Поиск: Лицевые счета", exact: true })
    .fill("");
  await denseRegister.getByText("ЛС-ТЕСТ-000", { exact: true }).waitFor();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `Paginated long lists fit ${width}`,
    );
  }
  await page.unroute(accountingUrl);
  // The person accepting work can inspect both stages, including after closure.
  const proofTicketResponse = await page.request.post(
    "http://127.0.0.1:3001/api/tickets",
    {
      headers: authorization,
      data: {
        unitId: f.unit.id,
        tenantId: f.tenant.id,
        leaseId: f.lease.id,
        assignedTo: f.worker.id,
        category: "electrical",
        priority: "medium",
        title: "Приемка работы с фотографиями",
        description: "Проверить фотографии этапов",
      },
    },
  );
  assert.equal(proofTicketResponse.status(), 201);
  const proofTicket = (await proofTicketResponse.json()).item;
  await page.reload();
  await page.getByRole("button", { name: "Ещё разделы", exact: true }).waitFor();
  await navigateManager("Заявки");
  const ticketSearch = page.getByRole("searchbox", {
    name: "Поиск по номеру, тексту, помещению, заявителю",
    exact: true,
  });
  const missingTicketQuery = "does-not-exist-wh-20261028";
  const missingTicketSearch = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === "GET" &&
      url.pathname === "/api/search" &&
      url.searchParams.get("kind") === "tickets" &&
      url.searchParams.get("q") === missingTicketQuery;
  });
  await ticketSearch.fill(missingTicketQuery);
  const missingTicketResult = await missingTicketSearch;
  assert.equal(missingTicketResult.status(), 200);
  assert.deepEqual((await missingTicketResult.json()).ids, []);
  await page.waitForFunction(() =>
    document.querySelector('#ticket-list-panel-tickets')?.getAttribute('aria-busy') === 'false' &&
    document.querySelectorAll('.kanban-ticket').length === 0,
  );
  assert.equal(await page.locator(".kanban-ticket").count(), 0);
  await ticketSearch.fill("");
  await page.locator(".kanban-ticket").filter({ hasText: proofTicket.title }).waitFor();
  await page
    .getByRole("tab", { name: "Типы и службы", exact: true })
    .click();
  await page
    .getByRole("tab", { name: "Службы", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Службы", exact: true })
    .getByRole("heading", { name: /^Службы(?:\s|$)/ })
    .waitFor();
  await page.getByRole("tab", { name: /^Заявки(?:\s|$)/ }).click();
  await page
    .getByRole("group", { name: "Вид заявок" })
    .getByRole("button", { name: "Канбан", exact: true })
    .click();
  await page
    .locator(".kanban-ticket")
    .filter({ hasText: proofTicket.title })
    .getByRole("button")
    .first()
    .click();
  await openWorkspaceTab(page, "Условия");
  const termsPanel = page.locator(".ticket-conditions-panel .ticket-workflow");
  const paidToggle = termsPanel.getByRole("checkbox", {
    name: "Платная работа",
    exact: true,
  });
  const amountField = termsPanel.getByRole("spinbutton", {
    name: "Стоимость, ₽",
    exact: true,
  });
  assert.equal(await amountField.isDisabled(), true);
  await paidToggle.locator("..").locator(".ui-checkbox__caption").click();
  assert.equal(
    await paidToggle.isChecked(),
    true,
    "Clicking the caption toggles a controlled checkbox",
  );
  await paidToggle.focus();
  await page.keyboard.press("Space");
  assert.equal(await paidToggle.isChecked(), false);
  await page.keyboard.press("Enter");
  assert.equal(
    await paidToggle.isChecked(),
    true,
    "Enter selects the option without submitting the form",
  );
  assert.equal(
    await termsPanel
      .getByRole("button", { name: "Сохранить условия", exact: true })
      .count(),
    1,
  );
  assert.equal(
    await paidToggle.evaluate((e) => {
      const mark = e.nextElementSibling;
      return (
        e.matches(":focus-visible") &&
        getComputedStyle(mark).outlineStyle === "solid"
      );
    }),
    true,
    "Keyboard selection retains a visible focus marker",
  );
  await paidToggle.uncheck();
  await paidToggle.check();
  await amountField.fill("100");
  const liveComment = "Автоматическое сообщение без обновления страницы";
  const liveCommentResponse = await page.request.post(
    `http://127.0.0.1:3001/api/tickets/${proofTicket.id}/comments`,
    {
      headers: authorization,
      data: { content: liveComment },
    },
  );
  assert.equal(
    liveCommentResponse.status(),
    201,
    await liveCommentResponse.text(),
  );
  await openWorkspaceTab(page, "Обсуждение");
  await page
    .locator(".comment-card")
    .getByText(liveComment, { exact: true })
    .waitFor();
  await openWorkspaceTab(page, "Условия");
  assert.equal(
    await amountField.inputValue(),
    "100",
    "Background data cannot reset a work draft",
  );
  assert.equal(await paidToggle.isChecked(), true);

  assert.equal(
    await termsPanel
      .getByRole("combobox", { name: "Лицевой счёт", exact: true })
      .evaluate((e) => e.required),
    true,
  );
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `Work terms fit ${width}`,
    );
    if (process.env.WORKFLOW_SCREENSHOTS || process.env.CHECKBOX_SCREENSHOTS) {
      fs.mkdirSync("output/playwright", { recursive: true });
      await termsPanel.screenshot({
        path: `output/playwright/work-terms-${width}.png`,
      });
    }
  }
  const beforePhoto = termsPanel.getByRole("checkbox", {
    name: "До начала работ",
    exact: true,
  });
  const afterPhoto = termsPanel.getByRole("checkbox", {
    name: "После выполнения",
    exact: true,
  });
  await beforePhoto.check();
  await afterPhoto.uncheck();
  assert.deepEqual(
    await beforePhoto.evaluate((e) => {
      const values = new FormData(e.form);
      return [values.get("before"), values.get("after")];
    }),
    ["on", null],
    "Native checkbox names and values survive the component migration",
  );
  await beforePhoto.uncheck();
  await paidToggle.uncheck();
  assert.equal(await amountField.inputValue(), "0");
  await termsPanel
    .getByRole("button", { name: "Сохранить условия", exact: true })
    .click();
  await termsPanel
    .getByText(
      "Условия сохранены. Предыдущее согласование больше не действует.",
      { exact: true },
    )
    .waitFor();
  const proofWorkflow = async () =>
    (
      await (
        await page.request.get(
          `http://127.0.0.1:3001/api/tickets/${proofTicket.id}/workflow`,
          { headers: authorization },
        )
      ).json()
    ).item;
  const proofDecision = async (action) => {
    const w = await proofWorkflow();
    const response = await page.request.post(
      `http://127.0.0.1:3001/api/tickets/${proofTicket.id}/workflow/decision`,
      {
        headers: authorization,
        data: { updatedAt: w.updatedAt, action, reason: "" },
      },
    );
    assert.equal(response.status(), 200, await response.text());
  };
  const proofPhotoBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 4; canvas.height = 4;
    const context = canvas.getContext("2d");
    context.fillStyle = "#f0d6a8"; context.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  for (const phase of ["before", "after"]) {
    const response = await page.request.post(
      "http://127.0.0.1:3001/api/documents",
      {
        headers: authorization,
        data: {
          fileName: phase + ".jpg",
          name: phase === "before" ? "До работ.jpg" : "Результат работ.jpg",
          category: "photo",
          mimeType: "image/jpeg",
          contentBase64: proofPhotoBase64,
          links: [{ entityType: "tickets", entityId: proofTicket.id, phase }],
        },
      },
    );
    assert.equal(response.status(), 200, await response.text());
    if (phase === "before") await proofDecision("start");
  }
  for (const item of proofTicket.checklistItems.filter(
    (item) => item.required,
  )) {
    const response = await page.request.put(
      `http://127.0.0.1:3001/api/tickets/${proofTicket.id}/checklist/${item.id}`,
      {
        headers: authorization,
        data: { completed: true },
      },
    );
    assert.equal(response.status(), 200, await response.text());
  }
  await proofDecision("submit");
  await tenantPage.reload();
  await tenantPage
    .getByRole("navigation", { name: "Быстрые переходы", exact: true })
    .getByRole("button", { name: /^(?:\d+\+?\s*)?Заявки$/ })
    .click();
  await tenantPage
    .getByRole("region", { name: "Мои заявки", exact: true })
    .getByRole("row")
    .filter({ hasText: "Приемка работы с фотографиями" })
    .click();
  const proofPanel = tenantPage.locator(".ticket-work-main .ticket-workflow");
  await proofPanel
    .getByRole("button", { name: "Принять результат", exact: true })
    .waitFor();
  for (const width of [1440, 320]) {
    await tenantPage.setViewportSize({ width, height: 900 });
    await openWorkspaceTab(tenantPage, "Фото");
    const photosPanel = tenantPage.locator(
      ".ticket-files-panel .ticket-workflow",
    );
    await photosPanel
      .getByRole("button", { name: "Открыть До работ.jpg", exact: true }).first()
      .waitFor();
    await photosPanel
      .getByRole("button", { name: "Открыть Результат работ.jpg", exact: true }).first()
      .waitFor();
    assert.equal(
      await photosPanel.locator('input[type="file"]').count(),
      0,
      "Acceptance does not grant evidence upload rights",
    );
    assert.ok(
      await tenantPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `Work evidence fits ${width}`,
    );
    if (process.env.WORKFLOW_SCREENSHOTS) {
      fs.mkdirSync("output/playwright", { recursive: true });
      await photosPanel.screenshot({
        path: `output/playwright/work-acceptance-${width}.png`,
      });
    }
  }
  await tenantPage
    .locator(".ticket-files-panel .ticket-workflow")
    .getByRole("button", { name: "Открыть Результат работ.jpg", exact: true }).first()
    .click();
  const photoPreview = tenantPage.getByRole("dialog", {name: "Результат работ.jpg", exact: true})
    .filter({has: tenantPage.locator(".file-preview-content")});
  await photoPreview.getByRole("img", {name: "Результат работ.jpg", exact: true}).waitFor();
  await tenantPage.waitForFunction(() => {
    const image = document.querySelector(".file-preview-image");
    return image?.complete && image.naturalWidth === 4 && image.naturalHeight === 4;
  });
  const proofDownload = tenantPage.waitForEvent("download");
  await photoPreview.getByRole("button", {name: "Сохранить файл", exact: true}).click();
  const downloadedPhoto = await proofDownload;
  assert.equal(
    downloadedPhoto.suggestedFilename(),
    "Результат работ.jpg",
  );
  assert.deepEqual(fs.readFileSync(await downloadedPhoto.path()), Buffer.from(proofPhotoBase64, "base64"));
  await photoPreview.getByRole("button", {name: "Закрыть панель", exact: true}).click();
  await photoPreview.waitFor({state: "hidden"});
  await tenantPage.getByRole("tab", { name: "Работа", exact: true }).click();
  await proofPanel
    .getByRole("button", { name: "Принять результат", exact: true })
    .click();
  // The status lives in the ticket header; the work block no longer repeats it.
  await proofPanel
    .getByRole("button", { name: "Принять результат", exact: true })
    .waitFor({ state: "hidden" });
  await tenantPage
    .locator(".ticket-record-header")
    .getByText("Выполнена", { exact: true })
    .first()
    .waitFor();
  await openWorkspaceTab(tenantPage, "Фото");
  await tenantPage
    .locator(".ticket-files-panel .ticket-workflow")
    .getByRole("button", { name: "Открыть Результат работ.jpg", exact: true }).first()
    .waitFor();
  // Drop one notification, then reconnect without reloading the document.
  await openWorkspaceTab(page, "Обсуждение");
  const reconnectDraft = "Черновик сохраняется при восстановлении соединения";
  const commentDraft = page.locator('.comment-form textarea[name="content"]');
  await commentDraft.fill(reconnectDraft);
  await page.waitForFunction(() =>
    window.__realtimeSockets.some((ws) => ws.readyState === WebSocket.OPEN),
  );
  await page.evaluate(() => {
    window.__realtimeSockets
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .forEach((ws) => {
        ws.onmessage = null;
      });
  });
  const missedComment = "Пропущенное событие восстановлено после подключения";
  const missedResponse = await page.request.post(
    `http://127.0.0.1:3001/api/tickets/${proofTicket.id}/comments`,
    {
      headers: authorization,
      data: { content: missedComment },
    },
  );
  assert.equal(missedResponse.status(), 201, await missedResponse.text());
  await page.waitForTimeout(600);
  const socketsBeforeReconnect = await page.evaluate(
    () => window.__realtimeSockets.length,
  );
  await page.evaluate(() =>
    window.__realtimeSockets
      .filter((ws) => ws.readyState === WebSocket.OPEN)
      .forEach((ws) => ws.close(4000, "Test reconnect")),
  );
  await page.waitForFunction(
    (count) =>
      window.__realtimeSockets.length > count &&
      window.__realtimeSockets.some(
        (ws) => ws.readyState === WebSocket.OPEN && ws.__ready,
      ),
    socketsBeforeReconnect,
  );
  await page
    .locator(".comment-card")
    .getByText(missedComment, { exact: true })
    .waitFor();
  assert.equal(await commentDraft.inputValue(), reconnectDraft);
  assert.equal(
    await page.evaluate(
      () =>
        window.__realtimeSockets.filter(
          (ws) => ws.readyState === WebSocket.OPEN,
        ).length,
    ),
    1,
    "One socket per workspace",
  );
  assert.equal(
    await page
      .getByRole("button", { name: /^Обновить(?: данные| журнал)?$/ })
      .count(),
    0,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Browser checks passed: navigation, DXF editing and persistence, catalogs, estimate approval and printed act, PPR, kanban, users, mobile, tenant login.",
  );
} catch (error) {
  if (browser) {
    const pages = browser.contexts().flatMap((c) => c.pages());
    if (pages[0]) {
      await pages[0].screenshot({
        path: ".deploy/browser-failure.png",
        fullPage: true,
      });
      console.error(
        (await pages[0].locator("body").innerText()).slice(0, 4000),
      );
    }
  }
  console.error(apiLogs);
  throw error;
} finally {
  if (browser) await browser.close();
  server.close();
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  if (pg) await pg.cleanup();
  f.cleanup();
}
