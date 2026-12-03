import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

// This exercises actual IndexedDB and the production JS lifecycle. The bridge
// uses software WebCrypto with a fixed TEST-ONLY key, not an OS-store claim.
function fakeNativeBridge() {
  globalThis.androidBridge = {};
  const scopeKeys = new Map();
  const current = () => JSON.parse(sessionStorage.getItem("fixture-session"));
  const cap = {
    isNativePlatform: () => true,
    isPluginAvailable: () => true,
    PluginHeaders: [
      {
        name: "WarehouseSecureSession",
        methods: ["read", "write", "clear", "seal", "unseal"].map((name) => ({
          name,
          rtype: "promise",
        })),
      },
    ],
    nativePromise: async (_plugin, method, input) => {
      if (method === "read") return { session: current() };
      if (method === "write") {
        sessionStorage.setItem(
          "fixture-session",
          JSON.stringify(input.session),
        );
        return;
      }
      if (method === "clear") {
        sessionStorage.removeItem("fixture-session");
        return;
      }
      const session = current();
      if (
        !session ||
        input.owner !== session.userId ||
        (input.scope === "cache"
          ? input.sessionId !== session.sessionId
          : Boolean(input.sessionId))
      )
        throw Object.assign(Error("wrong owner"), {
          code: "SECURE_OWNER_MISMATCH",
        });
      const aad = new TextEncoder().encode(
        `ru.skladkontur.app:secure-record:v1\0${input.scope}\0${input.owner}\0${input.sessionId ?? ""}\0${input.key}`,
      );
      if (!scopeKeys.has(input.scope))
        scopeKeys.set(
          input.scope,
          await crypto.subtle.importKey(
            "raw",
            new Uint8Array(32).fill(input.scope === "cache" ? 71 : 93),
            "AES-GCM",
            false,
            ["encrypt", "decrypt"],
          ),
        );
      const key = scopeKeys.get(input.scope);
      if (method === "seal") {
        const iv = crypto.getRandomValues(new Uint8Array(12)),
          cipher = new Uint8Array(
            await crypto.subtle.encrypt(
              { name: "AES-GCM", iv, additionalData: aad },
              key,
              new TextEncoder().encode(input.data),
            ),
          ),
          blob = new Uint8Array(1 + iv.length + cipher.length);
        blob.set([1]);
        blob.set(iv, 1);
        blob.set(cipher, 13);
        return {
          sealed: btoa(
            Array.from(blob, (b) => String.fromCharCode(b)).join(""),
          ),
        };
      }
      const blob = Uint8Array.from(atob(input.sealed), (c) => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: blob.slice(1, 13), additionalData: aad },
        key,
        blob.slice(13),
      );
      return { data: new TextDecoder().decode(plain) };
    },
  };
  globalThis.Capacitor = cap;
}
function envelope(userId = "alice", sessionId = "family-one") {
  const iat = Math.floor(Date.now() / 1000),
    exp = iat + 900;
  return {
    token: `fixture.${Buffer.from(JSON.stringify({ type: "access", aud: "warehouse-api", sub: userId, sid: sessionId, iat, exp })).toString("base64url")}.fixture`,
    refreshToken: `fixture-refresh-${userId}-${sessionId}`,
    userId,
    sessionId,
    expiresAt: new Date(exp * 1000).toISOString(),
    user: { id: userId, fullName: "Fixture person", role: "worker" },
  };
}
async function records(page, database, store) {
  return page.evaluate(
    async ({ database, store }) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(database);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result,
            read = db.transaction(store).objectStore(store).getAll();
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
    { database, store },
  );
}

