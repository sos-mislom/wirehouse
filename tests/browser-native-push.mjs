import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

const ticket = {
  entityType: "ticket",
  entityId: "9fd4e528-1b85-4316-8a34-a585cdb74089",
  type: "ticket_updated",
};
const reading = {
  entityType: "reading_submission",
  entityId: "263de68a-56ad-4069-a1f5-461da8c163ed",
  type: "reading_accepted",
};

test(
  "Native push bridge lifecycle (provider mocked; this does not prove FCM delivery)",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/native-push-tests");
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
      path.join(directory, "fake-push.js"),
      "export const PushNotifications=window.fakePush;",
    );
    fs.writeFileSync(
      path.join(directory, "fake-app.js"),
      "export const App=window.fakeApp;",
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{usePushNotifications,disablePush}from'../../../apps/web/src/platform/push.ts';
    import{PushPermissionCard}from'../../../apps/web/src/features/shell/PushPermissionCard.tsx';
    const undecided=new URLSearchParams(location.search).has('undecided');
    const listeners=new Map(),counts={},state={register:0,check:0,requests:0};
    let retained=new URLSearchParams(location.search).has('retained')?{notification:{id:'retained-1',data:${JSON.stringify(ticket)}}}:null;
    const addListener=async(name,fn)=>{counts[name]=(counts[name]??0)+1;listeners.set(name,fn);if(name==='pushNotificationActionPerformed'&&retained){fn(retained);retained=null;}return{remove:async()=>listeners.delete(name)}};
    window.fakePush={addListener,checkPermissions:async()=>{state.check++;return{receive:undecided&&!state.requests?'prompt':'granted'}},requestPermissions:async()=>{state.requests++;return{receive:'granted'}},register:async()=>{state.register++;listeners.get('registration')?.({value:'native-test-only-token'})}};
    window.fakeApp={addListener};
    function Harness(){const[token,setToken]=useState(new URLSearchParams(location.search).get('token')||undefined),[opened,setOpened]=useState([]),[refreshes,setRefreshes]=useState(0);
      usePushNotifications(token,target=>setOpened(old=>[...old,target]),()=>setRefreshes(n=>n+1));
      window.fixture={setToken,opened,refreshes,counts,state,emit:(name,data)=>listeners.get(name)?.(data),logout:()=>{disablePush(token);setToken(undefined)}};
      return <><PushPermissionCard/><pre data-testid="state">{JSON.stringify({token,opened,refreshes})}</pre></>;
    }createRoot(document.getElementById('root')).render(<React.StrictMode><Harness/></React.StrictMode>);
  `,
    );
    const origins = [];
    for (const flag of ["", "android"]) {
      const outDir = path.join(directory, flag || "disabled");
      await build({
        root: directory,
        configFile: false,
        logLevel: "silent",
        define: {
          "import.meta.env.VITE_WAREHOUSE_PUSH": JSON.stringify(flag),
          "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(""),
        },
        resolve: {
          alias: {
            "@capacitor/push-notifications": path.join(
              directory,
              "fake-push.js",
            ),
            "@capacitor/app": path.join(directory, "fake-app.js"),
          },
        },
        build: { outDir, emptyOutDir: true },
      });
      const server = http.createServer((request, response) => {
        const u = new URL(request.url, "http://localhost"),
          file = path.resolve(
            outDir,
            "." + (u.pathname === "/" ? "/index.html" : u.pathname),
          );
        if (
          !file.startsWith(outDir + path.sep) ||
          !fs.existsSync(file) ||
          !fs.statSync(file).isFile()
        ) {
          response.writeHead(404);
          response.end();
          return;
        }
        response.setHeader(
          "Content-Type",
          file.endsWith(".js") ? "text/javascript" : "text/html",
        );
        response.end(fs.readFileSync(file));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => new Promise((resolve) => server.close(resolve)));
      origins.push(`http://127.0.0.1:${server.address().port}`);
    }
    const browser = await chromium.launch();
    t.after(() => browser.close());
    async function pageFor(origin, query = "", handler) {
      const context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.addInitScript(() => {
        window.Capacitor = {
          isNativePlatform: () => true,
          getPlatform: () => "android",
          isPluginAvailable: () => true,
        };
      });
      const requests = [],
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/api/**", async (route) => {
        const r = route.request(),
          endpoint = new URL(r.url()).pathname;
        requests.push({
          method: r.method(),
          path: endpoint,
          owner: r.headers().authorization,
          body: r.postDataJSON(),
        });
        if (handler && (await handler(route))) return;
        await route.fulfill({
          json:
            endpoint === "/api/notifications"
              ? { items: [ticket, reading] }
              : { ok: true },
        });
      });
      await page.goto(origin + "/" + query);
      await page.waitForFunction(
        () => window.fixture?.counts.appStateChange === 1,
      );
      return { context, page, requests, errors };
    }
    await t.test(
      "Unconfigured build does not initialize Firebase; retained cold tap waits for verified login",
      async () => {
        const { context, page, requests, errors } = await pageFor(
          origins[0],
          "?retained",
        );
        try {
          assert.equal(await page.evaluate(() => fixture.state.register), 0);
          assert.equal(await page.evaluate(() => fixture.state.check), 0);
          assert.deepEqual(requests, []);
          await page.evaluate(() => fixture.setToken("worker-a"));
          await page.waitForFunction(() => fixture.opened.length === 1);
          assert.deepEqual(
            await page.evaluate(() => fixture.opened[0]),
            ticket,
          );
          assert.equal(
            requests.filter((r) => r.path === "/api/notifications").length,
            1,
          );
          assert.ok(
            requests.every(
              (r) => r.owner === "Bearer worker-a" && r.method === "GET",
            ),
          );
          await page.evaluate(
            (target) =>
              fixture.emit("pushNotificationActionPerformed", {
                notification: { id: "retained-1", data: target },
              }),
            ticket,
          );
          await page.evaluate(() =>
            fixture.emit("pushNotificationReceived", {}),
          );
          await page.waitForFunction(() => fixture.refreshes === 1);
          assert.equal(await page.evaluate(() => fixture.opened.length), 1);
          assert.ok(
            Object.values(await page.evaluate(() => fixture.counts)).every(
              (n) => n === 1,
            ),
          );
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "A fresh authenticated event of the tapped kind enriches the target and ignores payload inbox data",
      async () => {
        const older = {
          ...ticket,
          id: "old-delivery",
          tone: "info",
          title: "Older status",
          message: "Older",
          createdAt: "2026-11-28T10:00:00Z",
          propertyName: null,
          unread: true,
        };
        const fresh = {
          ...older,
          id: "fresh-comment-delivery",
          type: "ticket_comment_added",
          title: "New comment",
          message: "The latest server comment",
          createdAt: "2026-11-28T11:00:00Z",
        };
        const { context, page, errors } = await pageFor(
          origins[0],
          "?token=worker-a",
          async (route) => {
            if (
              new URL(route.request().url()).pathname !== "/api/notifications"
            )
              return false;
            await route.fulfill({ json: { items: [older, fresh] } });
            return true;
          },
        );
        try {
          await page.evaluate(
            (target) =>
              fixture.emit("pushNotificationActionPerformed", {
                notification: { id: "fresh-server-event", data: target },
              }),
            { ...ticket, type: "ticket_comment_added", inboxItem: older },
          );
          await page.waitForFunction(() => fixture.opened.length === 1);
          const target = await page.evaluate(() => fixture.opened[0]);
          assert.equal(target.type, "ticket_comment_added");
          assert.deepEqual(target.inboxItem, fresh);
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "Configured registration is single under StrictMode; sign-out removes only that device",
      async () => {
        const { context, page, requests, errors } = await pageFor(
          origins[1],
          "?token=worker-a",
        );
        try {
          await page.waitForFunction(() => fixture.state.register === 1);
          await page.waitForFunction(() => fixture.state.check === 1);
          await page.waitForTimeout(100);
          const register = requests.find((r) => r.path === "/api/push/devices");
          assert.deepEqual(register, {
            method: "POST",
            path: "/api/push/devices",
            owner: "Bearer worker-a",
            body: { token: "native-test-only-token", platform: "android" },
          });
          assert.equal(await page.evaluate(() => localStorage.getItem("warehouse-push-device")), null);
          await page.evaluate(() => fixture.logout());
          await page.waitForTimeout(100);
          assert.equal(
            requests.filter((r) => r.path === "/api/push/devices/remove")
              .length,
            1,
          );
          assert.equal(requests.at(-1).owner, "Bearer worker-a");
          assert.equal(
            await page.evaluate(() =>
              localStorage.getItem("warehouse-push-device"),
            ),
            null,
          );
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      },
    );
    await t.test(
      "Undecided permission: an explanation first, the system dialog only on «Включить»",
      async () => {
        const { context, page, requests, errors } = await pageFor(
          origins[1],
          "?token=worker-a&undecided",
        );
        try {
          await page.waitForFunction(() => fixture.state.check === 1);
          const enable = page.getByRole("button", {
            name: "Включить уведомления",
            exact: true,
          });
          await enable.waitFor();
          // Signing in alone must not raise the system dialog or register.
          assert.equal(await page.evaluate(() => fixture.state.requests), 0);
          assert.equal(await page.evaluate(() => fixture.state.register), 0);
          await enable.click();
          await page.waitForFunction(() => fixture.state.register === 1);
          assert.equal(await page.evaluate(() => fixture.state.requests), 1);
          await enable.waitFor({ state: "detached" });
          await page.waitForTimeout(100);
          assert.ok(requests.some((r) => r.path === "/api/push/devices"));
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
        // «Не сейчас» hides the card and still asks nothing.
        const later = await pageFor(origins[1], "?token=worker-a&undecided");
        try {
          await later.page
            .getByRole("button", { name: "Не сейчас", exact: true })
            .click();
          await later.page
            .getByRole("heading", { name: "Уведомления на телефон" })
            .waitFor({ state: "detached" });
          assert.equal(
            await later.page.evaluate(() => fixture.state.requests),
            0,
          );
          assert.deepEqual(later.errors, []);
        } finally {
          await later.context.close();
        }
      },
    );
    await t.test(
      "A late push ACL response from the previous account cannot open a record",
      async () => {
        let held;
        const { context, page, requests, errors } = await pageFor(
          origins[0],
          "?token=worker-a",
          async (route) => {
            if (
              new URL(route.request().url()).pathname !== "/api/notifications"
            )
              return false;
            held = route;
            return true;
          },
        );
        try {
          await page.evaluate(
            (target) =>
              fixture.emit("pushNotificationActionPerformed", {
                notification: { id: "switch-1", data: target },
              }),
            reading,
          );
          await page.waitForFunction(() => true);
          for (let i = 0; i < 30 && !held; i++) await page.waitForTimeout(20);
          assert.ok(held);
          await page.evaluate(() => fixture.setToken("worker-b"));
          await held.fulfill({ json: { items: [reading] } });
          await page.waitForTimeout(100);
          assert.deepEqual(await page.evaluate(() => fixture.opened), []);
          assert.equal(requests[0].owner, "Bearer worker-a");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      },
    );
  },
);
