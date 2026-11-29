import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const directory = fs.mkdtempSync(path.resolve(".local/auth-client-races-"));
const bridge = path.join(directory, "bridge.mjs");
const entry = path.join(directory,"entry.mjs");
fs.writeFileSync(entry,`export * from ${JSON.stringify(path.resolve("apps/web/src/api/session.ts").replaceAll("\\","/"))};export {authenticatedFetch} from ${JSON.stringify(path.resolve("apps/web/src/api/client.ts").replaceAll("\\","/"))};`);
fs.writeFileSync(
  bridge,
  `export const isSecureSessionAvailable=()=>globalThis.fixtureBridge.available;export const readSecureSession=()=>globalThis.fixtureBridge.read();export const writeSecureSession=value=>globalThis.fixtureBridge.write(value);export const clearSecureSession=()=>globalThis.fixtureBridge.clear();`,
);
await build({
  configFile: false,
  logLevel: "silent",
  define: {
    "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(
      "http://fixture.invalid",
    ),
  },
  plugins: [
    {
      name: "fixture-native-boundary",
      enforce: "pre",
      resolveId(source) {
        if (source.endsWith("/platform/secure-session")) return bridge;
      },
    },
  ],
  build: {
    outDir: path.join(directory, "dist"),
    lib: {
      entry,
      formats: ["es"],
      fileName: () => "session.mjs",
    },
    minify: false,
  },
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const turn = () => new Promise((resolve) => setImmediate(resolve));
function envelope(userId = "person-a", sessionId = "session-a") {
  const iat = Math.floor(Date.now() / 1000),
    expiresAt = new Date((iat + 900) * 1000).toISOString();
  return {
    token: `x.${Buffer.from(JSON.stringify({ sub: userId, sid: sessionId, iat, exp: iat + 900, type: "access", aud: "warehouse-api" })).toString("base64url")}.x`,
    refreshToken: "r".repeat(43),
    sessionId,
    userId,
    expiresAt,
    user: { id: userId, role: "worker" },
  };
}
async function setup(t) {
  const original = {
    capacitor: globalThis.Capacitor,
    storage: globalThis.localStorage,
    fetch: globalThis.fetch,
    bridge: globalThis.fixtureBridge,
  };
  let stored = null,
    clears = 0;
  const values = new Map();
  globalThis.Capacitor = { isNativePlatform: () => true };
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const bridge = {
    available: true,
    read: async () => stored,
    write: async (value) => {
      stored = structuredClone(value);
    },
    clear: async () => {
      clears++;
      stored = null;
    },
  };
  globalThis.fixtureBridge = bridge;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  t.after(() => {
    globalThis.Capacitor = original.capacitor;
    globalThis.localStorage = original.storage;
    globalThis.fetch = original.fetch;
    globalThis.fixtureBridge = original.bridge;
  });
  const module = await import(
    pathToFileURL(path.join(directory, "dist/session.mjs")).href +
      `?case=${crypto.randomUUID()}`
  );
  return {
    module,
    bridge,
    values,
    stored: () => stored,
    clears: () => clears,
    setStored: (value) => {
      stored = value;
    },
  };
}
test("Native write/logout/new login are serialized; old pair cannot survive in OS storage or memory", async (t) => {
  const f = await setup(t),
    gate = deferred(),
    entered = deferred(),
    baseWrite = f.bridge.write;
  f.bridge.write = async (value) => {
    if (value.userId === "person-a") {
      entered.resolve();
      await gate.promise;
    }
    await baseWrite(value);
  };
  const old = f.module.acceptAuthentication(envelope()).catch((error) => error);
  await entered.promise;
  const clear = f.module.clearAuthentication({ signedOut: true });
  const fresh = envelope("person-b", "session-b"),
    next = f.module.acceptAuthentication(fresh);
  gate.resolve();
  assert.equal((await old).code, "AUTH_OPERATION_SUPERSEDED");
  await clear;
  await next;
  assert.equal(f.stored().userId, "person-b");
  assert.equal(f.module.getAccessToken(), fresh.token);
  assert.equal(f.clears(), 1);
  assert.ok(
    [...f.values.keys()].every((key) => !key.includes("token")),
    "No credentials in web storage",
  );
});
test("Delayed native restore cannot resurrect a signed-out identity or overwrite a new login", async (t) => {
  const f = await setup(t),
    gate = deferred(),
    entered = deferred();
  f.bridge.read = async () => {
    entered.resolve();
    return gate.promise;
  };
  const restore = f.module.restoreAuthentication().catch((error) => error);
  await entered.promise;
  const clear = f.module.clearAuthentication({ signedOut: true }),
    fresh = envelope("person-b", "session-b"),
    login = f.module.acceptAuthentication(fresh);
  gate.resolve(envelope());
  assert.equal((await restore).code, "AUTH_OPERATION_SUPERSEDED");
  await clear;
  await login;
  assert.equal(f.stored().userId, "person-b");
  assert.equal(f.module.getAccessToken(), fresh.token);
});
test("A stale refresh rejection cannot clear a newer account", async (t) => {
  const f = await setup(t),
    gate = deferred(),
    entered = deferred();
  await f.module.acceptAuthentication(envelope());
  globalThis.fetch = async () => {
    entered.resolve();
    return gate.promise;
  };
  const old = f.module.refreshAuthentication().catch((error) => error);
  await entered.promise;
  const fresh = envelope("person-b", "session-b");
  await f.module.acceptAuthentication(fresh);
  gate.resolve(
    new Response(
      JSON.stringify({ code: "SESSION_REVOKED", error: "Сессия завершена" }),
      { status: 401 },
    ),
  );
  assert.equal((await old).status, 401);
  assert.equal(f.module.getAccessToken(), fresh.token);
  assert.equal(f.stored().userId, "person-b");
  assert.equal(f.clears(), 0);
});
test("A delayed logout never clears a fresh native pair and next sign-in waits for its network completion", async (t) => {
  const f = await setup(t),
    gate = deferred(),
    entered = deferred();
  await f.module.acceptAuthentication(envelope());
  globalThis.fetch = async () => {
    entered.resolve();
    return gate.promise;
  };
  const logout = f.module.signOutAuthentication();
  await entered.promise;
  assert.equal(f.module.getAccessToken(), null);
  let idle = false;
  const wait = f.module.waitForAuthenticationIdle().then(() => {
    idle = true;
  });
  await turn();
  assert.equal(idle, false);
  const fresh = envelope("person-b", "session-b");
  await f.module.acceptAuthentication(fresh);
  gate.resolve(
    new Response(JSON.stringify({ success: true }), { status: 200 }),
  );
  await logout;
  await wait;
  assert.equal(f.module.getAccessToken(), fresh.token);
  assert.equal(f.stored().userId, "person-b");
});
test("OS lock leaves the protected pair intact; unavailable protection never falls back to plaintext", async (t) => {
  const f = await setup(t);
  f.setStored(envelope());
  f.bridge.read = async () => {
    throw Object.assign(new Error("Device locked"), {
      code: "SECURE_SESSION_LOCKED",
    });
  };
  await assert.rejects(
    f.module.restoreAuthentication(),
    (error) => error.code === "SECURE_SESSION_LOCKED",
  );
  assert.equal(f.clears(), 0);
  assert.ok(f.stored());
  f.bridge.available = false;
  assert.throws(
    () => f.module.authClientDescriptor(),
    (error) => error.code === "SECURE_STORE_UNAVAILABLE",
  );
  assert.deepEqual([...f.values], []);
});
test("Binary/photo reads renew once in the same family, retain abort options and never retry under another account",async t=>{
  const f=await setup(t),old=envelope();await f.module.acceptAuthentication(old);
  const next={...old,token:old.token+"rotated",refreshToken:"n".repeat(43)};
  const seen=[];const controller=new AbortController();
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith("/api/auth/refresh"))return new Response(JSON.stringify(next),{status:200});
    seen.push({url,authorization:options.headers.get("Authorization"),signal:options.signal,credentials:options.credentials});
    return new Response(new Uint8Array([1,2,3]),{status:seen.length===1?401:200,headers:{"Content-Type":"image/jpeg"}});
  };
  const response=await f.module.authenticatedFetch("/api/documents/photo/file",old.token,{signal:controller.signal});
  assert.equal(response.status,200);assert.equal(seen.length,2);assert.equal(seen[0].authorization,`Bearer ${old.token}`);assert.equal(seen[1].authorization,`Bearer ${next.token}`);assert.equal(seen[1].signal,controller.signal);assert.equal(seen[1].credentials,"omit");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[1,2,3]);
  const foreign=envelope("another-person","another-session");seen.length=0;const denied=await f.module.authenticatedFetch("/api/documents/photo/file",foreign.token);assert.equal(denied.status,401);assert.equal(seen.length,1);assert.equal(seen[0].authorization,`Bearer ${foreign.token}`);
  await assert.rejects(f.module.authenticatedFetch("https://external.invalid/file",old.token),error=>error.code==="INVALID_FILE_REQUEST");
});