test(
  "Native encrypted offline storage preserves durable intents without cross-account or stale-session disclosure",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/secure-offline-browser");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    t.after(() => {
      assert.ok(
        fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const source = (name) =>
      JSON.stringify(
        path.resolve(`apps/web/src/${name}`).replaceAll("\\", "/"),
      );
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><script type="module" src="./entry.js"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.js"),
      `import*as queue from${source("platform/outbox.ts")};import*as cache from${source("platform/offline-cache.ts")};import*as session from${source("api/session.ts")};import React from "react";import {createRoot} from "react-dom/client";
import {usePrivateFilters,scrubLegacyNativeFilters} from ${source("platform/private-filters.ts")};
const normalize = data => ({query:typeof data.query==="string"?data.query:"",overdue:data.overdue===true});
let mount; function Probe(){const [data,store]=usePrivateFilters("wirehouse.ticket-filters:alice","localStorage",normalize);window.writeFilters=store;return React.createElement("output",null,data.query);}
function mountFilters(){mount?.unmount();const el=document.createElement("div");document.body.append(el);mount=createRoot(el);mount.render(React.createElement(Probe));}
window.fixture={queue,cache,session,scrubLegacyNativeFilters,mountFilters};`,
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
    const served = path.join(directory, "dist"),
      server = http.createServer((request, response) => {
        const file = path.resolve(
            served,
            "." + new URL(request.url, "http://localhost").pathname,
          ),
          selected = file === served ? path.join(served, "index.html") : file;
        if (
          !selected.startsWith(served + path.sep) ||
          !fs.existsSync(selected)
        ) {
          response.writeHead(404).end();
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
    const context = await browser.newContext();
    t.after(() => context.close());
    await context.addInitScript(fakeNativeBridge);
    const page = await context.newPage(),
      origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin);
    await page.waitForFunction(() => window.fixture);
    const alice = envelope();
    await page.evaluate(async (value) => {
      const { session, queue, cache } = window.fixture;
      await session.acceptAuthentication(value);
      cache.saveResponse(
        "/api/tickets/private-ticket?search=confidential",
        value.token,
        { secret: "Sensitive cached conversation" },
      );
      await queue.enqueueCommand({
        token: value.token,
        method: "POST",
        path: "/api/tickets/private-ticket/comments",
        key: "original-offline-idempotency-key",
        body: { content: "Unsent private message", audience: "internal" },
      });
    }, alice);
    await page.waitForFunction(async () =>
      Boolean(
        await window.fixture.cache.readSavedResponse(
          "/api/tickets/private-ticket?search=confidential",
          window.fixture.session.getAccessToken(),
        ),
      ),
    );
    const rawCache = await records(page, "wirehouse-offline", "responses"),
      rawQueue = await records(page, "wirehouse-outbox", "commands");
    assert.equal(rawCache.length, 1);
    assert.equal(rawQueue.length, 1);
    for (const value of [
      "Sensitive cached conversation",
      "Unsent private message",
      "confidential",
      "private-ticket",
      "original-offline-idempotency-key",
      "internal",
      "alice",
      alice.token,
      alice.refreshToken,
    ])
      assert.ok(
        !JSON.stringify({ rawCache, rawQueue }).includes(value),
        `disk contains ${value}`,
      );
    assert.equal(rawCache[0].secure, 1);
    assert.equal(rawQueue[0].secure, 1);

    await page.reload();
    await page.waitForFunction(() => window.fixture);
    const restored = await page.evaluate(async () => {
      const { session, queue, cache } = window.fixture,
        token = await session.restoreAuthentication();
      await queue.hasPendingCommands(token);
      return {
        entries: queue.outboxStatus.get(),
        saved: await cache.readSavedResponse(
          "/api/tickets/private-ticket?search=confidential",
          token,
        ),
      };
    });
    assert.equal(
      restored.saved.payload.secret,
      "Sensitive cached conversation",
    );
    assert.equal(restored.entries[0].key, "original-offline-idempotency-key");
    assert.equal(restored.entries[0].body.audience, "internal");
    // First same-family rotation after process restoration must not wipe cache.
    await page.evaluate(
      (value) => window.fixture.session.acceptAuthentication(value),
      envelope("alice", "family-one"),
    );
    assert.equal(
      await page.evaluate(
        async () =>
          (
            await window.fixture.cache.readSavedResponse(
              "/api/tickets/private-ticket?search=confidential",
              window.fixture.session.getAccessToken(),
            )
          )?.payload.secret,
      ),
      "Sensitive cached conversation",
    );

    await page.evaluate(() => window.fixture.session.clearAuthentication());
    await page.evaluate(
      (value) => window.fixture.session.acceptAuthentication(value),
      envelope("bob", "family-bob"),
    );
    const other = await page.evaluate(async (oldToken) => {
      const { queue, session, cache } = window.fixture;
      let staleRejected = false;
      try {
        await queue.flushOutbox(oldToken, async () => {
          throw Error("must not send");
        });
      } catch {
        staleRejected = true;
      }
      await queue.discardCommands(session.getAccessToken());
      return {
        staleRejected,
        entries: queue.outboxStatus.get(),
        saved: await cache.readSavedResponse(
          "/api/tickets/private-ticket?search=confidential",
          session.getAccessToken(),
        ),
      };
    }, alice.token);
    assert.equal(other.staleRejected, true);
    assert.deepEqual(other.entries, []);
    assert.equal(other.saved, undefined);
    assert.deepEqual(
      await records(page, "wirehouse-outbox", "commands"),
      rawQueue,
    );
    await page.evaluate(() => window.fixture.session.clearAuthentication());
    const relogin = envelope("alice", "new-family");
    await page.evaluate(
      (value) => window.fixture.session.acceptAuthentication(value),
      relogin,
    );
    const sent = await page.evaluate(async (token) => {
      const sent = [],
        { queue } = window.fixture;
      await queue.flushOutbox(token, async (entry, body) => {
        sent.push({ key: entry.key, body });
        return {};
      });
      return { sent, entries: queue.outboxStatus.get() };
    }, relogin.token);
    assert.deepEqual(sent.sent, [
      {
        key: "original-offline-idempotency-key",
        body: { content: "Unsent private message", audience: "internal" },
      },
    ]);
    assert.deepEqual(sent.entries, []);
    assert.deepEqual(await records(page, "wirehouse-outbox", "commands"), []);
    const legacy = await page.evaluate(() => {
      localStorage.setItem("wirehouse.ticket-filters:former-user",JSON.stringify({query:"Sensitive legacy name",applicant:"secret contact",overdue:true}));
      sessionStorage.setItem("wirehouse.dashboard.filters.v1:former-user",JSON.stringify({query:"secret number",status:"new",deadline:"overdue"}));
      localStorage.setItem("wirehouse.ticket-filters:corrupt","{legacy personal content");
      window.fixture.scrubLegacyNativeFilters();
      return [
        JSON.parse(localStorage.getItem("wirehouse.ticket-filters:former-user")),
        JSON.parse(sessionStorage.getItem("wirehouse.dashboard.filters.v1:former-user")),
        localStorage.getItem("wirehouse.ticket-filters:corrupt"),
      ];
    });
    assert.deepEqual(legacy,[{overdue:true},{status:"new",deadline:"overdue"},null]);
    await page.evaluate(()=>window.fixture.mountFilters());
    await page.waitForFunction(()=>window.writeFilters);
    await page.evaluate(()=>window.writeFilters({query:"Private search in a task",overdue:true}));
    await page.waitForFunction(async()=>Boolean(await window.fixture.cache.readSavedResponse("/preferences/wirehouse.ticket-filters:alice",window.fixture.session.getAccessToken())));
    const encrypted=await records(page,"wirehouse-offline","responses");
    assert.ok(encrypted.length);assert.equal(JSON.stringify(encrypted).includes("Private search"),false);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("wirehouse.ticket-filters:alice"))),{overdue:true});
    await page.evaluate(()=>window.fixture.mountFilters());
    await page.getByText("Private search in a task",{exact:true}).waitFor();
    await page.evaluate(()=>{
      window.Capacitor.isPluginAvailable=()=>false;
      window.writeFilters({query:"Unavailable key store",overdue:false});
    });
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem("wirehouse.ticket-filters:alice"))),{overdue:false});
    assert.equal(JSON.stringify(await records(page,"wirehouse-offline","responses")).includes("Unavailable key store"),false);
  },
);
