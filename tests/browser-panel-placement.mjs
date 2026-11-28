import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Personal panel placement is inherited across portals without changing manager defaults",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/panel-placement-tests");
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
    import{SidePanel,SidePanelPlacementProvider}from'../../../apps/web/src/ui/SidePanel.tsx';
    import{Button,Input}from'../../../apps/web/src/ui/index.tsx';
    import'../../../apps/web/src/styles.css';
    function Fixture(){
      const[shown,setShown]=useState(''),[nested,setNested]=useState(false),[placement,setPlacement]=useState('bottom'),[draft,setDraft]=useState('');
      window.fixture={setPlacement};
      const close=()=>{setShown('');setNested(false)};
      return <><Button onClick={()=>setShown('manager')}>Карточка управляющего</Button>
        {shown==='manager'&&<SidePanel title="Панель управляющего" onClose={close}><Button>Действие</Button></SidePanel>}
        <SidePanelPlacementProvider value={placement}>
          <Button onClick={()=>setShown('personal')}>Личная карточка</Button>
          <Button onClick={()=>setShown('explicit')}>Явная боковая панель</Button>
          {(shown==='personal'||shown==='explicit')&&<SidePanel title="Личная панель" placement={shown==='explicit'?'side':undefined} onClose={close}>
            <label>Черновик<Input value={draft} onChange={e=>setDraft(e.target.value)}/></label>
            <Button onClick={()=>setNested(true)}>Открыть вложенную</Button>
            {nested&&<SidePanel title="Вложенная панель" onClose={()=>setNested(false)}><Button>Выбрать</Button></SidePanel>}
          </SidePanel>}
        </SidePanelPlacementProvider>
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
    const origin = `http://127.0.0.1:${server.address().port}`;
    const placementOf = (dialog) =>
      dialog.evaluate(
        (node) => node.closest("[data-panel-placement]").dataset.panelPlacement,
      );
    async function scenario(run) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(origin);
        await page.waitForFunction(() => window.fixture);
        await run(page);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    await t.test(
      "An unwrapped manager panel keeps the side default",
      async () =>
        scenario(async (page) => {
          await page
            .getByRole("button", { name: "Карточка управляющего", exact: true })
            .click();
          const dialog = page.getByRole("dialog", {
            name: "Панель управляющего",
            exact: true,
          });
          await dialog.waitFor();
          assert.equal(await placementOf(dialog), "side");
        }),
    );
    await t.test(
      "A personal bottom default reaches nested portal panels and preserves Back focus",
      async () =>
        scenario(async (page) => {
          await page
            .getByRole("button", { name: "Личная карточка", exact: true })
            .click();
          const parent = page.getByRole("dialog", {
            name: "Личная панель",
            exact: true,
          });
          await parent.waitFor();
          assert.equal(await placementOf(parent), "bottom");
          const box = await parent.boundingBox();
          assert.ok(box.y > 0 && box.y + box.height <= 844);
          const opener = page.getByRole("button", {
            name: "Открыть вложенную",
            exact: true,
          });
          await opener.click();
          const child = page.getByRole("dialog", {
            name: "Вложенная панель",
            exact: true,
          });
          await child.waitFor();
          assert.equal(await placementOf(child), "bottom");
          await page.keyboard.press("Escape");
          await child.waitFor({ state: "hidden" });
          assert.equal(
            await opener.evaluate((node) => node === document.activeElement),
            true,
          );
          assert.equal(await placementOf(parent), "bottom");
        }),
    );
    await t.test(
      "An explicit side placement wins without changing the nested provider default",
      async () =>
        scenario(async (page) => {
          await page
            .getByRole("button", { name: "Явная боковая панель", exact: true })
            .click();
          const parent = page.getByRole("dialog", {
            name: "Личная панель",
            exact: true,
          });
          await parent.waitFor();
          assert.equal(await placementOf(parent), "side");
          await page
            .getByRole("button", { name: "Открыть вложенную", exact: true })
            .click();
          const child = page.getByRole("dialog", {
            name: "Вложенная панель",
            exact: true,
          });
          await child.waitFor();
          assert.equal(await placementOf(child), "bottom");
        }),
    );
    await t.test(
      "Changing the inherited placement preserves the open panel, draft, and focus",
      async () =>
        scenario(async (page) => {
          await page
            .getByRole("button", { name: "Личная карточка", exact: true })
            .click();
          const dialog = page.getByRole("dialog", {
            name: "Личная панель",
            exact: true,
          });
          await dialog.waitFor();
          const input = page.getByLabel("Черновик", { exact: true });
          await input.fill("Несохраненный комментарий");
          const previousId = await dialog.getAttribute("aria-labelledby");
          await page.evaluate(() => window.fixture.setPlacement("side"));
          await page.waitForFunction(() =>
            document.querySelector('[data-panel-placement="side"]'),
          );
          assert.equal(
            await dialog.getAttribute("aria-labelledby"),
            previousId,
          );
          assert.equal(await input.inputValue(), "Несохраненный комментарий");
          assert.equal(
            await input.evaluate((node) => node === document.activeElement),
            true,
          );
          assert.equal(await page.locator("[data-ui-side-panel]").count(), 1);
          await page.evaluate(() => window.fixture.setPlacement("bottom"));
          await page.waitForFunction(() =>
            document.querySelector('[data-panel-placement="bottom"]'),
          );
          assert.equal(await input.inputValue(), "Несохраненный комментарий");
          assert.equal(
            await input.evaluate((node) => node === document.activeElement),
            true,
          );
        }),
    );
  },
);
