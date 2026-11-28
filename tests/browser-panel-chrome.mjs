import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Panel header controls remain inside the active modal boundary",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/panel-chrome-tests");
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
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{SidePanel}from'../../../apps/web/src/ui/SidePanel.tsx';
    import{Button}from'../../../apps/web/src/ui/index.tsx';
    import'../../../apps/web/src/styles.css';
    function Fixture(){
      const[shown,setShown]=useState(false),[mode,setMode]=useState('Уведомления'),[nested,setNested]=useState(false),[background,setBackground]=useState(0);
      window.fixture={mode,background};
      const chrome=<header style={{height:60,display:'flex',justifyContent:'flex-end',gap:8,background:'white'}}>
        <Button onClick={()=>mode==='Уведомления'?setShown(false):setMode('Уведомления')}>Колокольчик</Button>
        <Button onClick={()=>mode==='Профиль'?setShown(false):setMode('Профиль')}>Аватар</Button>
      </header>;
      return <><Button onClick={()=>{setMode('Уведомления');setShown(true)}}>Открыть уведомления</Button>
        <Button onClick={()=>setBackground(v=>v+1)}>Фоновое действие</Button>
        {shown&&<SidePanel title={mode} placement="bottom" chrome={chrome} onClose={()=>setShown(false)}>
          <Button onClick={()=>setNested(true)}>Открыть вложенную</Button><Button>Последнее действие</Button>
          {nested&&<SidePanel title="Вложенная форма" placement="bottom" onClose={()=>setNested(false)}><Button>Дочернее действие</Button></SidePanel>}
        </SidePanel>}
      </>;
    }createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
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
    async function scenario(run, motion = "reduce") {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: motion,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page
          .getByRole("button", { name: "Открыть уведомления", exact: true })
          .click();
        await run(page);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    await t.test(
      "Repeated header tap closes the one correctly labelled dialog and restores its trigger",
      () =>
        scenario(async (page) => {
          const dialog = page.getByRole("dialog", {
            name: "Уведомления",
            exact: true,
          });
          await dialog.waitFor();
          assert.equal(await page.getByRole("dialog").count(), 1);
          assert.equal(await dialog.getAttribute("aria-modal"), "true");
          assert.equal(
            await page.locator("#root").evaluate((node) => node.inert),
            true,
          );
          assert.equal(
            await dialog.locator(".ui-side-panel").getAttribute("role"),
            null,
          );
          assert.equal(
            (await dialog.locator(".ui-side-panel__chrome").boundingBox()).y,
            0,
          );
          await dialog
            .getByRole("button", { name: "Колокольчик", exact: true })
            .click();
          await dialog.waitFor({ state: "hidden" });
          assert.equal(
            await page.locator("#root").evaluate((node) => node.inert),
            false,
          );
          assert.equal(
            await page
              .getByRole("button", { name: "Открыть уведомления", exact: true })
              .evaluate((node) => node === document.activeElement),
            true,
          );
        }),
    );
    await t.test(
      "Bell/profile switch changes the modal content while background actions remain inert",
      () =>
        scenario(async (page) => {
          await page
            .getByRole("button", { name: "Аватар", exact: true })
            .click();
          await page
            .getByRole("dialog", { name: "Профиль", exact: true })
            .waitFor();
          assert.equal(
            await page
              .getByRole("heading", { name: "Профиль", exact: true })
              .count(),
            1,
          );
          assert.equal(
            await page.locator("#root").evaluate((node) => node.inert),
            true,
          );
          await page
            .getByRole("button", { name: "Колокольчик", exact: true })
            .click();
          await page
            .getByRole("dialog", { name: "Уведомления", exact: true })
            .waitFor();
          assert.equal(await page.evaluate(() => window.fixture.background), 0);
        }),
    );
    await t.test(
      "Focus includes modal chrome; a nested form blocks it and restores parent focus",
      () =>
        scenario(async (page) => {
          const bell = page.getByRole("button", {
            name: "Колокольчик",
            exact: true,
          });
          const last = page.getByRole("button", {
            name: "Последнее действие",
            exact: true,
          });
          await last.focus();
          await page.keyboard.press("Tab");
          assert.equal(
            await bell.evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Shift+Tab");
          assert.equal(
            await last.evaluate((node) => node === document.activeElement),
            true,
          );
          const opener = page.getByRole("button", {
            name: "Открыть вложенную",
            exact: true,
          });
          await opener.click();
          const child = page.getByRole("dialog", {
            name: "Вложенная форма",
            exact: true,
          });
          await child.waitFor();
          assert.equal(
            await page
              .locator(".ui-side-panel__chrome")
              .evaluate((node) => node.closest("[data-ui-side-panel]").inert),
            true,
          );
          await assert.rejects(bell.click({ timeout: 250 }));
          assert.equal(
            await page.evaluate(() => window.fixture.mode),
            "Уведомления",
          );
          await page.keyboard.press("Escape");
          await child.waitFor({ state: "hidden" });
          assert.equal(
            await opener.evaluate((node) => node === document.activeElement),
            true,
          );
          assert.equal(
            await page
              .locator(".ui-side-panel__chrome")
              .evaluate((node) => node.closest("[data-ui-side-panel]").inert),
            false,
          );
          await bell.click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        }),
    );
    await t.test(
      "Chrome is outside the translating surface and cannot act during its exit",
      () =>
        scenario(async (page) => {
          await page.waitForFunction(
            () => document.getAnimations().length === 0,
          );
          const chrome = page.locator(".ui-side-panel__chrome");
          assert.equal(
            await chrome.evaluate(
              (node) =>
                node.parentElement.matches("[data-ui-side-panel]") &&
                !node.closest(".ui-side-panel"),
            ),
            true,
          );
          assert.equal(
            await chrome.evaluate((node) => getComputedStyle(node).transform),
            "none",
          );
          await page
            .getByRole("button", { name: "Закрыть панель", exact: true })
            .evaluate((node) => node.click());
          assert.equal(
            await page.locator('[data-panel-state="closing"]').count(),
            1,
          );
          await page
            .getByRole("button", { name: "Аватар", exact: true })
            .evaluate((node) => node.click());
          assert.equal(
            await page.evaluate(() => window.fixture.mode),
            "Уведомления",
          );
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        }, "no-preference"),
    );
  },
);
