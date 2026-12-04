import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Conversation stays above navigation when feedback changes without a viewport resize",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/viewport-notice-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
 import React,{useRef,useState}from'react';import{createRoot}from'react-dom/client';
 import{useViewportSpace}from'../../../apps/web/src/ui/useViewportSpace.ts';import{WorkspaceTabs}from'../../../apps/web/src/ui/WorkspaceTabs.tsx';
 import{CommentAudience}from'../../../apps/web/src/ui/CommentAudience.tsx';
 import{Textarea,IconButton,DismissibleMessage}from'../../../apps/web/src/ui/index.tsx';
 import{OfflineBanner}from'../../../apps/web/src/features/shell/OfflineBanner.tsx';import{ServerConnectionIndicator}from'../../../apps/web/src/features/shell/ServerConnectionIndicator.tsx';
 import{serverConnection}from'../../../apps/web/src/platform/server-connection.ts';
 const fixtureToken='x.'+btoa(JSON.stringify({sub:'fixture',sid:'one'}))+'.x',connection=serverConnection.bind(fixtureToken);
 window.setServerState=state=>state==='online'?serverConnection.http(fixtureToken,true):state==='offline'?serverConnection.http(fixtureToken,false):connection.connecting();
 import'../../../apps/web/src/styles.css';import'../../../apps/web/src/ui/conversation.css';import'../../../apps/web/src/features/tickets/workspace.css';import'../../../apps/web/src/features/tickets/ticket-conversation.css';import'./harness.css';
 function App(){const[notice,setNotice]=useState(false),ref=useRef(null);useViewportSpace(ref);window.setNotice=setNotice;return <>
  <header className="mobile-app-bar"><h1>Задание</h1><IconButton label="Уведомления">♧</IconButton><ServerConnectionIndicator/><IconButton label="Профиль">◯</IconButton></header>
  <main className="workspace-main">
   <OfflineBanner/>
   {notice&&<DismissibleMessage className={notice==='inline'?'banner banner--error':'banner banner--notice'} role={notice==='inline'?'alert':'status'} message="Комментарий добавлен. Ответственный получил сообщение." onDismiss={()=>setNotice(false)}/>}
   <div className="service-workspace"><section ref={ref} className="ticket-record viewport-workspace" data-record-view="discussion">
    <header className="workspace-record-header ticket-record-header"><div className="ticket-record-heading">
     <IconButton label="Назад">←</IconButton><div className="ticket-record-title">
      <div className="ticket-record-meta"><span>SD-2026-0025</span><span>Принята</span></div>
      <h2>Осмотреть гидравлическую платформу</h2><p className="ticket-record-location">Помещение А-101 · Логопарк Северный</p>
     </div></div><WorkspaceTabs idPrefix="notice" label="Разделы заявки" items={[{id:'work',label:'Работа'},{id:'files',label:'Фото'},{id:'discussion',label:'Чат'}]} value="discussion" onChange={()=>{}}/>
    </header>
    <section className="ticket-discussion-panel"><div className="conversation-body"><p>Ответственный на месте. Сообщите время визита.</p></div>
     <form className="ticket-comment-compose conversation-compose"><CommentAudience value="internal" onChange={()=>{}}/><Textarea aria-label="Сообщение" rows={1} defaultValue="Осмотр проведём завтра к десяти"/><IconButton label="Отправить">↑</IconButton></form>
    </section>
   </section></div>
  </main><nav className="mobile-primary-nav">Задания · Показания · Связь</nav>
 </>;}createRoot(document.getElementById('root')).render(<App/>);
 `,
    );
    fs.writeFileSync(
      path.join(directory, "harness.css"),
      "body{margin:0}.mobile-app-bar{height:60px;padding:12px}.workspace-main{padding:16px}.service-workspace{margin:0;padding:0}.ticket-record{padding:0;margin:0}.mobile-primary-nav{display:block;position:fixed;bottom:0;height:56px;width:100%;background:white}.banner{margin:0 0 12px;padding:16px}.conversation-body p{margin:0}",
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const dist = path.join(directory, "dist"),
      server = http.createServer((req, res) => {
        const name = new URL(req.url, "http://localhost").pathname,
          file = path.resolve(
            dist,
            "." + (name === "/" ? "/index.html" : name),
          );
        if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          file.endsWith(".js")
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : "text/html",
        );
        res.end(fs.readFileSync(file));
      });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        server.closeAllConnections();
        await new Promise((resolve, reject) =>
          server.close((error) => error ? reject(error) : resolve()),
        );
        assert.ok(
          fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
        );
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }, { timeout: 15000 });
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined });
    const page = await browser.newPage({
        viewport: { width: 320, height: 800 },
      }),
      errors = [];
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("textbox", { name: "Сообщение" }).waitFor();
    const connectionButton = page.locator(".server-connection-indicator");
    assert.equal(
      await connectionButton.getAttribute("data-connection-state"),
      "connecting",
    );
    assert.equal(await connectionButton.evaluate((e) => e.tagName), "SPAN");
    assert.equal(await connectionButton.getAttribute("tabindex"), null);
    assert.ok((await connectionButton.boundingBox()).width <= 18);
    assert.equal(
      await page
        .locator(".server-connection-disclosure")
        .getAttribute("data-expanded"),
      "false",
    );
    await page.evaluate(() => window.setServerState("offline"));
    await page.waitForFunction(
      () =>
        document.querySelector(".server-connection-indicator").dataset
          .connectionState === "offline",
    );
    await page
      .getByText(
        "Заявки, комментарии и фото сохраняются на телефоне и отправятся после восстановления связи.",
      )
      .waitFor();
    await page
      .getByRole("button", { name: "Скрыть сообщение о связи" })
      .click();
    await page.evaluate(() => window.setServerState("offline"));
    assert.equal(
      await page
        .locator(".server-connection-disclosure")
        .getAttribute("data-expanded"),
      "false",
      "The same outage remains dismissed",
    );
    await page.evaluate(() => window.setServerState("online"));
    await page.waitForFunction(
      () =>
        document.querySelector(".server-connection-indicator").dataset
          .connectionState === "online",
    );
    await page.evaluate(() => window.setServerState("offline"));
    await page.waitForFunction(
      () =>
        document.querySelector(".server-connection-disclosure").dataset
          .expanded === "true",
    );
    await page.evaluate(() => window.setServerState("online"));
    await page.waitForFunction(
      () =>
        document.querySelector(".server-connection-indicator").dataset
          .connectionState === "online",
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".server-connection-disclosure")
          .getBoundingClientRect().height === 0,
    );
    assert.equal(
      await page.locator(".server-connection-disclosure").getAttribute("inert"),
      "",
    );
    const headerControls = await page
      .locator(".mobile-app-bar button")
      .evaluateAll((elements) =>
        elements.map((e) => e.getBoundingClientRect().toJSON()),
      );
    for (let i = 1; i < headerControls.length; i++)
      assert.ok(
        headerControls[i - 1].right <= headerControls[i].left + 1,
        "Header controls never overlap",
      );
    await page.evaluate(() => {
      window.viewportMeasureWrites = 0;
      new MutationObserver(
        (ms) =>
          (window.viewportMeasureWrites += ms.filter(
            (m) => m.attributeName === "style",
          ).length),
      ).observe(document.querySelector(".viewport-workspace"), {
        attributes: true,
      });
    });
    const results = [];
    for (const width of [320, 390, 1440])
      for (const height of [755, 431, 450]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          (hidden) =>
            document.documentElement.toggleAttribute(
              "data-native-ime-visible",
              hidden,
            ),
          width <= 760 && height < 500,
        );
        let baselineBottom;
        for (const notice of [false, true, false]) {
          await page.evaluate((n) => window.setNotice(n), notice);
          await page.waitForFunction(
            (expected) => !!document.querySelector(".banner") === expected,
            notice,
          );
          await page
            .waitForFunction(
              () => {
                const r = document
                    .querySelector("textarea")
                    .getBoundingClientRect(),
                  b = document
                    .querySelector("form button")
                    .getBoundingClientRect(),
                  n = document
                    .querySelector(".mobile-primary-nav")
                    .getBoundingClientRect(),
                  bottom = n.height ? n.top : innerHeight;
                const pane = document
                  .querySelector(".viewport-workspace")
                  .getBoundingClientRect();
                return (
                  r.bottom <= bottom - 10 &&
                  b.bottom <= bottom - 10 &&
                  Math.abs(pane.bottom - (bottom - 12)) < 2
                );
              },
              undefined,
              { timeout: 4000 },
            )
            .catch(async () => {
              throw Error(
                JSON.stringify({
                  width,
                  height,
                  notice,
                  layout: await page.evaluate(() => ({
                    input: document
                      .querySelector("textarea")
                      .getBoundingClientRect()
                      .toJSON(),
                    pane: document
                      .querySelector(".viewport-workspace")
                      .getBoundingClientRect()
                      .toJSON(),
                    nav: document
                      .querySelector(".mobile-primary-nav")
                      .getBoundingClientRect()
                      .toJSON(),
                    space: document.querySelector(".viewport-workspace").style
                      .cssText,
                  })),
                }),
              );
            });
          const geometry = await page.evaluate(() => ({
            input: document
              .querySelector("textarea")
              .getBoundingClientRect()
              .toJSON(),
            nav: document
              .querySelector(".mobile-primary-nav")
              .getBoundingClientRect()
              .toJSON(),
            header: document
              .querySelector(".ticket-record-header")
              .getBoundingClientRect()
              .toJSON(),
            composer: document
              .querySelector("form")
              .getBoundingClientRect()
              .toJSON(),
            feedback: document
              .querySelector(".banner")
              ?.getBoundingClientRect()
              .toJSON(),
            writes: window.viewportMeasureWrites,
          }));
          if (notice && width <= 760) {
            assert.ok(
              geometry.feedback.top >= geometry.header.bottom,
              "Status never covers record header",
            );
            assert.ok(
              geometry.feedback.bottom <= geometry.composer.top,
              JSON.stringify({ width, height, notice, geometry }),
            );
          }
          if (baselineBottom === undefined)
            baselineBottom = geometry.input.bottom;
          else
            assert.ok(
              Math.abs(geometry.input.bottom - baselineBottom) <= 1,
              "Success feedback never moves the composer: " +
                JSON.stringify({
                  width,
                  height,
                  notice,
                  baselineBottom,
                  geometry,
                }),
            );
          assert.ok(
            geometry.input.width >= 200,
            JSON.stringify({ width, height, notice, geometry }),
          );
          results.push({ width, height, notice, ...geometry });
        }
      }
    await page.setViewportSize({ width: 320, height: 755 });
    await page.evaluate(() =>
      document.documentElement.removeAttribute("data-native-ime-visible"),
    );
    await page.evaluate(() => window.setNotice("inline"));
    await page.locator(".banner--error").waitFor();
    assert.notEqual(
      await page
        .locator(".banner--error")
        .evaluate((e) => getComputedStyle(e).position),
      "fixed",
      "Validation errors retain their inline position",
    );
    await page.waitForFunction(
      () =>
        document.querySelector("textarea").getBoundingClientRect().bottom <=
        document.querySelector(".mobile-primary-nav").getBoundingClientRect()
          .top -
          10,
    );
    const dismiss = page.getByRole("button", { name: "Закрыть сообщение" });
    await dismiss.focus();
    await dismiss.press("Enter");
    await page.locator(".banner--error").waitFor({ state: "detached" });
    await page.evaluate(() => window.setNotice(true));
    await dismiss.click();
    await page.locator(".banner--notice").waitFor({ state: "detached" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => window.setServerState("connecting"));
    assert.equal(
      await connectionButton
        .locator("svg")
        .evaluate((e) => getComputedStyle(e).animationName),
      "none",
    );
    assert.equal(
      await page
        .locator(".server-connection-disclosure")
        .evaluate((e) => getComputedStyle(e).transitionProperty),
      "none",
    );
    await connectionButton.click();
    assert.equal(
      await page
        .locator(".server-connection-disclosure")
        .getAttribute("data-expanded"),
      "false",
    );
    await connectionButton.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector(".server-connection-disclosure")
          .getBoundingClientRect().height === 0,
    );
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const stable = await page.evaluate(() => window.viewportMeasureWrites);
    await page.waitForTimeout(200);
    assert.equal(
      await page.evaluate(() => window.viewportMeasureWrites),
      stable,
      "Resize observers settle without a repeated style-write loop",
    );
    assert.ok(stable <= 100);
    assert.deepEqual(errors, []);
    if (process.env.WAREHOUSE_VIEWPORT_EVIDENCE) {
      const out = path.resolve(process.env.WAREHOUSE_VIEWPORT_EVIDENCE);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(
        path.join(out, "proof.json"),
        JSON.stringify(
          {
            results,
            stableWrites: stable,
            errors,
            nativeRuntime: false,
            osImeVisibilitySimulatedForBrowser: true,
          },
          null,
          2,
        ) + "\n",
      );
      await page.setViewportSize({ width: 320, height: 755 });
      await page.evaluate(() => window.setNotice(true));
      await page.waitForTimeout(100);
      await page.screenshot({
        path: path.join(out, "notice-composer-320.png"),
        fullPage: true,
      });
    }
  },
);
