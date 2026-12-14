import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Opening reading notifications handles cancelled reads while retaining real error feedback",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/reading-notification-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    t.after(() => {
      assert.ok(
        fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const data = {
      meters: [],
      periods: [],
      submissions: [],
      readings: [],
      accounts: [],
    };
    let mode = "success",
      calls = 0;
    const root = path.join(directory, "dist");
    const server = http.createServer((request, response) => {
      const pathname = new URL(request.url, "http://localhost").pathname;
      if (pathname === "/api/readings") {
        calls++;
        const chosen = mode;
        const send = () => {
          if (response.destroyed) return;
          response.setHeader("Content-Type", "application/json");
          response.writeHead(
            chosen === "denied" ? 403 : chosen === "failure" ? 503 : 200,
          );
          response.end(
            JSON.stringify(
              chosen === "denied"
                ? { error: "Доступ к показанию отозван", code: "FORBIDDEN" }
                : chosen === "failure"
                  ? {
                      error: "Проверочная ошибка сервера",
                      code: "TEST_FAILURE",
                    }
                  : data,
            ),
          );
        };
        if (chosen === "pending") setTimeout(send, 1000);
        else send();
        return;
      }
      const requested = path.resolve(root, "." + pathname);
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
    const origin = `http://127.0.0.1:${server.address().port}`;
    const contextFile = path.join(directory, "workspace.jsx").replaceAll("\\", "/");
    fs.writeFileSync(
      contextFile,
      `import React,{createContext,useContext,useState}from'react';
    const Context=createContext(null);
    export function FixtureWorkspaceProvider({children}){const[readingNotification,setReadingNotification]=useState(null);window.readingFixture={notify:()=>setReadingNotification({id:'own-reading',requestId:crypto.randomUUID()})};
      return <Context.Provider value={{session:{token:'isolated-test-token',user:{id:'tenant',role:'tenant'}},overview:{properties:[],units:[]},refreshWorkspace:async()=>{},readingNotification,setReadingNotification}}>{children}</Context.Provider>}
    export function useWorkspace(){return useContext(Context)}
  `,
    );
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{FixtureWorkspaceProvider}from'./workspace.jsx';import{RealtimeProvider}from'../../../apps/web/src/realtime/RealtimeContext.tsx';
    import{ReadingsWorkspace}from'../../../apps/web/src/features/business/ReadingsWorkspace.tsx';import'../../../apps/web/src/styles.css';
    function Fixture(){const[shown,setShown]=useState(true);window.toggleReading=()=>setShown(v=>!v);return <>{shown&&<ReadingsWorkspace/>}</>}
    createRoot(document.getElementById('root')).render(<React.StrictMode><RealtimeProvider><FixtureWorkspaceProvider><Fixture/></FixtureWorkspaceProvider></RealtimeProvider></React.StrictMode>);
  `,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      plugins: [
        {
          name: "isolated-workspace-context",
          enforce: "pre",
          resolveId(source) {
            if (/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))
              return contextFile;
          },
        },
      ],
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin),
      },
      build: { outDir: root },
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const until = async (condition) => {
      const deadline = performance.now() + 5000;
      while (!condition()) {
        assert(
          performance.now() < deadline,
          "Expected an actual reading HTTP request",
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    async function scenario(run) {
      mode = "success";
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(5000);
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        const initial = calls;
        await page.goto(origin);
        await page
          .getByRole("button", { name: "Прикрепить показания", exact: true })
          .waitFor();
        await until(() => calls > initial);
        await page.waitForTimeout(40);
        await run(page);
        assert.deepEqual(errors, []);
      } catch (error) {
        t.diagnostic(JSON.stringify({ errors, text: await page.locator("body").innerText() }));
        throw error;
      } finally {
        await context.close();
      }
    }
    await t.test(
      "Leaving during an explicit notification reload cancels quietly and remount can read again",
      async () =>
        scenario(async (page) => {
          mode = "pending";
          const initial = calls;
          await page.evaluate(() => window.readingFixture.notify());
          await until(() => calls > initial);
          await page.evaluate(() => window.toggleReading());
          await page.waitForTimeout(100);
          assert.equal(await page.locator('[role="alert"]').count(), 0);
          mode = "success";
          await page.evaluate(() => window.toggleReading());
          await page
            .getByRole("button", { name: "Прикрепить показания", exact: true })
            .waitFor();
          await until(() => calls > initial + 1);
          await page.waitForTimeout(50);
          assert.equal(await page.locator('[role="alert"]').count(), 0);
        }),
    );
    for (const [chosen, message] of [
      ["failure", "Проверочная ошибка сервера"],
      ["denied", "Доступ к показанию отозван"],
    ]) {
      await t.test(
        `${chosen}: the real HTTP failure remains visible without an unhandled rejection`,
        async () =>
          scenario(async (page) => {
            mode = chosen;
            await page.evaluate(() => window.readingFixture.notify());
            await page
              .getByRole("alert")
              .filter({ hasText: message })
              .first()
              .waitFor();
            assert.equal(
              await page
                .getByRole("alert")
                .filter({ hasText: "Request cancelled" })
                .count(),
              0,
            );
          }),
      );
    }
  },
);
