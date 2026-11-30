import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Real Chromium upload bytes, failed-transfer retry and offline creation survive reload without duplicate commands",
  { timeout: 90000 },
  async (t) => {
    const base = path.resolve(".local/upload-progress-tests");
    fs.mkdirSync(base, { recursive: true });
    const dir = fs.mkdtempSync(path.join(base, "run-")),
      dist = path.join(dir, "dist");
    fs.writeFileSync(
      path.join(dir, "index.html"),
      '<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(dir, "entry.jsx"),
      `
 import React,{useState}from'react';import{createRoot}from'react-dom/client';
 import{apiRequest,sendQueuedCommands}from'../../../apps/web/src/api/client.ts';
 import*as queue from'../../../apps/web/src/platform/outbox.ts';
 import{Button}from'../../../apps/web/src/ui/index.tsx';
 import{FileTransferProgress,useFileTransfer}from'../../../apps/web/src/ui/FileTransferProgress.tsx';
 import'../../../apps/web/src/styles.css';import'./harness.css';
 window.apiRequest=apiRequest;window.queue=queue;window.flush=sendQueuedCommands;window.events=[];
 const payload={contentBase64:'a'.repeat(10*1024*1024)};
 function App(){const transfer=useFileTransfer('fixture-only'),[error,setError]=useState(''),[done,setDone]=useState(false);
 const send=async()=>{setError('');try{await transfer.track(progress=>apiRequest('/api/progress-upload',{method:'POST',body:payload,onUploadProgress:value=>{window.events.push(value);progress(value);}}));setDone(true);}catch(e){setError(e.message);}};
 return <main><h1>Передать показание</h1><p>Холодная вода · помещение 101</p><section aria-label="Фотография прибора"><span>water.jpg</span><FileTransferProgress state={transfer.state}/></section>{error&&<p role="alert">Не удалось отправить файл. Повторите попытку.</p>}{done?<p role="status">Показание отправлено</p>:<Button variant="primary" onClick={send}>{transfer.state?.stage==='failed'?'Повторить отправку':'Отправить на проверку'}</Button>}</main>;}createRoot(document.getElementById('root')).render(<App/>);`,
    );
    fs.writeFileSync(
      path.join(dir, "harness.css"),
      "body{margin:0}main{padding:20px;max-width:600px;margin:auto;min-width:0}h1{font-size:24px;line-height:30px;margin:0 0 8px}section{margin:24px 0;display:grid;gap:16px}main>button{width:100%}",
    );
    const requests = [],
      receipts = new Map();
    let drop = true,
      applications = 0;
    let browser;
    const server = http
      .createServer(async (req, res) => {
        if (req.method === "POST") {
          const chunks = [];
          for await (const chunk of req) {
            chunks.push(chunk);
            await new Promise((r) => setTimeout(r, 8));
          }
          const body = Buffer.concat(chunks),
            key = req.headers["idempotency-key"];
          requests.push({
            path: req.url,
            key,
            bytes: body.length,
            trace: req.headers["x-trace-id"],
          });
          if (!receipts.has(key)) {
            applications++;
            receipts.set(key, { item: { id: "server-" + applications } });
          }
          if (req.url === "/api/progress-upload" && drop) {
            drop = false;
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Content-Length": "1000",
            });
            res.write('{"item":');
            setTimeout(() => res.destroy(), 10);
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
          res.writeHead(200, {
            "Content-Type": "application/json",
            "X-Request-ID": "00000000-0000-4000-8000-000000000001",
          });
          res.end(JSON.stringify(receipts.get(key)));
          return;
        }
        const name = path.resolve(
            dist,
            "." + new URL(req.url, "http://localhost").pathname,
          ),
          file = name === dist ? path.join(dist, "index.html") : name;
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
      })
      .listen(0, "127.0.0.1");
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close(error => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
      }
    });
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      esbuild: { jsx: "automatic" },
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(origin),
        "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES":
          JSON.stringify("tenant,worker"),
      },
      build: { outDir: dist },
    });
    browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" ? "msedge" : undefined)});
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.goto(origin);
    await page.waitForFunction(() => window.apiRequest);
    await page.getByRole("button", { name: "Отправить на проверку" }).click();
    await page.waitForFunction(() =>
      window.events.some((e) => e.loaded > 0 && e.loaded < e.total),
    );
    await page.screenshot({
      path: path.join(dir, "transfer-390.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Повторить отправку" }).waitFor();
    const firstEvents = await page.evaluate(() => window.events);
    assert.ok(firstEvents.length >= 2);
    assert.ok(firstEvents.every((e) => e.loaded > 0 && e.loaded <= e.total));
    await page.screenshot({
      path: path.join(dir, "retry-390.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Повторить отправку" }).click();
    await page.getByText("Показание отправлено", { exact: true }).waitFor();
    assert.equal(requests.length, 2);
    assert.equal(requests[0].key, requests[1].key);
    assert.equal(requests[0].bytes, requests[1].bytes);
    assert.equal(applications, 1);
    assert.ok(requests.every((r) => /^[a-f0-9]{32}$/.test(r.trace)));
    const token = (id) =>
      "header." +
      Buffer.from(JSON.stringify({ sub: id })).toString("base64url") +
      ".fixture-only";
    const owner = token("person-a"),
      other = token("person-b");
    const creations = [
      [
        "/api/tickets",
        {
          title: "Осмотреть освещение",
          initialPhotos: [
            {
              fileName: "before.jpg",
              contentBase64: "AAEC",
              mimeType: "image/jpeg",
            },
          ],
        },
      ],
      [
        "/api/readings/submissions/with-photo",
        {
          meterId: "meter-a",
          periodId: "period-a",
          value: 120,
          accountId: "account-a",
          photo: {
            fileName: "meter.jpg",
            contentBase64: "AAEC",
            mimeType: "image/jpeg",
            capturedAt: null,
            captureLocalTime: null,
          },
        },
      ],
    ];
    await page.context().setOffline(true);
    const queued = await page.evaluate(
      async ({ owner, creations }) => {
        const codes = [];
        for (const [path, body] of creations) {
          try {
            await window.apiRequest(path, {
              method: "POST",
              token: owner,
              body,
            });
          } catch (e) {
            codes.push(e.code);
          }
        }
        return { codes, rows: window.queue.outboxStatus.get() };
      },
      { owner, creations },
    );
    assert.deepEqual(queued.codes, ["QUEUED_OFFLINE", "QUEUED_OFFLINE"]);
    assert.equal(queued.rows.length, 2);
    assert.deepEqual(
      queued.rows.map((e) => [e.path, e.body]),
      creations,
    );
    await page.context().setOffline(false);
    await page.reload();
    await page.waitForFunction(() => window.queue);
    const isolated = await page.evaluate(async (other) => {
      await window.flush(other);
      return window.queue.outboxStatus.get().length;
    }, other);
    assert.equal(isolated, 2);
    assert.equal(requests.length, 2);
    await page.evaluate((owner) => window.flush(owner), owner);
    assert.equal(
      await page.evaluate(() => window.queue.outboxStatus.get().length),
      0,
    );
    assert.equal(requests.length, 4);
    assert.equal(applications, 3);
    assert.deepEqual(
      requests.slice(2).map((r) => r.key),
      queued.rows.map((e) => e.key),
    );
    assert.equal(
      await page.evaluate(() =>
        window.queue.isQueueable("POST", "/api/documents", {
          links: [{ entityType: "meters", entityId: "meter-a" }],
        }),
      ),
      true,
    );
    assert.deepEqual(
      await page.evaluate(() => [
        window.queue.isQueueable("POST", "/api/documents", {links: []}),
        window.queue.isQueueable("POST", "/api/documents", {links: [{entityType:"meters",entityId:""}]}),
        window.queue.isQueueable("POST", "/api/documents", {links: [{entityType:"users",entityId:"user-a"}]}),
        window.queue.isQueueable("POST", "/api/documents", {links: [{entityType:"meters",entityId:"meter-a"},{entityType:"users",entityId:"user-a"}]}),
        window.queue.isQueueable("POST", "/api/auth/staff/login", {email:"person@example.invalid",password:"fixture"}),
        window.queue.isQueueable("POST", "/api/accounting/sources/source-a/token", {}),
        window.queue.isQueueable("POST", "/api/reports/access/export", {}),
      ]),
      [false,false,false,false,false,false,false],
    );
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await page.waitForFunction(() => window.apiRequest);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(dir, "idle-" + width + ".png"),
        fullPage: true,
      });
    }
    fs.writeFileSync(
      path.join(dir, "proof.json"),
      JSON.stringify(
        {
          actualBrowserUpload: true,
          intermediateEvents: firstEvents.length,
          bodyBytes: requests[0].bytes,
          unknownReplyExactRetry: true,
          appliedUploadCommands: 1,
          offlineCreationKinds: creations.map((x) => x[0]),
          ownerIsolation: true,
          reloadPreserved: true,
          queueCleared: true,
        },
        null,
        2,
      ),
    );
    console.log("Upload evidence:", path.relative(process.cwd(), dir));
  },
);
