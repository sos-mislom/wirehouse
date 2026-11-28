import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Native Back preserves drafts, respects the current account and returns through real route history",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/mobile-back-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    t.after(() => {
      assert.ok(
        fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    });
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useBrowserNavigation } from '../../../apps/web/src/navigation.ts';
    import { handleNativeBack, registerNativeBackHandler } from '../../../apps/web/src/platform/native-back.ts';
    import { SidePanel } from '../../../apps/web/src/ui/SidePanel.tsx';
    function Harness() {
      const [route,setRoute]=useState(()=>Object.fromEntries(new URLSearchParams(location.hash.slice(1))));
      const [owner,setOwner]=useState('worker-a');
      const [enabled,setEnabled]=useState(true);
      const [panel,setPanel]=useState(false),[nested,setNested]=useState(false);
      const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
      const [draft,setDraft]=useState('');
      const [bottom,setBottom]=useState(false);
      useBrowserNavigation(route,setRoute,enabled,owner);
      window.fixture={route,owner,setOwner,setEnabled,navigate:setRoute,setPanel,setNested,setDirty,setBusy,back:handleNativeBack,register:registerNativeBackHandler};
      return <>
        <pre data-testid="route">{JSON.stringify(route)}</pre>
        <input aria-label="Черновик страницы" value={draft} onChange={e=>setDraft(e.target.value)}/>
        <button onClick={()=>setRoute({...route,serviceTicket:'record-a',ticket:'record-a'})}>Открыть заявку</button>
        <button onClick={()=>setRoute({...route,serviceTicket:''})}>К списку</button>
        <button onClick={()=>setRoute({...route,section:'chat'})}>Другой раздел</button>
        <button onClick={()=>setBottom(true)}>Ещё</button>
        {bottom&&<SidePanel title="Другие разделы" placement="bottom" onClose={()=>setBottom(false)}><button>Уведомления</button></SidePanel>}
        {panel&&<SidePanel title="Условия работы" onClose={()=>setPanel(false)} dirty={dirty} busy={busy}>
          <input aria-label="Несохранённое значение" value={draft} onChange={e=>setDraft(e.target.value)}/>
          {nested&&<SidePanel title="Вложенная панель" onClose={()=>setNested(false)}>Вложенное содержимое</SidePanel>}
        </SidePanel>}
      </>;
    }
    createRoot(document.getElementById('root')).render(<React.StrictMode><Harness/></React.StrictMode>);
  `,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const server = http.createServer((request, response) => {
      const requested = path.resolve(
        root,
        "." + new URL(request.url, "http://localhost").pathname,
      );
      const selected =
        requested === root ? path.join(root, "index.html") : requested;
      if (
        !selected.startsWith(root + path.sep) ||
        !fs.existsSync(selected) ||
        !fs.statSync(selected).isFile()
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.setHeader(
        "Content-Type",
        selected.endsWith(".js")
          ? "text/javascript"
          : selected.endsWith(".css")
            ? "text/css"
            : "text/html",
      );
      response.end(fs.readFileSync(selected));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function pageFor(
      hash = "section=service&screen=dashboard&serviceTicket=&ticket=",
    ) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(origin + "/#" + hash);
      await page.waitForFunction(() => window.fixture);
      return { context, page, errors };
    }
    await t.test(
      "Record Back returns to the list once and a later opening still has working history",
      async () => {
        const { context, page, errors } = await pageFor();
        try {
          await page
            .getByRole("button", { name: "Открыть заявку", exact: true })
            .click();
          await page.waitForFunction(() => history.state.wirehouseDepth === 1);
          assert.equal(await page.evaluate(() => window.fixture.back()), true);
          await page.waitForFunction(
            () => window.fixture.route.serviceTicket === "",
          );
          assert.equal(await page.evaluate(() => window.fixture.back()), false);
          await page
            .getByRole("button", { name: "Открыть заявку", exact: true })
            .click();
          await page.waitForFunction(() => history.state.wirehouseDepth === 1);
          await page
            .getByRole("button", { name: "К списку", exact: true })
            .click();
          await page.waitForFunction(() => history.state.wirehouseDepth === 0);
          assert.equal(
            await page.evaluate(() => window.fixture.back()),
            false,
            "An explicit close must not reopen the record",
          );
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "A cold-start record has a safe parent even without native browser history",
      async () => {
        const { context, page } = await pageFor(
          "section=service&screen=dashboard&serviceTicket=notification-task&ticket=notification-task",
        );
        try {
          assert.equal(
            await page.evaluate(() => history.state.wirehouseDepth),
            0,
          );
          assert.equal(await page.evaluate(() => window.fixture.back()), true);
          await page.waitForFunction(
            () => window.fixture.route.serviceTicket === "",
          );
          assert.equal(await page.evaluate(() => window.fixture.back()), false);
          assert.equal(
            await page.evaluate(() => history.state.wirehouseDepth),
            0,
          );
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "Dirty and busy panels consume Back before history without losing input",
      async () => {
        const { context, page } = await pageFor();
        try {
          await page
            .getByRole("button", { name: "Открыть заявку", exact: true })
            .click();
          await page.evaluate(() => {
            window.fixture.setPanel(true);
            window.fixture.setDirty(true);
          });
          await page
            .getByRole("textbox", {
              name: "Несохранённое значение",
              exact: true,
            })
            .fill("Сохранить этот черновик");
          assert.equal(await page.evaluate(() => window.fixture.back()), true);
          await page
            .getByText("Закрыть без сохранения изменений?", { exact: true })
            .waitFor();
          assert.equal(
            await page
              .getByRole("textbox", {
                name: "Несохранённое значение",
                exact: true,
              })
              .inputValue(),
            "Сохранить этот черновик",
          );
          assert.equal(
            await page.evaluate(() => window.fixture.route.serviceTicket),
            "record-a",
          );
          await page.evaluate(() => window.fixture.back());
          await page
            .getByText("Закрыть без сохранения изменений?", { exact: true })
            .waitFor({ state: "hidden" });
          await page.evaluate(() => {
            window.fixture.setDirty(false);
            window.fixture.setBusy(true);
          });
          await page.evaluate(() => window.fixture.back());
          assert.equal(
            await page
              .getByRole("dialog", { name: "Условия работы", exact: true })
              .count(),
            1,
            JSON.stringify(
              await page.locator("[data-ui-side-panel]").evaluateAll((nodes) =>
                nodes.map((node) => ({
                  text: node.textContent,
                  inert: node.inert,
                })),
              ),
            ),
          );
          await page.evaluate(() => window.fixture.setBusy(false));
          await page.evaluate(() => window.fixture.back());
          await page
            .getByRole("dialog", { name: "Условия работы", exact: true })
            .waitFor({ state: "hidden" });
          assert.equal(
            await page
              .getByRole("textbox", { name: "Черновик страницы", exact: true })
              .inputValue(),
            "Сохранить этот черновик",
          );
          assert.equal(
            await page.evaluate(() => window.fixture.route.serviceTicket),
            "record-a",
          );
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "Only the top nested panel closes and unmounted Back handlers are removed",
      async () => {
        const { context, page } = await pageFor();
        try {
          await page.evaluate(() => {
            window.fixture.setPanel(true);
            window.fixture.setNested(true);
          });
          await page
            .getByRole("dialog", { name: "Вложенная панель", exact: true })
            .waitFor();
          const before = await page
            .locator("[data-ui-side-panel]")
            .evaluateAll((nodes) =>
              nodes.map((node) => ({
                text: node.textContent,
                inert: node.inert,
              })),
            );
          assert.equal(
            before.find((x) => x.text.includes("Вложенное содержимое")).inert,
            false,
            "Nested top panel must accept input",
          );
          assert.equal(
            before.find((x) => x.text === "Условия работы").inert,
            true,
            "Only the panel behind the top layer is inert",
          );
          assert.equal(
            await page
              .getByRole("heading", { name: "Вложенная панель", exact: true })
              .evaluate((node) => document.activeElement === node),
            true,
          );
          await page.evaluate(() => window.fixture.back());
          await page
            .getByRole("dialog", { name: "Вложенная панель", exact: true })
            .waitFor({ state: "hidden" });
          assert.equal(
            await page
              .getByRole("dialog", { name: "Условия работы", exact: true })
              .count(),
            1,
            JSON.stringify({
              before,
              after: await page
                .locator("[data-ui-side-panel]")
                .evaluateAll((nodes) =>
                  nodes.map((node) => ({
                    text: node.textContent,
                    inert: node.inert,
                  })),
                ),
            }),
          );
          assert.equal(
            await page
              .locator("[data-ui-side-panel]")
              .evaluate((node) => node.inert),
            false,
          );
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "hidden",
            "Parent still owns the scroll lock",
          );
          await page.evaluate(() => window.fixture.back());
          await page
            .getByRole("dialog", { name: "Условия работы", exact: true })
            .waitFor({ state: "hidden" });
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
          assert.equal(
            await page
              .evaluate(() => {
                let ran = 0;
                const remove = window.fixture.register(() => {
                  ran++;
                  return true;
                }, 99);
                remove();
                return { handled: window.fixture.back(), ran };
              })
              .then((x) => JSON.stringify(x)),
            JSON.stringify({ handled: false, ran: 0 }),
          );
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "Bottom sheets restore their trigger after native Back without changing the route",
      async () => {
        const { context, page } = await pageFor();
        try {
          const trigger = page.getByRole("button", {
            name: "Ещё",
            exact: true,
          });
          await trigger.click();
          const dialog = page.getByRole("dialog", {
            name: "Другие разделы",
            exact: true,
          });
          await dialog.waitFor();
          await dialog.evaluate(async (node) => {
            await Promise.all(
              node.getAnimations().map((animation) => animation.finished),
            );
          });
          const geometry = await dialog.boundingBox();
          assert.ok(
            geometry && geometry.y > 0 && geometry.y + geometry.height <= 845,
          );
          assert.equal(await page.evaluate(() => window.fixture.back()), true);
          await dialog.waitFor({ state: "hidden" });
          assert.equal(
            await trigger.evaluate((node) => document.activeElement === node),
            true,
          );
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
          assert.equal(
            await page.evaluate(() => window.fixture.route.section),
            "service",
          );
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "A new account and a new login establish a fresh history floor",
      async () => {
        const { context, page } = await pageFor();
        try {
          await page
            .getByRole("button", { name: "Открыть заявку", exact: true })
            .click();
          await page.waitForFunction(() => history.state.wirehouseDepth === 1);
          await page.evaluate(() => {
            window.fixture.setOwner("tenant-b");
            window.fixture.navigate({
              section: "leases",
              screen: "dashboard",
              serviceTicket: "",
              ticket: "",
            });
          });
          await page.waitForFunction(
            () =>
              history.state.wirehouseOwner === "tenant-b" &&
              history.state.wirehouseDepth === 0,
          );
          assert.equal(await page.evaluate(() => window.fixture.back()), false);
          assert.equal(
            await page.evaluate(() => window.fixture.route.section),
            "leases",
          );
          await page.evaluate(() => window.fixture.setEnabled(false));
          await page.waitForTimeout(30);
          await page.evaluate(() => window.fixture.setEnabled(true));
          await page.waitForFunction(() => history.state.wirehouseDepth === 0);
          assert.equal(await page.evaluate(() => window.fixture.back()), false);
        } finally {
          await context.close();
        }
      },
    );
  },
);
