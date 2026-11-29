import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Mobile queue keeps exact retry bodies, isolates accounts and expires before server receipts",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/mobile-outbox-tests");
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
      '<!doctype html><script type="module" src="./entry.js"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.js"),
      `import * as queue from "../../../apps/web/src/platform/outbox.ts"; window.queue = queue; queue.outboxStatus.subscribe(() => {});`,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES":
          JSON.stringify("tenant,worker"),
      },
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const receipts = new Map();
    const server = http.createServer((request, response) => {
      if (request.method === 'POST' && request.url.startsWith('/receipts/')) {
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
          const bytes = Buffer.concat(chunks).toString('utf8'), key = request.url;
          const previous = receipts.get(key);
          response.setHeader('Content-Type', 'application/json');
          if (previous && previous.bytes !== bytes) {
            response.writeHead(422);
            response.end(JSON.stringify({code:'IDEMPOTENCY_KEY_REUSED'}));
            return;
          }
          const result = previous?.result ?? {item:{updatedAt:'version-2'}};
          receipts.set(key, {bytes,result});
          response.end(JSON.stringify(result));
        });
        return;
      }
      const file = path.resolve(
        root,
        "." + new URL(request.url, "http://localhost").pathname,
      );
      const selected = file === root ? path.join(root, "index.html") : file;
      if (!selected.startsWith(root + path.sep) || !fs.existsSync(selected)) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.setHeader(
        "Content-Type",
        selected.endsWith(".js") ? "text/javascript" : "text/html",
      );
      response.end(fs.readFileSync(selected));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const ownerToken = (id) =>
      `header.${Buffer.from(JSON.stringify({ sub: id })).toString("base64url")}.test-only-signature`;
    const token = ownerToken("worker-a"),
      otherToken = ownerToken("worker-b");

    await t.test('Document uploads queue only existing recognized contexts',async()=>{
      const page=await browser.newPage();
      try{
        await page.goto(origin);await page.waitForFunction(()=>window.queue);
        const result=await page.evaluate(()=>{
          const allowed=['properties','buildings','units','equipment','leases','personal_accounts','tickets','meters','maintenance_plans'];
          return{allowed:allowed.map(entityType=>window.queue.isQueueable('POST','/api/documents',{links:[{entityType,entityId:'existing-record-1'}]})),unsafe:[{links:[]},{links:[{entityType:'users',entityId:'admin-1'}]},{links:[{entityType:'equipment'}]}].map(body=>window.queue.isQueueable('POST','/api/documents',body))};
        });
        assert.ok(result.allowed.every(Boolean));assert.deepEqual(result.unsafe,[false,false,false]);
      }finally{await page.close();}
    });

    await t.test('A real acknowledgement publishes its actual ID once; a failed send or failing view cannot create speculative success',async()=>{
      const page=await browser.newPage();
      try{
        await page.goto(origin);await page.waitForFunction(()=>window.queue);
        const result=await page.evaluate(async token=>{
          const q=window.queue,delivered=[];
          const stop=q.onCommandDelivered(event=>{delivered.push({key:event.entry.key,id:event.result?.item?.id,remaining:q.outboxStatus.get().length});throw new Error('View no longer mounted');});
          await q.enqueueCommand({token,method:'POST',path:'/api/operations/equipment',body:{propertyId:'property-1',name:'Gate'},key:'actual-created-result-key-001'});
          await q.flushOutbox(token,async()=>{throw Object.assign(new Error('No answer'),{status:0});});
          const before=delivered.length;
          await q.flushOutbox(token,async()=>({item:{id:'server-created-equipment-1',updatedAt:'version-2'}}));
          stop();return{before,delivered,remaining:q.outboxStatus.get().length};
        },token);
        assert.equal(result.before,0);assert.deepEqual(result.delivered,[{key:'actual-created-result-key-001',id:'server-created-equipment-1',remaining:0}]);assert.equal(result.remaining,0);
      }finally{await page.close();}
    });

    await t.test(
      "An advanced workflow body survives a lost reply and app restart under its original key",
      async () => {
        const context = await browser.newContext(),
          page = await context.newPage();
        try {
          await page.goto(origin);
          await page.waitForFunction(() => window.queue);
          const first = await page.evaluate(async (token) => {
            const q = window.queue;
            for (const action of ["start", "pause"])
              await q.enqueueCommand({
                token,
                method: "POST",
                path: "/api/tickets/task-1/workflow/decision",
                body: { action, updatedAt: "version-1" },
                key: `same-original-${action}-key-0001`,
              });
            const sent = [];
            await q.flushOutbox(token, async (entry, body) => {
              sent.push({ key: entry.key, body });
              if (body.action === "start")
                return { item: { updatedAt: "version-2" } };
              throw Object.assign(new Error("Lost reply"), {
                status: 0,
                code: "NETWORK_ERROR",
              });
            });
            return { sent, entries: q.outboxStatus.get() };
          }, token);
          assert.equal(first.sent[1].body.updatedAt, "version-2");
          assert.equal(first.entries.length, 1);
          assert.equal(first.entries[0].body.updatedAt, "version-2");
          await page.reload();
          await page.waitForFunction(
            () => window.queue?.outboxStatus.get().length === 1,
          );
          const retry = await page.evaluate(async (token) => {
            const sent = [];
            await window.queue.flushOutbox(token, async (entry, body) => {
              sent.push({ key: entry.key, body });
              return { item: { updatedAt: "version-3" } };
            });
            return { sent, entries: window.queue.outboxStatus.get() };
          }, token);
          assert.deepEqual(retry.sent[0], first.sent[1]);
          assert.equal(retry.entries.length, 0);
        } finally {
          await context.close();
        }
      },
    );

    await t.test(
      'Cached HTTP receipts keep uncertain original bodies after reload and an earlier same-record ACK',
      async () => {
        const context=await browser.newContext(),page=await context.newPage();
        try {
          await page.goto(origin);await page.waitForFunction(()=>window.queue);
          const original=await page.evaluate(async token=>{
            const queued=[];
            for(const action of ['start','pause']) {
              const entry={token,method:'POST',path:'/api/tickets/task-uncertain/workflow/decision',body:{action,updatedAt:'version-1'},key:'cached-'+action+'-original-key-01',dispatched:true};
              const response=await fetch('/receipts/'+entry.key,{method:'POST',body:JSON.stringify(entry.body)});
              if(!response.ok)throw new Error('Initial receipt failed');
              // Both responses are deliberately treated as lost to the caller.
              await window.queue.enqueueCommand(entry);queued.push(entry);
            }
            return queued;
          },token);
          await page.reload();await page.waitForFunction(()=>window.queue?.outboxStatus.get().length===2);
          const result=await page.evaluate(async token=>{
            const sent=[];
            await window.queue.flushOutbox(token,async(entry,body)=>{
              const response=await fetch('/receipts/'+entry.key,{method:'POST',body:JSON.stringify(body)});
              sent.push({key:entry.key,body,status:response.status});
              if(!response.ok)throw Object.assign(new Error('Receipt body changed'),{status:response.status});
              return response.json();
            });
            return{sent,entries:window.queue.outboxStatus.get()};
          },token);
          assert.deepEqual(result.sent,original.map(entry=>({key:entry.key,body:entry.body,status:200})));
          assert.equal(result.entries.length,0);
        } finally {await context.close();}
      },
    );

    await t.test('Never-dispatched photo/review edits advance only their own reading; ambiguous and foreign stale versions remain exact',async()=>{
      const context=await browser.newContext(),page=await context.newPage();
      try {
        await page.goto(origin);await page.waitForFunction(()=>window.queue);
        const first=await page.evaluate(async token=>{
          const q=window.queue;
          for(const entry of [
            {method:'PUT',path:'/api/readings/submissions/reading-1/photo',body:{updatedAt:'version-1',reason:'Readable photo'},key:'photo-reading-key-0001'},
            {method:'POST',path:'/api/readings/submissions/reading-1/review',body:{updatedAt:'version-1',accepted:true},key:'review-reading-key-0001'},
            {method:'PUT',path:'/api/operations/equipment/equipment-1',body:{updatedAt:'version-1',name:'Ventilation'},key:'equipment-stale-key-0001'},
          ])await q.enqueueCommand({...entry,token});
          const sent=[];
          await q.flushOutbox(token,async(entry,body)=>{
            sent.push({key:entry.key,body});
            if(entry.key.startsWith('photo'))return{item:{updatedAt:'version-2'}};
            throw Object.assign(new Error('Lost review reply'),{status:0});
          });
          return{sent,entries:q.outboxStatus.get()};
        },token);
        assert.equal(first.sent[1].body.updatedAt,'version-2');
        assert.equal(first.entries[0].dispatched,true);
        assert.equal(first.entries[1].dispatched,false);
        assert.equal(first.entries[1].body.updatedAt,'version-1');
        await page.reload();await page.waitForFunction(()=>window.queue?.outboxStatus.get().length===2);
        const result=await page.evaluate(async token=>{
          const sent=[];await window.queue.flushOutbox(token,async(entry,body)=>{
            sent.push({key:entry.key,body});
            if(entry.key.startsWith('review'))return{item:{updatedAt:'version-3'}};
            throw Object.assign(new Error('Record changed by another person'),{status:409});
          });return{sent,entries:window.queue.outboxStatus.get()};
        },token);
        assert.deepEqual(result.sent[0],first.sent[1]);
        assert.equal(result.sent[1].body.updatedAt,'version-1');
        assert.equal(result.entries.length,1);assert.equal(result.entries[0].status,'failed');
      }finally{await context.close();}
    });

    await t.test(
      "A command older than the receipt safety window is retained as failed and never resent",
      async () => {
        const context = await browser.newContext(),
          page = await context.newPage();
        try {
          await page.goto(origin);
          await page.waitForFunction(() => window.queue);
          await page.evaluate(async (token) => {
            await window.queue.enqueueCommand({
              token,
              method: "POST",
              path: "/api/tickets/task-1/comments",
              body: { content: "Old ambiguous comment" },
              key: "old-ambiguous-key-000001",
            });
            const entry = {
              ...window.queue.outboxStatus.get()[0],
              createdAt: Date.now() - 24 * 3600000,
            };
            await new Promise((resolve, reject) => {
              const request = indexedDB.open("wirehouse-outbox", 1);
              request.onsuccess = () => {
                const db = request.result,
                  transaction = db.transaction("commands", "readwrite");
                transaction.objectStore("commands").put(entry);
                transaction.oncomplete = () => {
                  db.close();
                  resolve();
                };
                transaction.onerror = () => reject(transaction.error);
              };
              request.onerror = () => reject(request.error);
            });
          }, token);
          await page.reload();
          await page.waitForFunction(
            () => window.queue?.outboxStatus.get().length === 1,
          );
          const result = await page.evaluate(async (token) => {
            let sent = 0;
            await window.queue.flushOutbox(token, async () => {
              sent++;
              return {};
            });
            return { sent, entry: window.queue.outboxStatus.get()[0] };
          }, token);
          assert.equal(result.sent, 0);
          assert.equal(result.entry.status, "failed");
          assert.match(
            result.entry.error,
            /Срок автоматической отправки истёк/,
          );
        } finally {
          await context.close();
        }
      },
    );

    await t.test(
      "Another account cannot send or discard a person's queue; repeated taps enqueue once",
      async () => {
        const context = await browser.newContext(),
          page = await context.newPage();
        try {
          await page.goto(origin);
          await page.waitForFunction(() => window.queue);
          const result = await page.evaluate(
            async ({ token, otherToken }) => {
              const q = window.queue;
              for (const key of [
                "first-tap-key-0000001",
                "second-tap-key-000001",
              ])
                await q.enqueueCommand({
                  token,
                  method: "POST",
                  path: "/api/tickets/task-1/comments",
                  body: { content: "One comment" },
                  key,
                });
              let sent = 0;
              await q.flushOutbox(otherToken, async () => {
                sent++;
                return {};
              });
              await q.discardCommands(otherToken);
              return { sent, entries: q.outboxStatus.get() };
            },
            { token, otherToken },
          );
          assert.equal(result.sent, 0);
          assert.equal(result.entries.length, 1);
          assert.equal(result.entries[0].owner, "worker-a");
        } finally {
          await context.close();
        }
      },
    );
  },
);
