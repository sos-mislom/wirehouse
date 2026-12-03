import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { build, preview } from "vite";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";
import { runMaintenance, saveOperation } from "../apps/api/src/operations.js";
import { saveDispatch } from "../apps/api/src/domain/dispatch.js";

test(
  "Worker filters synchronized assignments and opens a team's maintenance occurrence from the calendar with the API disconnected",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL required");
    const f = fixture();
    t.after(f.cleanup);
    const localDay = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Yekaterinburg",
    }).format(new Date());
    const team = saveDispatch(f.db, f.admin, "teams", null, {
      propertyId: f.property.id,
      name: "Служба эксплуатации",
      memberIds: [f.worker.id],
      active: true,
      updatedAt: null,
    });
    const maintenance = saveOperation(f.db, f.admin, "plans", null, {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "Осмотр ворот",
      responsibleId: f.worker.id,
      responsibleTeamId: team.id,
      recurrence: "months",
      intervalCount: 1,
      nextDate: localDay,
      endDate: localDay,
      checklist: ["Осмотреть замки"],
    });
    runMaintenance(f.db, localDay);
    const planned = f.db.data.tickets.find(
      (row) => row.maintenance_plan_id === maintenance.id,
    );
    const ticket = (title, assignedTo) =>
      f.db.createTicket({
        title,
        unitId: f.unit.id,
        assignedTo,
        createdBy: f.admin.id,
        description: "Осмотр по регламенту",
        category: "maintenance",
        priority: "medium",
        slaDueAt: "2025-01-18T12:00:00Z",
      });
    const overdue = ticket("Проверить насос", f.worker.id);
    f.db.data.ticket_workflows.find(
      (w) => w.ticketId === overdue.id,
    ).requireBeforePhoto = false;
    f.db.updateTicket(overdue.id, {
      status: "in_progress",
      updatedBy: f.admin.id,
    });
    ticket("Неназначенное задание", null);
    const {
      base: api,
      call,
      pg,
    } = await startBusinessHttp(t, f, { startupTimeoutMs: 90000 });
    const instruction =
      "Перед осмотром привода отключить питание. Проверить крепление замков, затем проверить ручной ход.";
    const name = "Инструкция по осмотру ворот.txt";
    const add = await call("/api/documents", f.admin, "POST", {
      name,
      fileName: name,
      category: "instruction",
      accessLevel: "staff",
      mimeType: "text/plain",
      contentBase64: Buffer.from(instruction).toString("base64"),
      links: [{ entityType: "units", entityId: f.unit.id, phase: "general" }],
    });
    assert.equal(add.status, 200);
    const root = path.resolve("apps/web");
    fs.mkdirSync(".local", { recursive: true });
    const dir = fs.mkdtempSync(path.resolve(".local/worker-calendar-"));
    const dist = path.join(dir, "dist");
    await build({
      root,
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": "location.origin",
        "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES": JSON.stringify(
          "admin,manager,tenant,worker",
        ),
      },
      build: { outDir: dist, emptyOutDir: false },
    });
    const server = await preview({
      root,
      logLevel: "silent",
      build: { outDir: dist },
      preview: { host: "127.0.0.1", port: 0, proxy: { "/api": api } },
    });
    t.after(() => server.close());
    const pageUrl = "http://127.0.0.1:" + server.httpServer.address().port;
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      timezoneId: "Asia/Yekaterinburg",
      locale: "ru-RU",
    });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const login = await page.request.post(pageUrl + "/api/auth/staff/login", {
      data: { email: f.worker.email, password: "test-password-123" },
    });
    assert.equal(login.status(), 200);
    const body = await login.json();
    assert.ok(body.token);
    // The fixture supplies the same authorized session across reloads. OS storage is covered separately.
    await page.addInitScript((token) => {
      localStorage.setItem("warehouse-platform-token", token);
    }, body.token);
    let disconnected = false,
      failed = 0;
    await page.route("**/api/**", (route) => {
      if (disconnected) {
        failed++;
        return route.abort("connectionrefused");
      }
      return route.continue();
    });
    t.diagnostic("Screenshots: " + dir);
    try {
      await page.goto(pageUrl);
      const mode = page.getByRole("combobox", {
        name: "Представление заданий",
      });
      await mode.waitFor({ timeout: 18000 });
      const rows = page.locator(".service-list-panel");
      await rows.getByText(overdue.title, { exact: true }).first().waitFor();
      assert.equal(
        await rows.getByText("Неназначенное задание", { exact: true }).count(),
        0,
      );
      // Warm the actual card and workflow cache needed to reopen the assignment offline.
      await rows.getByText(planned.title, { exact: true }).first().click();
      await page.locator(".ticket-record").waitFor();
      await page
        .locator(".ticket-record")
        .getByRole("button", { name: "Ещё", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Документы", exact: true })
        .click();
      await page
        .locator(".ticket-documents-panel")
        .getByText(name, { exact: true })
        .first()
        .click();
      await page
        .getByRole("button", { name: "Открыть файл", exact: true })
        .click();
      await page.getByText(instruction, { exact: true }).waitFor();
      await page.screenshot({
        path: path.join(dir, "04-worker-technical-document.png"),
      });
      await page
        .getByRole("dialog")
        .last()
        .getByRole("button", { name: /Закрыть/ })
        .first()
        .click();
      await page
        .getByRole("dialog")
        .last()
        .getByRole("button", { name: /Закрыть/ })
        .first()
        .click();
      await page
        .locator(".ticket-record")
        .getByRole("button", { name: /Вернуться|Назад/ })
        .first()
        .click();
      await mode.waitFor();
      await page.screenshot({
        path: path.join(dir, "01-worker-assignments.png"),
      });
      disconnected = true;
      await page.reload();
      await mode.waitFor();
      await mode.selectOption("today");
      await rows.getByText(planned.title, { exact: true }).first().waitFor();
      assert.equal(
        await rows.getByText(overdue.title, { exact: true }).count(),
        0,
      );
      await mode.selectOption("overdue");
      await rows.getByText(overdue.title, { exact: true }).first().waitFor();
      await mode.selectOption("all");
      const status = rows.getByRole("button", { name: /Статус заявки/ });
      for (const [name, title] of [
        ["В работе", overdue.title],
        ["Новая", planned.title],
      ]) {
        await status.click();
        const sheet = page.getByRole("dialog");
        await sheet.getByRole("radio", { name, exact: true }).check();
        await sheet.getByRole("button", { name: "Применить" }).click();
        await rows.getByText(title, { exact: true }).first().waitFor();
      }
      await mode.selectOption("calendar");
      const schedule = page.getByRole("region", { name: "Расписание заявок" });
      await schedule.getByLabel("Дата", { exact: true }).fill(localDay);
      const event = schedule.getByRole("button", {
        name: /Плановый осмотр.*Осмотр ворот/,
      });
      await event.waitFor();
      assert.match(await event.innerText(), /Весь день/);
      await page.screenshot({
        path: path.join(dir, "02-worker-calendar-offline.png"),
      });
      await event.click();
      await page.locator(".ticket-record").waitFor();
      assert.match(
        await page.locator(".ticket-record").innerText(),
        /Осмотр ворот/,
      );
      await page.screenshot({
        path: path.join(dir, "03-worker-task-offline.png"),
      });
      await page
        .locator(".ticket-record")
        .getByRole("tab", { name: "Работа", exact: true })
        .click();
      await page.getByLabel("Причина / тема").fill("Проверка замков");
      await page
        .getByLabel("Техническое замечание", { exact: true })
        .fill("Дополнительно проверить пружину");
      await page.getByRole("button", { name: "Сохранить замечание" }).click();
      await page.getByText("Ожидают отправки: 1.", { exact: true }).waitFor();
      const count = async () =>
        (
          await pg.pool.query(
            "SELECT count(*)::int AS n FROM warehouse.maintenance_changes WHERE ticket_id=$1 AND reason=$2",
            [planned.id, "Проверка замков"],
          )
        ).rows[0].n;
      assert.equal(await count(), 0);
      disconnected = false;
      const ack = page.waitForResponse(
        (r) =>
          r.url().includes("/maintenance/tickets/") &&
          r.url().endsWith("/change") &&
          r.ok(),
      );
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      const response = await ack;
      assert.equal(await count(), 1);
      const original = response.request();
      const key = original.headers()["idempotency-key"];
      assert.ok(key);
      const retry = await call(
        "/api/maintenance/tickets/" + planned.id + "/change",
        f.worker,
        "POST",
        original.postDataJSON(),
        key,
      );
      assert.equal(retry.replayed, "true");
      assert.equal(await count(), 1);
      await pg.pool.query(
        "UPDATE warehouse.tickets SET assigned_to=NULL WHERE id=$1",
        [planned.id],
      );
      const revoked = await call(
        "/api/maintenance/tickets/" + planned.id + "/change",
        f.worker,
        "POST",
        original.postDataJSON(),
        key,
      );
      assert.equal(revoked.status, 403);
      assert.equal(await count(), 1);
      assert.ok(failed > 0);
      assert.deepEqual(errors, []);
    } catch (error) {
      await page.screenshot({ path: path.join(dir, "last-frame.png") });
      console.error((await page.locator("body").innerText()).slice(0, 1200));
      throw error;
    }
  },
);
