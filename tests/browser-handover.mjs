import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import crypto from "node:crypto";
import { chromium } from "playwright";
import { build } from "vite";
import { createHandoverRoutes } from "../apps/api/src/routes/handover.js";
import { createDocumentsRegistryRoutes } from "../apps/api/src/routes/documents-registry.js";
import { createDashboardRoutes } from "../apps/api/src/routes/dashboard.js";
import { canReadNotification } from "../apps/api/src/domain/notification-access.js";
import {
  rotateSourceToken,
  saveExternalLink,
} from "../apps/api/src/domain/accounting.js";
import { createNormalizersService } from "../apps/api/src/services/normalizers.js";
import { handoverFixture } from "./handover-fixture.mjs";

test(
  "Manager records a handover in the browser; invited tenant and worker can review the completed inspection",
  { timeout: 150000 },
  async (t) => {
    const f = handoverFixture(t);
    // HelgeRieder's CC0 meter photograph, already distributed with the project demo.
    const guide = fs.readFileSync("docs/demo-2026-11-05/guide.html", "utf8");
    const photoBytes = Buffer.from(
      guide.match(
        /<img src="data:image\/jpeg;base64,([^"]+)" alt="[^"]*HelgeRieder, CC0\./,
      )[1],
      "base64",
    );
    const base = path.resolve(".local/handover-ui");
    fs.mkdirSync(base, { recursive: true });
    const dir = fs.mkdtempSync(path.join(base, "run-")),
      dist = path.join(dir, "dist");
    const actors = {
      manager: f.manager,
      tenant: f.tenantUser,
      worker: f.worker,
    };
    const cases = Object.fromEntries(
      Object.entries(actors).map(([role, actor]) => [
        role,
        {
          session: {
            token: "fixture-" + role,
            user: { id: actor.id, role, permissions: actor.permissions },
          },
          overview: {
            leases: [
              {
                id: f.lease.id,
                unitId: f.unit.id,
                contractNumber: f.lease.contract_number,
                propertyName: f.property.name,
                unitNumber: f.unit.number,
                tenantName: f.tenant.name,
              },
            ],
            units: [{ id: f.unit.id, number: f.unit.number }],
            team: [],
          },
          tickets: [],
        },
      ]),
    );
    const json = (res, status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const actorOf = (req) => {
      const actor =
        actors[
          (req.headers.authorization ?? "").replace("Bearer fixture-", "")
        ];
      return actor && { ...actor, authSessionId: "fixture-" + actor.id };
    };
    const deps = {
      db: f.db,
      requireAuth: actorOf,
      ok: (res, data) => json(res, 200, data),
      json,
    };
    const routes = createHandoverRoutes(deps);
    const files = new Map();
    const documents = createDocumentsRegistryRoutes({
      ...deps,
      sanitizeFilename: path.basename,
      documentAccessSecret: crypto.randomBytes(32).toString("hex"),
      exchangeEnvironment: "test",
      isSessionActive: async ({ userId, sessionId }) =>
        sessionId === "fixture-" + userId,
      fileStorage: {
        keyFor: (kind, name) => kind + "/" + name,
        put: async ({ key, content }) => files.set(key, content),
        get: async ({ key }) => files.get(key),
        delete: async ({ key }) => files.delete(key),
      },
    });
    const { normalizeNotification } = createNormalizersService({ db: f.db });
    const dashboard = createDashboardRoutes({
      ...deps,
      notFound: (r) => json(r, 404, {}),
      buildDashboardResponse: (actor) => ({
        notifications: f.db
          .listNotificationsForUser(actor.id)
          .map(normalizeNotification)
          .filter((row) => canReadNotification(f.db, actor, row)),
      }),
    });
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        if (
          (await routes(req, res, url)) ||
          (await documents(req, res, url)) ||
          (await dashboard(req, res, url))
        )
          return;
        const file = path.resolve(
          dist,
          "." + (url.pathname === "/" ? "/index.html" : url.pathname),
        );
        if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          /\.m?js$/.test(file)
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(fs.readFileSync(file));
      } catch (error) {
        json(res, 500, { error: error.message });
      }
    });
    let browser;
    t.after(async () => {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    saveExternalLink(f.db, {
      sourceId: f.source.id,
      entityType: "leases",
      externalId: "contract-101",
      localId: f.lease.id,
      version: 1,
    });
    const source = rotateSourceToken(f.db, f.source.id);
    const pdf = fs.readFileSync(
      "apps/api/assets/document-templates/unit-handover.pdf",
    );
    const response = await fetch(
      origin + `/api/integrations/accounting/${f.source.id}/documents`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + source.token,
        },
        body: JSON.stringify({
          name: "Акт передачи А-1.pdf",
          fileName: "handover.pdf",
          mimeType: "application/pdf",
          category: "act",
          contentBase64: pdf.toString("base64"),
          accessLevel: "context",
          externalId: "handover-office-101",
          version: 1,
          issuedOn: new Date().toISOString().slice(0, 10),
          links: [{ entityType: "leases", externalId: "contract-101" }],
        }),
      },
    );
    assert.equal(response.status, 200);
    const { item: act } = await response.json();
    assert.equal(act.source, "one_c");
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    const workspace = path.join(dir, "workspace.jsx").replaceAll("\\", "/");
    fs.writeFileSync(
      workspace,
      `import {createContext,useContext} from "react";
    export const Context=createContext(null),cases=${JSON.stringify(cases)};
    export function useWorkspace(){return useContext(Context)} export const useWorkspaceContext=useWorkspace;`,
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `import React,{useEffect,useState} from "react";import {createRoot} from "react-dom/client";
    import {Context,cases} from "./workspace.jsx";
    import {HandoverWorkspace} from "../../../apps/web/src/features/handovers/HandoverWorkspace.tsx";
    import {NotificationList} from "../../../apps/web/src/features/dashboard/NotificationList.tsx";
    import {NotificationDocumentTarget} from "../../../apps/web/src/app/WorkspaceRouter.tsx";
    import {useNavigationActions} from "../../../apps/web/src/state/actions/navigation.ts";
    import {apiRequest} from "../../../apps/web/src/api/client.ts";
    import {RealtimeProvider} from "../../../apps/web/src/realtime/RealtimeContext.tsx";
    import {SidePanelPlacementProvider} from "../../../apps/web/src/ui/SidePanel.tsx";import "../../../apps/web/src/styles.css";
    function App(){const query=new URLSearchParams(location.search),value=cases[query.get("role")];
      const [overview,setOverview]=useState({...value.overview,notifications:[]}),[handoverNotification,setHandoverNotification]=useState(null);
      const actions=useNavigationActions({...value,overview,setOverview,setHandoverNotification,setAnnouncementNotification:()=>{},setDocumentNotification:()=>{}});
      useEffect(()=>{if(query.has("inbox"))apiRequest("/api/notifications",{token:value.session.token}).then(({items})=>setOverview({...value.overview,notifications:items}));},[]);
      return <Context.Provider value={{...value,overview,...actions,locale:"ru",ui:{noNotifications:"Уведомлений нет"},handoverNotification,setHandoverNotification}}>
        <main>{query.has("inbox")?<><h1>Уведомления</h1><NotificationList/><NotificationDocumentTarget/></>:<HandoverWorkspace/>}</main></Context.Provider>}
    createRoot(document.getElementById("root")).render(<RealtimeProvider><SidePanelPlacementProvider value={innerWidth<760?"bottom":"side"}><App/></SidePanelPlacementProvider></RealtimeProvider>)`,
    );
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      plugins: [
        {
          name: "handover-context",
          enforce: "pre",
          resolveId(source) {
            if (/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))
              return workspace;
          },
        },
      ],
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin),
      },
      build: { outDir: dist },
    });
    browser = await chromium.launch(
      process.env.PLAYWRIGHT_CHANNEL
        ? { channel: process.env.PLAYWRIGHT_CHANNEL }
        : {},
    );
    const page = await browser.newPage({
      viewport: { width: 1180, height: 850 },
      locale: "ru-RU",
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(7500);
    const title = "Передача офиса 101";
    await page.goto(origin + "/?role=manager");
    await page.getByRole("button", { name: "Назначить осмотр" }).click();
    const form = page.getByRole("dialog", { name: "Новый осмотр" });
    await form.getByLabel("Договор и помещение").selectOption(f.lease.id);
    await form.getByLabel("Название осмотра").fill(title);
    await form.getByLabel("Дата и время").fill("2026-12-03T14:00");
    await form.getByRole("checkbox", { name: f.tenantUser.full_name }).check();
    await form.getByRole("checkbox", { name: f.worker.full_name }).check();
    await form
      .getByLabel("Пункты осмотра, каждый с новой строки")
      .fill("Осмотреть узел учёта воды");
    await form.getByRole("button", { name: "Назначить осмотр" }).click();
    const detail = page.getByRole("dialog", { name: title });
    const shot = async (name) => {
      await detail.evaluate((el) =>
        Promise.all(
          el.parentElement
            .getAnimations({ subtree: true })
            .map((a) => a.finished.catch(() => {})),
        ),
      );
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(dir, name + ".png") });
    };
    const tab = (label) => detail.getByRole("tab", { name: label }).click();
    const click = (label) =>
      detail.getByRole("button", { name: label, exact: true }).click();
    const acted = async (label, predicate) => {
      const updated = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          /\/api\/handovers\/[\da-f-]+$/.test(new URL(r.url()).pathname),
      );
      await click(label);
      await updated;
      await page.waitForFunction(
        () => !document.querySelector('[aria-busy="true"][type="submit"]'),
      );
      assert.ok(predicate(), label);
    };
    await detail.getByText(/^Участники ·/).waitFor();
    await shot("01-planned");
    await page.setViewportSize({ width: 390, height: 844 });
    await tab("Чек-лист");
    await detail
      .getByRole("combobox", { name: /^Результат/ })
      .selectOption("defect");
    await detail.getByLabel("Основание записи").fill("Проведён осмотр");
    const inspection = () => f.db.data.handover_inspections[0];
    await acted(
      "Сохранить чек-лист",
      () => inspection().checklist[0].result === "defect",
    );
    await shot("02-mobile-checklist");
    await tab(/Замечания/);
    await click("Добавить замечание");
    await detail
      .getByRole("textbox", { name: "Замечание", exact: true })
      .fill("Проверить пломбу водомера");
    await detail
      .getByLabel("Пункт осмотра")
      .selectOption(inspection().checklist[0].id);
    await detail.getByLabel("Ответственный").selectOption(f.worker.id);
    await detail.getByLabel("Срок устранения").fill("2026-12-04T10:00");
    await detail
      .getByLabel("Загрузить в реестр")
      .setInputFiles({
        name: "Водомер.jpg",
        mimeType: "image/jpeg",
        buffer: photoBytes,
      });
    await page.waitForFunction(() =>
      Boolean(document.querySelector('select[name="document"]')?.value),
    );
    const defect = () => f.db.data.handover_defects[0];
    await acted(
      "Сохранить замечание",
      () => defect().responsibleId === f.worker.id,
    );
    await detail
      .getByRole("heading", { name: "Проверить пломбу водомера" })
      .waitFor();
    await acted("Создать заявку", () => Boolean(defect().ticketId));
    await detail
      .getByRole("img", { name: "Водомер.jpg" })
      .evaluate((img) => img.decode());
    await shot("02-mobile-defect");
    await page.setViewportSize({ width: 1180, height: 850 });
    await shot("03-defect-assigned-ticket");
    await tab("Передача");
    await detail.getByLabel("Комментарий к решению").fill("Осмотр на месте");
    await acted("Завершить осмотр", () => inspection().status === "defects");
    await tab(/Замечания/);
    for (const [result, reason] of [
      ["resolved", "Пломба установлена"],
      ["verified", "Пломба проверена при повторном осмотре"],
    ]) {
      await detail
        .getByRole("textbox", { name: "Комментарий", exact: true })
        .fill(reason);
      await acted("Зафиксировать результат", () => defect().status === result);
      await detail
        .getByText(result === "resolved" ? /Устранено · до/ : /Проверено · до/)
        .waitFor();
    }
    await tab("История");
    await detail.getByText("Пломба проверена при повторном осмотре").waitFor();
    await shot("04-reinspection-history");
    await tab("Передача");
    await detail
      .getByLabel("Комментарий к решению")
      .fill("Контрольный осмотр выполнен");
    await acted(
      "Подтвердить готовность",
      () => inspection().status === "corrected",
    );
    await detail
      .getByLabel("Документ из реестра")
      .selectOption(JSON.stringify({ documentId: act.id, version: 1 }));
    await detail
      .getByLabel("Комментарий к решению")
      .fill("Подписанный акт получен");
    await acted(
      "Зафиксировать подписание акта",
      () => inspection().status === "act_signed",
    );
    await detail
      .getByLabel("Кому и какие ключи переданы")
      .fill("Два ключа переданы арендатору");
    await acted(
      "Зафиксировать передачу ключей",
      () => inspection().status === "keys_transferred",
    );
    await detail.getByText(/Два ключа переданы арендатору/).waitFor();
    await shot("06-signed-keys");
    await detail.getByRole("button", { name: /Акт передачи А-1\.pdf/ }).click();
    const preview = page.getByRole("dialog", { name: "Акт передачи А-1.pdf" });
    const canvas = preview.getByRole("img", { name: /Страница 1 из/ });
    await canvas.waitFor();
    await page.waitForFunction(
      () => document.querySelector(".file-preview-page canvas")?.height > 150,
    );
    await page.screenshot({ path: path.join(dir, "05-source-pdf.png") });
    await preview.getByRole("button", { name: "Закрыть панель" }).click();
    await tab("История");
    await detail
      .getByText("Два ключа переданы арендатору", { exact: true })
      .waitFor();
    await page.screenshot({ path: path.join(dir, "manager-history.png") });
    for (const role of ["tenant", "worker"]) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(origin + "/?role=" + role);
      await page.getByRole("row").filter({ hasText: title }).click();
      await detail
        .getByText(/Ключи переданы ·/)
        .first()
        .waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Назначить осмотр" }).count(),
        0,
      );
      await tab(/Замечания/);
      await detail
        .getByRole("heading", { name: "Проверить пломбу водомера" })
        .waitFor();
      assert.equal(
        await detail
          .getByRole("button", { name: "Добавить замечание" })
          .count(),
        0,
      );
      assert.ok(
        await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      await detail
        .getByRole("img", { name: "Водомер.jpg" })
        .evaluate((img) => img.decode());
      await shot(role + "-defect");
      await page.goto(origin + "/?role=" + role + "&inbox");
      // Same-day updates about one handover are grouped into one card: the
      // newest («готово к передаче») on top, the scheduling note counted in it.
      const grouped = page.getByRole("button", {
        name: /Помещение готово к передаче.*ещё 1 обновление/s,
      });
      await grouped.waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: /Назначен осмотр помещения/ })
          .count(),
        0,
      );
      await page.screenshot({ path: path.join(dir, role + "-inbox.png") });
      await grouped.click();
      await detail
        .getByText(/Ключи переданы ·/)
        .first()
        .waitFor();
      // Opening the card also marks the grouped scheduling note as read.
      for (
        let attempt = 0;
        attempt < 50 &&
        !f.db
          .listNotificationsForUser(actors[role].id)
          .some((row) => row.type === "handover_scheduled" && !row.unread);
        attempt++
      )
        await page.waitForTimeout(100);
      assert.ok(
        f.db
          .listNotificationsForUser(actors[role].id)
          .some((row) => row.type === "handover_scheduled" && !row.unread),
      );
      await shot(role + "-from-notification");
    }
    assert.deepEqual(errors, []);
  },
);
