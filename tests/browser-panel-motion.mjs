import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Panel motion preserves modal ownership until dismissal completes",
  { timeout: 90000 },
  async (t) => {
    const base = path.resolve(".local/panel-motion-tests");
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
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{SidePanel}from'../../../apps/web/src/ui/SidePanel.tsx';
    import{Button,Input}from'../../../apps/web/src/ui/index.tsx';
    import'../../../apps/web/src/styles.css';
    function Fixture(){
      const[shown,setShown]=useState(false),[nested,setNested]=useState(false),[controlled,setControlled]=useState(false);
      const[placement,setPlacement]=useState('side'),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
      const[calls,setCalls]=useState(0),[draft,setDraft]=useState('');
      window.fixture={setShown,setControlled,setDirty,setBusy,setPlacement,calls,dirty,busy};
      return <><div className="ui-actions"><Button onClick={()=>{setPlacement('side');setShown(true)}}>Открыть карточку</Button>
      <Button onClick={()=>{setPlacement('bottom');setShown(true)}}>Открыть меню</Button>
      <Button onClick={()=>setControlled(true)}>Открыть управляемую панель</Button></div>
      {shown&&<SidePanel title="Карточка задания" placement={placement} dirty={dirty} busy={busy} onClose={()=>{setCalls(v=>v+1);setShown(false)}}>
        <div className="business-form"><label>Комментарий<Input value={draft} onChange={e=>setDraft(e.target.value)}/></label>
        <div className="ui-actions"><Button onClick={()=>setNested(true)}>Открыть вложенную</Button>
        <Button variant="primary" onClick={()=>setShown(false)}>Сохранить</Button></div></div>
        {nested&&<SidePanel title="Условия работы" placement="bottom" onClose={()=>setNested(false)}><Button>Выбрать</Button></SidePanel>}
      </SidePanel>}
      <SidePanel title="Управляемая панель" open={controlled} onClose={()=>setControlled(false)}><Button>Действие</Button></SidePanel>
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
    const artifacts = process.env.PANEL_MOTION_ARTIFACTS;
    if (artifacts) fs.mkdirSync(artifacts, { recursive: true });
    async function scenario(options, run) {
      const context = await browser.newContext(options);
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
    for (const placement of ["side", "bottom"]) {
      await t.test(
        `${placement}: entrance and exit finish before unlocking the underlying page`,
        async () =>
          scenario(
            {
              viewport: {
                width: placement === "side" ? 1440 : 390,
                height: 844,
              },
            },
            async (page) => {
              const trigger = page.getByRole("button", {
                name:
                  placement === "side" ? "Открыть карточку" : "Открыть меню",
                exact: true,
              });
              await trigger.click();
              const dialog = page.getByRole("dialog", {
                name: "Карточка задания",
                exact: true,
              });
              await dialog.waitFor();
              const entry = await dialog.evaluate((node) =>
                node.getAnimations().map((a) => a.effect.getTiming()),
              );
              assert.ok(entry.some((a) => a.duration === 240));
              await page.waitForFunction(
                () =>
                  document
                    .getAnimations()
                    .filter((a) =>
                      a.effect.target.matches(
                        "[data-ui-side-panel],.ui-side-panel",
                      ),
                    ).length === 0,
              );
              if (artifacts)
                await page.screenshot({
                  path: path.join(artifacts, `${placement}-open.png`),
                  fullPage: true,
                });
              await page.evaluate(() =>
                document
                  .querySelector('.ui-side-panel [aria-label="Закрыть панель"]')
                  .click(),
              );
              assert.equal(
                await page.locator('[data-panel-state="closing"]').count(),
                1,
              );
              assert.equal(
                await page.evaluate(() => document.body.style.overflow),
                "hidden",
              );
              assert.equal(await page.evaluate(() => window.fixture.calls), 0);
              const exit = await dialog.evaluate((node) =>
                node.getAnimations().map((a) => a.effect.getTiming()),
              );
              assert.ok(exit.some((a) => a.duration === 160));
              await page.waitForTimeout(60);
              const sample = await dialog.evaluate((node) => ({
                transform: getComputedStyle(node).transform,
                opacity: getComputedStyle(node.parentElement).opacity,
              }));
              assert.notEqual(sample.transform, "none");
              assert.ok(
                Number(sample.opacity) > 0 && Number(sample.opacity) < 1,
              );
              await dialog.waitFor({ state: "hidden" });
              assert.equal(await page.evaluate(() => window.fixture.calls), 1);
              assert.equal(
                await page.evaluate(() => document.body.style.overflow),
                "",
              );
              assert.equal(
                await trigger.evaluate(
                  (node) => node === document.activeElement,
                ),
                true,
              );
              assert.deepEqual(
                await page.evaluate(() =>
                  document
                    .getAnimations()
                    .filter((a) =>
                      a.effect.target.matches(
                        "[data-ui-side-panel],.ui-side-panel",
                      ),
                    )
                    .map((a) => ({
                      type: a.constructor.name,
                      target: a.effect.target.className,
                      frames: a.effect.getKeyframes(),
                      timing: a.effect.getTiming(),
                    })),
                ),
                [],
              );
            },
          ),
      );
    }
    await t.test(
      "Nested exit consumes repeated Back and restores the parent focus and scroll lock",
      async () =>
        scenario({ viewport: { width: 390, height: 844 } }, async (page) => {
          await page
            .getByRole("button", { name: "Открыть карточку", exact: true })
            .click();
          const opener = page.getByRole("button", {
            name: "Открыть вложенную",
            exact: true,
          });
          await opener.click();
          const child = page.getByRole("dialog", {
            name: "Условия работы",
            exact: true,
          });
          await child.waitFor();
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
          assert.equal(await page.locator("[data-ui-side-panel]").count(), 2);
          assert.equal(
            await page.evaluate(
              () => document.querySelector("[data-ui-side-panel]").inert,
            ),
            true,
          );
          await child.waitFor({ state: "hidden" });
          assert.equal(
            await page
              .getByRole("dialog", { name: "Карточка задания", exact: true })
              .count(),
            1,
          );
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "hidden",
          );
          assert.equal(
            await opener.evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Escape");
          await page
            .locator("[data-ui-side-panel]")
            .waitFor({ state: "detached" });
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
        }),
    );
    await t.test(
      "Dirty/busy checks precede exit and successful actions unmount immediately",
      async () =>
        scenario({ viewport: { width: 390, height: 844 } }, async (page) => {
          await page
            .getByRole("button", { name: "Открыть карточку", exact: true })
            .click();
          await page
            .getByLabel("Комментарий", { exact: true })
            .fill("Сохранённый черновик");
          await page.evaluate(() => window.fixture.setDirty(true));
          await page.waitForFunction(() => window.fixture.dirty === true);
          await page.keyboard.press("Escape");
          await page
            .getByText("Закрыть без сохранения изменений?", { exact: true })
            .waitFor();
          assert.equal(await page.evaluate(() => document.activeElement.textContent), "Продолжить редактирование");
          assert.equal(
            await page.locator('[data-panel-state="closing"]').count(),
            0,
          );
          await page
            .getByRole("button", {
              name: "Продолжить редактирование",
              exact: true,
            })
            .click();
          const comment = page.getByLabel("Комментарий", { exact: true });
          assert.equal(await comment.inputValue(), "Сохранённый черновик");
          assert.equal(await comment.evaluate((node) => node === document.activeElement), true);
          await page.evaluate(() => window.fixture.setBusy(true));
          await page.waitForFunction(
            () =>
              document.querySelector(
                '.ui-side-panel [aria-label="Закрыть панель"]',
              ).disabled,
          );
          await page.keyboard.press("Escape");
          assert.equal(
            await page.locator('[data-panel-state="closing"]').count(),
            0,
          );
          await page.evaluate(() => window.fixture.setBusy(false));
          await page.waitForFunction(
            () =>
              !document.querySelector(
                '.ui-side-panel [aria-label="Закрыть панель"]',
              ).disabled,
          );
          await page.keyboard.press("Escape");
          await page
            .getByRole("button", {
              name: "Закрыть без сохранения",
              exact: true,
            })
            .click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          await page
            .getByRole("button", { name: "Открыть карточку", exact: true })
            .click();
          assert.equal(
            await page.getByLabel("Комментарий", { exact: true }).inputValue(),
            "Сохранённый черновик",
          );
          const immediate = await page.evaluate(() => {
            document
              .querySelectorAll(".ui-side-panel button")
              .forEach((node) => {
                if (node.textContent === "Сохранить") node.click();
              });
            return window.fixture.calls;
          });
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          assert.equal(
            await page.evaluate(() => window.fixture.calls),
            immediate,
          );
          assert.equal(
            await page.locator('[data-panel-state="closing"]').count(),
            0,
          );
        }),
    );
    await t.test(
      "Controlled close can reverse mid-exit without stale completion or focus loss",
      async () =>
        scenario({ viewport: { width: 1024, height: 844 } }, async (page) => {
          await page
            .getByRole("button", {
              name: "Открыть управляемую панель",
              exact: true,
            })
            .click();
          const dialog = page.getByRole("dialog", {
            name: "Управляемая панель",
            exact: true,
          });
          await dialog.waitFor();
          assert.ok(
            await dialog.evaluate((node) =>
              node
                .getAnimations()
                .some((a) => a.effect.getTiming().duration === 240),
            ),
            "A panel initially mounted closed must animate when opened",
          );
          await page.evaluate(() => window.fixture.setControlled(false));
          await page.locator('[data-panel-state="closing"]').waitFor();
          await page.waitForTimeout(40);
          await page.evaluate(() => window.fixture.setControlled(true));
          await page.waitForTimeout(400);
          assert.equal(await dialog.count(), 1);
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "hidden",
          );
          await page.evaluate(() => window.fixture.setControlled(false));
          await dialog.waitFor({ state: "hidden" });
          assert.equal(await page.locator("[data-ui-side-panel]").count(), 0);
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
        }),
    );
    await t.test(
      "Interrupted entry keeps its current position and cancelled frames cannot leave a stale overlay",
      async () =>
        scenario({ viewport: { width: 390, height: 844 } }, async (page) => {
          await page
            .getByRole("button", { name: "Открыть меню", exact: true })
            .click();
          const sample = await page.evaluate(() => {
            const panel = document.querySelector(".ui-side-panel");
            const before = new DOMMatrixReadOnly(
              getComputedStyle(panel).transform,
            ).m42;
            panel.querySelector('[aria-label="Закрыть панель"]').click();
            const after = new DOMMatrixReadOnly(
              getComputedStyle(panel).transform,
            ).m42;
            return { before, after };
          });
          assert.ok(Math.abs(sample.before - sample.after) < 2);
          await page.evaluate(() =>
            document.getAnimations().forEach((animation) => animation.cancel()),
          );
          await page.getByRole("dialog").waitFor({ state: "hidden" });
          assert.equal(await page.evaluate(() => window.fixture.calls), 1);
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
          await page
            .getByRole("button", { name: "Открыть меню", exact: true })
            .click();
          await page.evaluate(() =>
            document
              .querySelector('.ui-side-panel [aria-label="Закрыть панель"]')
              .click(),
          );
          await page.evaluate(() => window.fixture.setShown(false));
          await page.waitForTimeout(350);
          assert.equal(
            await page.evaluate(() => window.fixture.calls),
            1,
            "A route unmount must cancel the pending dismissal callback",
          );
          assert.equal(await page.locator("[data-ui-side-panel]").count(), 0);
          assert.equal(
            await page.evaluate(() => document.body.style.overflow),
            "",
          );
        }),
    );
    await t.test(
      "Reduced motion closes immediately without spatial animation",
      async () =>
        scenario(
          { viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
          async (page) => {
            await page
              .getByRole("button", { name: "Открыть меню", exact: true })
              .click();
            assert.deepEqual(
              await page.evaluate(() =>
                document
                  .getAnimations()
                  .filter((a) =>
                    a.effect.target.matches(
                      "[data-ui-side-panel],.ui-side-panel",
                    ),
                  )
                  .filter((a) =>
                    a.effect
                      .getKeyframes()
                      .some(
                        (frame) => "transform" in frame || "opacity" in frame,
                      ),
                  )
                  .map((a) => ({
                    type: a.constructor.name,
                    target: a.effect.target.className,
                    frames: a.effect.getKeyframes(),
                    timing: a.effect.getTiming(),
                  })),
              ),
              [],
            );
            await page.keyboard.press("Escape");
            await page.getByRole("dialog").waitFor({ state: "hidden" });
            assert.equal(await page.evaluate(() => window.fixture.calls), 1);
            assert.equal(
              await page.evaluate(() => document.body.style.overflow),
              "",
            );
          },
        ),
    );
  },
);
