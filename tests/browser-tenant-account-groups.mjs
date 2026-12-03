import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { saveAssignment } from "../apps/api/src/domain/context-access.js";
import {
  saveAccount,
  saveSource,
  rotateSourceToken,
} from "../apps/api/src/domain/accounting.js";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";
import { hashPassword } from "../apps/api/src/auth.js";
import { registerDocument } from "../apps/api/src/domain/documents.js";
import { saveOperation } from "../apps/api/src/operations.js";
import {
  saveReadingPeriod,
  submitReading,
} from "../apps/api/src/domain/readings.js";
import {
  saveTerms,
  workflowFor,
} from "../apps/api/src/domain/ticket-workflow.js";
import { writeFileSync } from "node:fs";

test(
  "Tenant follows each room to its own account and reconciles two months against the source",
  { timeout: 150000 },
  async (t) => {
    const f = fixture();
    t.after(f.cleanup);
    const actor = f.db.getTenantPortalUser(f.tenant.id);
    const password = randomUUID();
    f.db.getById("users", actor.id).password_hash = hashPassword(password);
    f.db.data.user_assignments = f.db.data.user_assignments.filter(
      (a) => a.userId !== actor.id,
    );
    // Same printed room number in different buildings must remain separate.
    f.db.getById("units", f.otherUnit.id).number = "101";
    const source = saveSource(f.db, f.admin, null, {
      name: "Учёт аренды",
      environment: "test",
      active: true,
    });
    const { token } = rotateSourceToken(f.db, source.id);
    const scenarios = [
      {
        number: "ЛС-5101",
        lease: f.lease,
        opening: 3250,
        charge: 18500,
        firstPayments: [12000, 5000],
        secondPayments: [16000, 2000],
      },
      {
        number: "ЛС-5102",
        lease: f.lease,
        opening: 500,
        charge: 3600,
        firstPayments: [3000],
        secondPayments: [3500],
      },
      {
        number: "ЛС-7101",
        lease: f.otherLease,
        opening: 900,
        charge: 7200,
        firstPayments: [6000],
        secondPayments: [4000, 2000],
      },
      {
        number: "ЛС-ЧУЖОЙ",
        lease: f.lease,
        opening: 0,
        charge: 9999,
        firstPayments: [],
        secondPayments: [],
        hidden: true,
      },
    ];
    const periods = ["2026-10", "2026-11"];
    const statements = [];
    for (const row of scenarios) {
      const account = saveAccount(f.db, null, {
        sourceId: source.id,
        externalId: row.number,
        number: row.number,
        leaseId: row.lease.id,
        validFrom: "2025-01-01",
        validTo: null,
        status: "active",
      });
      row.account = account;
      if (!row.hidden)
        saveAssignment(f.db, f.admin, null, {
          userId: actor.id,
          businessRole: "tenant",
          scopeType: "account",
          scopeId: account.id,
          permissions: [
            "workspace.read",
            "finance.read",
            "documents.read",
            "readings.submit",
          ],
          validFrom: "2025-01-01",
          validTo: null,
          retainHistory: true,
          reason: "Доступ к лицевому счёту",
        });
      let opening = row.opening;
      for (const [i, payments] of [
        row.firstPayments,
        row.secondPayments,
      ].entries()) {
        const paid = payments.reduce((total, amount) => total + amount, 0);
        const closing = opening + row.charge - paid;
        statements.push({
          externalId: row.number + "-" + periods[i],
          accountExternalId: row.number,
          period: periods[i],
          opening,
          charged: row.charge,
          paid,
          closing,
          asOf: periods[i] + "-28T12:00:00Z",
          lines: [{ service: "Аренда", amount: row.charge }],
          version: 1,
        });
        opening = closing;
      }
    }
    mkdirSync(path.join(f.dir, "documents"), { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    const createJob = (row, title) =>
      f.db.createTicket({
        unitId: row.lease.unit_id,
        tenantId: f.tenant.id,
        leaseId: row.lease.id,
        createdBy: f.admin.id,
        title,
        description: "Заявка арендатора",
        category: "maintenance",
        priority: "medium",
      });
    const commonTicket = createJob(scenarios[0], "Осмотр общего освещения");
    // Older room tickets may have no workflow row at all.
    f.db.data.ticket_workflows = f.db.data.ticket_workflows.filter(
      (row) => row.ticketId !== commonTicket.id,
    );
    for (const [index, row] of scenarios.entries()) {
      const title = [
        "Восстановить освещение",
        "Проверить замок",
        "Отрегулировать ворота",
        "Чужая заявка",
      ][index];
      row.ticket = createJob(row, title);
      saveTerms(f.db, f.admin, row.ticket.id, {
        updatedAt: workflowFor(f.db, row.ticket.id).updatedAt,
        paid: true,
        amount: 2500,
        accountId: row.account.id,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      });
      const fileName = randomUUID() + ".txt";
      const contents = Buffer.from("Справка по лицевому счёту " + row.number);
      writeFileSync(path.join(f.dir, "documents", fileName), contents);
      row.document = registerDocument(
        f.db,
        f.admin,
        {
          name: "Справка " + row.number + ".txt",
          category: "other",
          mimeType: "text/plain",
          accessLevel: "context",
          links: [
            {
              entityType: "personal_accounts",
              entityId: row.account.id,
              phase: "general",
            },
          ],
        },
        fileName,
        contents.length,
      );
      const propertyId = row.account.propertyId;
      const period =
        f.db.data.reading_periods.find((p) => p.propertyId === propertyId) ??
        saveReadingPeriod(f.db, f.admin, {
          propertyId,
          name: "Декабрь",
          startsOn: today.slice(0, 7) + "-01",
          endsOn: today,
          photoRequired: false,
          thresholdPercent: 50,
        });
      row.meter = saveOperation(f.db, f.admin, "meters", null, {
        name: [
          "Водомер кухни",
          "Водомер котельной",
          "Водомер цеха",
          "Закрытый водомер",
        ][index],
        propertyId,
        unitId: row.lease.unit_id,
        scope: "individual",
        resource: "water",
        tariff: 1,
        initialValue: 5,
      });
      row.reading = submitReading(f.db, f.admin, {
        meterId: row.meter.id,
        periodId: period.id,
        accountId: row.account.id,
        photoDocumentId: null,
        value: 31 + index,
      });
    }
    const api = await startBusinessHttp(t, f, { startupTimeoutMs: 90000 });
    const sent = await api.call(
      `/api/integrations/accounting/${source.id}/messages`,
      token,
      "POST",
      {
        messageId: randomUUID(),
        environment: "test",
        schemaVersion: 1,
        kind: "statements",
        items: statements,
      },
    );
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.status, "applied", JSON.stringify(sent.body));
    const view = await api.call("/api/accounting", actor);
    assert.equal(view.status, 200);
    const visible = scenarios.filter((r) => !r.hidden);
    assert.deepEqual(
      view.body.accounts.map((a) => a.id).sort(),
      visible.map((r) => r.account.id).sort(),
    );
    assert.equal(view.body.statements.length, visible.length * periods.length);
    for (const row of visible) {
      assert.equal(
        view.body.accounts.find((a) => a.id === row.account.id).unitId,
        row.lease.unit_id,
      );
      for (const sourceRow of statements.filter(
        (s) => s.accountExternalId === row.number,
      )) {
        const match = view.body.statements.find(
          (s) =>
            s.accountId === row.account.id && s.period === sourceRow.period,
        );
        assert.ok(match);
        for (const key of [
          "externalId",
          "opening",
          "charged",
          "paid",
          "closing",
        ])
          assert.equal(match[key], sourceRow[key]);
      }
    }
    const allowedTicketIds = [
      commonTicket.id,
      ...visible.map((row) => row.ticket.id),
    ].sort();
    const ticketFeed = await api.call("/api/tickets", actor);
    assert.equal(ticketFeed.status, 200);
    assert.deepEqual(
      ticketFeed.body.items.map((row) => row.id).sort(),
      allowedTicketIds,
    );
    const readingFeed = await api.call("/api/readings", actor);
    assert.equal(readingFeed.status, 200);
    assert.deepEqual(
      readingFeed.body.submissions.map((r) => r.id).sort(),
      visible.map((row) => row.reading.id).sort(),
    );
    const documentFeed = await api.call("/api/documents", actor);
    assert.equal(documentFeed.status, 200);
    assert.deepEqual(
      documentFeed.body.items.map((r) => r.id).sort(),
      visible.map((row) => row.document.id).sort(),
    );
    const vite = await createServer({
      root: path.resolve("apps/web"),
      cacheDir: path.join(f.dir, "vite-cache"),
      logLevel: "error",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": "window.location.origin",
      },
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/api": { target: api.base, ws: true } },
      },
    });
    let browser;
    try {
      await vite.listen();
      browser = await chromium.launch();
      const page = await browser.newPage({
        viewport: { width: 1420, height: 900 },
        locale: "ru-RU",
      });
      await page.goto(vite.resolvedUrls.local[0]);
      await page.getByRole("tab", { name: "По телефону" }).click();
      await page.getByRole("button", { name: "Войти с паролем" }).click();
      await page.locator('input[name="phone"]').fill(actor.phone);
      await page.locator('input[name="password"]').fill(password);
      await page.getByRole("button", { name: "Войти", exact: true }).click();
      const register = page.getByRole("region", {
        name: "Лицевые счета",
        exact: true,
      });
      await register.getByText(visible[0].number, { exact: true }).waitFor();
      const rows = register.locator("tbody tr");
      assert.deepEqual(
        await rows.evaluateAll((rs) =>
          rs.map((r) => r.querySelector("th, td").innerText),
        ),
        [
          "Объект А · корпус А · подъезд 1 · этаж 1 · Помещение 101",
          "ЛС-5101",
          "ЛС-5102",
          "Объект Б · этаж 2 · Помещение 101",
          "ЛС-7101",
        ],
      );
      assert.equal(
        await register.getByText("ЛС-ЧУЖОЙ", { exact: true }).count(),
        0,
      );
      const capture = async (name) => {
        if (!process.env.ACCOUNT_EVIDENCE_DIR) return;
        mkdirSync(process.env.ACCOUNT_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(process.env.ACCOUNT_EVIDENCE_DIR, name + ".png"),
        });
      };
      await capture("FIN-003");
      const normalizedMoney = (n) =>
        new Intl.NumberFormat("ru-RU", {
          style: "currency",
          currency: "RUB",
          maximumFractionDigits: 2,
          minimumFractionDigits: 0,
        })
          .format(n)
          .replaceAll(/\s/g, "");
      for (const row of visible) {
        const accountRow = register
          .getByRole("row")
          .filter({ has: page.getByText(row.number, { exact: true }) });
        const last = statements.find(
          (s) => s.accountExternalId === row.number && s.period === periods[1],
        );
        assert.ok(
          (await accountRow.innerText())
            .replaceAll(/\s/g, "")
            .includes(normalizedMoney(last.closing)),
        );
        await accountRow.click();
        const panel = page.getByRole("dialog", {
          name: row.number,
          exact: true,
        });
        await panel.waitFor();
        assert.match(
          await panel.innerText(),
          row.lease.id === f.lease.id ? /Объект А/ : /Объект Б/,
        );
        const history = panel.getByRole("region", {
          name: "Начисления и оплаты",
        });
        for (const s of statements.filter(
          (s) => s.accountExternalId === row.number,
        )) {
          const line = history
            .getByRole("row")
            .filter({ has: page.getByText(s.period, { exact: true }) });
          assert.deepEqual(
            (await line.getByRole("cell").allInnerTexts())
              .slice(1, 5)
              .map((text) => text.replaceAll(/\s/g, "")),
            [s.opening, s.charged, s.paid, s.closing].map(normalizedMoney),
          );
        }
        await panel
          .getByRole("tab", { name: "Заявки и показания", exact: true })
          .click();
        const jobs = panel.getByRole("region", {
          name: "Заявки по лицевому счёту",
          exact: true,
        });
        await jobs
          .getByRole("button", { name: new RegExp(row.ticket.title) })
          .waitFor();
        assert.equal(await jobs.locator("tbody tr").count(), 1);
        const roomJobs = panel.getByRole("region", {
          name: "Заявки помещения без привязки к ЛС",
        });
        assert.equal(
          await roomJobs.count(),
          row.lease.id === f.lease.id ? 1 : 0,
        );
        if (row.lease.id === f.lease.id)
          await roomJobs
            .getByRole("button", { name: new RegExp(commonTicket.title) })
            .waitFor();
        const meters = panel.getByRole("region", {
          name: "Показания по лицевому счёту",
        });
        await meters
          .getByRole("button", { name: row.meter.name, exact: true })
          .waitFor();
        assert.equal(await meters.locator("tbody tr").count(), 1);
        assert.match(
          await meters.innerText(),
          new RegExp(String(row.reading.value)),
        );
        if (row.number === "ЛС-7101") await capture("E2E-02");
        await panel
          .getByRole("tab", { name: "Документы", exact: true })
          .click();
        const docs = panel.getByRole("region", {
          name: "Документы",
          exact: true,
        });
        await docs
          .getByText(row.document.name, { exact: true })
          .first()
          .waitFor();
        assert.equal(await docs.locator("tbody tr").count(), 1);
        if (row.number === "ЛС-7101") await capture("E2E-02-documents");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
      }
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const first = register.getByRole("row").filter({ hasText: "ЛС-5101" });
        const second = register.getByRole("row").filter({ hasText: "ЛС-5102" });
        await first.focus();
        await page.keyboard.press("Tab");
        assert.ok(await second.evaluate((el) => document.activeElement === el));
        await page.keyboard.press("Enter");
        const panel = page.getByRole("dialog", {
          name: "ЛС-5102",
          exact: true,
        });
        await panel.waitFor();
        assert.match(await panel.innerText(), /корпус А · подъезд 1 · этаж 1/);
        await panel.evaluate(async (el) => {
          const overlay = el.closest("[data-panel-state]") ?? el;
          await Promise.all(
            overlay
              .getAnimations({ subtree: true })
              .map((animation) => animation.finished.catch(() => {})),
          );
        });
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth <= innerWidth + 1
            ? []
            : Array.from(document.querySelectorAll("body *"))
                .filter(
                  (el) => el.getBoundingClientRect().right > innerWidth + 1,
                )
                .slice(0, 12)
                .map((el) => [
                  el.tagName,
                  el.className,
                  Math.round(el.getBoundingClientRect().right),
                ]),
        );
        assert.deepEqual(
          overflow,
          [],
          `Horizontal overflow at ${width}px: ${JSON.stringify(overflow)}`,
        );
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        for (const heading of await register
          .locator(".register-group-heading")
          .all()) {
          assert.ok(await heading.isVisible());
          assert.ok(
            await heading.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return box.left >= -1 && box.right <= innerWidth + 1;
            }),
          );
        }
        if (width === 390) {
          await register
            .locator(".register-group-heading")
            .first()
            .scrollIntoViewIfNeeded();
          await capture("FIN-003-mobile");
        }
      }
      await page.setViewportSize({ width: 1420, height: 900 });
      const target = visible[2];
      const openActivity = async () => {
        await register
          .getByRole("row")
          .filter({ has: page.getByText(target.number, { exact: true }) })
          .click();
        const card = page.getByRole("dialog", {
          name: target.number,
          exact: true,
        });
        await card
          .getByRole("tab", { name: "Заявки и показания", exact: true })
          .click();
        return card;
      };
      const card = await openActivity();
      await card
        .getByRole("button", { name: target.meter.name, exact: true })
        .click();
      const originalReading = page.getByRole("dialog", {
        name: target.meter.name,
        exact: true,
      });
      await originalReading.waitFor();
      assert.match(
        await originalReading.innerText(),
        new RegExp(String(target.reading.value)),
      );
      await page.keyboard.press("Escape");
      await originalReading.waitFor({ state: "hidden" });
      await page.getByRole("tab", { name: "Оплаты", exact: true }).click();
      const cardAgain = await openActivity();
      await cardAgain
        .getByRole("button", { name: new RegExp(target.ticket.title) })
        .click();
      await page
        .getByRole("heading", { name: target.ticket.title, exact: true })
        .waitFor();
      t.diagnostic(
        "3 accounts across 2 properties with room number 101; 4 unauthorized source rows (accounts, tickets, documents, readings) excluded. 6 visible monthly statements reconciled. Password login, all 4 account sections, source reading and ticket navigation, 320/390px and keyboard passed.",
      );
    } finally {
      await browser?.close();
      await vite.close();
    }
  },
);
