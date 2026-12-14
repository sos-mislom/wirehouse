import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test("Reading review keeps its mobile action visible and accepted anomalies retain facts without a pending instruction", { timeout: 90000 }, async (t) => {
  const base = path.resolve(".local/reading-review-tests");
  fs.mkdirSync(base, { recursive: true });
  const directory = fs.mkdtempSync(path.join(base, "run-")), dist = path.join(directory, "dist");
  let browser, server;
  t.after(async () => {
    await browser?.close();
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    // Retain local screenshots for whole-frame review, never production evidence.
  });
  const originalVersion = "2026-11-30T05:00:00.000Z", reason = "Значение сверено с фотографией; отклонение подтверждено.";
  const transferredAt = "2026-11-30T05:02:00.000Z";
  let chosenStatus = "pending", delivery = "none", submission, requests = [];
  const data = () => ({
    meters: [{ id: "meter", name: "Водомер ХВС А-101", propertyId: "property", unitId: "unit", resource: "water", scope: "individual", active: true, tariff: 95, coefficient: 1, digits: 5, decimalPlaces: 3, initialValue: 70 }],
    periods: [{ id: "period", name: "Ноябрь 2026", propertyId: "property", startsOn: "2026-11-01", endsOn: "2026-11-30", photoRequired: true, thresholdPercent: 50 }],
    submissions: [submission], readings: [], accounts: [],
  });
  const reset = () => {
    requests = [];
    submission = { id: "submission", meterId: "meter", periodId: "period", propertyId: "property", value: 70.812, previous: 70, consumption: 0.812, status: chosenStatus, anomaly: true, reason: chosenStatus === "pending" ? "" : reason, photoDocumentId: "photo", submittedBy: "tenant", reviewedBy: chosenStatus === "pending" ? null : "engineer", reviewedAt: chosenStatus === "pending" ? null : "2026-11-30T05:01:00.000Z", sourceId: delivery === "local" ? null : "native-source", accountingTransferredAt: delivery === "applied" ? transferredAt : null, updatedAt: originalVersion, createdAt: originalVersion };
  };
  server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (request.method === "GET" && pathname === "/api/readings") {
      response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(data())); return;
    }
    if (request.method === "GET" && pathname === "/api/documents/photo/file") {
      response.setHeader("Content-Type", "image/svg+xml");
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="900"><rect width="640" height="900" fill="#dde6ea"/><text x="50" y="450" font-size="72">70.812</text></svg>'); return;
    }
    if (request.method === "POST" && pathname === "/api/readings/submissions/submission/review") {
      let text = ""; for await (const chunk of request) text += chunk;
      const body = JSON.parse(text); requests.push({ pathname, body });
      submission = { ...submission, status: body.accepted ? "accepted" : "rejected", reason: body.reason, reviewedBy: "engineer", reviewedAt: "2026-11-30T05:01:00.000Z", updatedAt: "2026-11-30T05:01:00.000Z" };
      response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ item: submission })); return;
    }
    const file = path.resolve(dist, "." + pathname), selected = file === dist ? path.join(dist, "index.html") : file;
    if (!selected.startsWith(dist + path.sep) || !fs.existsSync(selected) || !fs.statSync(selected).isFile()) { response.writeHead(404); response.end(); return; }
    response.setHeader("Content-Type", selected.endsWith(".js") ? "text/javascript" : selected.endsWith(".css") ? "text/css" : "text/html"); response.end(fs.readFileSync(selected));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  fs.writeFileSync(path.join(directory, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>');
  const workspace = path.join(directory, "workspace.jsx").replaceAll("\\", "/");
  fs.writeFileSync(workspace, `export function useWorkspace(){return {session:{token:'isolated-component-token',user:{id:'engineer',role:'manager',permissions:['workspace.read','readings.review']}},overview:{properties:[{id:'property',name:'Логопарк'}],units:[{id:'unit',number:'А-101'}]},refreshWorkspace:async()=>{},readingNotification:null,setReadingNotification:()=>{}}}`);
  fs.writeFileSync(path.join(directory, "entry.jsx"), `import React from'react';import{createRoot}from'react-dom/client';import{ReadingsWorkspace}from'../../../apps/web/src/features/business/ReadingsWorkspace.tsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';import{SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';import'../../../apps/web/src/styles.css';createRoot(document.getElementById('root')).render(<RealtimeProvider><SidePanelPlacementProvider value={matchMedia('(max-width:1080px)').matches?'bottom':'side'}><main><ReadingsWorkspace/></main></SidePanelPlacementProvider></RealtimeProvider>);`);
  await build({ root: directory, configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" }, plugins: [{ name: "own-reading-review-context", enforce: "pre", resolveId(source) { if (/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source)) return workspace; } }], define: { "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin) }, build: { outDir: dist } });
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {});
  const cases = [
    { status: "pending", delivery: "none" },
    { status: "accepted", delivery: "pending" },
    { status: "accepted", delivery: "applied" },
    { status: "accepted", delivery: "local" },
    { status: "rejected", delivery: "none" },
  ];
  for (const width of [390, 1120]) for (const example of cases) {
    const { status } = example;
    await t.test(`${width}px ${status} ${example.delivery}`, async () => {
      chosenStatus = status; delivery = example.delivery; reset();
      const context = await browser.newContext({ viewport: { width, height: 844 }, locale: "ru-RU" }), page = await context.newPage();
      page.setDefaultTimeout(10000); const errors = []; page.on("pageerror", e => errors.push(e.message));
      try {
        await page.goto(origin);
        const row = page.getByRole("region", { name: "Показания", exact: true }).getByRole("row").filter({ hasText: "Водомер ХВС А-101" });
        await row.waitFor(); await row.click();
        const panel = page.getByRole("dialog", { name: "Водомер ХВС А-101", exact: true }); await panel.waitFor();
        const photo = panel.getByRole("img", { name: "Фотография прибора, прикреплённая к показанию", exact: true }); await photo.waitFor(); await photo.evaluate(img => img.decode());
        await panel.evaluate(el => Promise.all(el.parentElement.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
        await page.evaluate(() => document.fonts.ready);
        const history = panel.getByRole('list', { name: "Статусы показания", exact: true });
        await history.getByText("Отправлено", { exact: true }).waitFor();
        await history.getByText(({pending:"На проверке",accepted:"Принято",rejected:"Отклонено"})[status], { exact: true }).waitFor();
        const submitted = history.getByRole("listitem").filter({has: page.getByText("Отправлено", {exact:true})});
        const queued = history.getByRole("listitem").filter({has: page.getByText("На проверке", {exact:true})});
        assert.equal(await submitted.locator("time").getAttribute("datetime"), originalVersion);
        assert.equal(await queued.count(), 1, "The review step remains in the history after a decision");
        if (status !== "pending") assert.equal(await queued.locator("time").getAttribute("datetime"), originalVersion);
        assert.equal(await history.getByText("Передано в 1С", { exact: true }).count(), delivery === "applied" ? 1 : 0);
        assert.equal(await history.getByText("Ожидает передачи", { exact: true }).count(), status === "accepted" && delivery === "pending" ? 1 : 0);
        if (delivery === "applied") {
          assert.equal(await row.getByText("Передано в 1С", { exact: true }).count(), 1);
          assert.equal(await history.locator(`time[datetime="${transferredAt}"]`).count(), 1);
          assert.equal(await history.getByText("Принято", { exact: true }).count(), 1);
          const labelBox = await history.getByText("Передано в 1С", { exact: true }).boundingBox();
          const timeBox = await history.locator(`time[datetime="${transferredAt}"]`).boundingBox();
          assert.ok(labelBox && timeBox);
          if (width === 390) {
            const eventBox = await history.getByRole('listitem').last().boundingBox();
            const sentTimeBox = await submitted.locator("time").boundingBox();
            const historyBox = await history.boundingBox();
            assert.ok(eventBox && sentTimeBox && historyBox);
            assert.ok(timeBox.x > labelBox.x + labelBox.width && Math.abs((timeBox.x + timeBox.width) - (eventBox.x + eventBox.width)) <= 0.01, "Mobile date is separate and aligned to the right of its event");
            assert.ok(Math.abs((sentTimeBox.x + sentTimeBox.width) - (timeBox.x + timeBox.width)) <= 0.01, "Mobile event dates share their right edge");
            assert.ok(timeBox.height <= 17 && historyBox.height <= 4 * 21 + 3 * 8, "Four distinct events fit in four compact rows separated by the 8px gap");
          } else {
            const sentBox = await history.getByText('Отправлено', { exact: true }).boundingBox();
            assert.ok(sentBox && labelBox.x > sentBox.x && Math.abs(labelBox.y - sentBox.y) <= 0.01, "Desktop events form one horizontal row");
            assert.ok(timeBox.y >= labelBox.y + labelBox.height - 0.01, "Desktop event dates sit below their labels");
          }
        }
        const action = panel.getByRole("button", { name: "Сохранить решение", exact: true });
        if (status === "pending") {
          await panel.getByText("Решение требует обоснования проверяющего.", { exact: false }).waitFor();
          const box = await action.boundingBox(); assert.ok(box && box.y >= 0 && box.y + box.height <= 844.01, "Review action is visible before scrolling the photo/form body");
          assert.equal(await action.evaluate(el => el.closest('.ui-side-panel__footer') !== null), true);
          assert.equal(await panel.locator('.ui-side-panel__body').evaluate(el => el.scrollTop), 0);
          assert.equal(await action.evaluate(el => el.form?.id === el.getAttribute('form')), true, "Footer button is associated with the original review form");
          const explanation = panel.getByRole("textbox", { name: "Обоснование", exact: true });
          await action.click();
          assert.equal(requests.length, 0, "Blank anomaly reason is still blocked by native HTML validation");
          assert.equal(await explanation.evaluate(el => el.validity.valueMissing), true);
          await explanation.fill(reason);
          const decision = panel.getByRole("combobox", { name: "Решение по показанию", exact: true });
          assert.equal(await decision.inputValue(), "", "No decision is preselected for an anomalous reading");
          await action.click();
          assert.equal(requests.length, 0, "Saving without an explicit decision is blocked");
          assert.equal(await decision.evaluate(el => el.validity.valueMissing), true);
          await decision.selectOption("true");
          await page.screenshot({ path: path.join(directory, `pending-action-${width}.png`), fullPage: true });
          await action.click();
          await panel.getByText("Решение: " + reason, { exact: true }).waitFor();
          assert.equal(await action.count(), 0); assert.equal(await panel.getByText(/Решение требует обоснования проверяющего/).count(), 0);
          assert.deepEqual(requests, [{ pathname: "/api/readings/submissions/submission/review", body: { updatedAt: originalVersion, accepted: true, reason } }]);
        } else {
          assert.equal(await action.count(), 0);
          assert.equal(await panel.getByRole("combobox", { name: "Решение по показанию", exact: true }).count(), 0);
          assert.equal(await panel.getByText(/Решение требует обоснования проверяющего/).count(), 0);
          await panel.getByText("Решение: " + reason, { exact: true }).waitFor();
          assert.ok((await panel.innerText()).includes("Отклонение расхода."));
          assert.ok((await panel.innerText()).includes(status === "accepted" ? "Показание принято." : "Показание отклонено."));
          await page.screenshot({ path: path.join(directory, `${status}-${delivery}-${width}.png`), fullPage: true });
          assert.equal(requests.length, 0);
        }
        assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  }
});
