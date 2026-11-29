import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const base = path.resolve(".local/secure-record-tests");
fs.mkdirSync(base, { recursive: true });
const directory = fs.mkdtempSync(path.join(base, "run-"));
fs.writeFileSync(
  path.join(directory, "entry.mjs"),
  `export*from${JSON.stringify(path.resolve("apps/web/src/platform/protected-outbox-store.ts").replaceAll("\\", "/"))};export*from${JSON.stringify(path.resolve("apps/web/src/platform/secure-records.ts").replaceAll("\\", "/"))};`,
);
await build({
  root: directory,
  configFile: false,
  logLevel: "silent",
  build: {
    outDir: path.join(directory, "dist"),
    lib: {
      entry: path.join(directory, "entry.mjs"),
      formats: ["es"],
      fileName: () => "records.mjs",
    },
    minify: false,
  },
});
const module = await import(
  pathToFileURL(path.join(directory, "dist/records.mjs")).href
);
test.after(() => {
  assert.ok(
    fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
  );
  fs.rmSync(directory, { recursive: true, force: true });
});

function ioFixture(initial = []) {
  const rows = new Map(initial.map((row) => [row.seq, structuredClone(row)]));
  let sequence = Math.max(0, ...rows.keys());
  const io = {
    all: async () => structuredClone([...rows.values()]),
    reserve: async (row) => {
      const seq = ++sequence;
      rows.set(seq, { ...structuredClone(row), seq });
      return seq;
    },
    replace: async (seq, previous, next, current = () => true) => {
      assert.ok(current(), "stale context must not enter an IndexedDB write");
      assert.deepEqual(rows.get(seq), previous);
      rows.set(seq, structuredClone(next));
    },
    remove: async (seq, previous, current = () => true) => {
      assert.ok(current());
      assert.deepEqual(rows.get(seq), previous);
      rows.delete(seq);
    },
  };
  return { io, rows };
}
const command = (owner = "alice") => ({
  owner,
  method: "POST",
  path: "/api/tickets/private-ticket/comments",
  body: { content: "Private unsent message", audience: "internal" },
  key: "original-idempotency-key",
  createdAt: Date.now(),
  status: "pending",
});
// Capacitor caches its bridge object and registered plugin proxies. Keep the
// bridge identity stable while replacing each test's native implementation.
const capacitorBridge = {};
async function environment(t) {
  const before = {
    cap: globalThis.Capacitor,
    android: globalThis.androidBridge,
  };
  let session = { userId: "alice", sessionId: "family-one" },
    sealGate = null,
    sealingError = null;
  const keys = new Map();
  globalThis.androidBridge = {};
  globalThis.Capacitor = capacitorBridge;
  Object.assign(capacitorBridge, {
    isNativePlatform: () => true,
    isPluginAvailable: () => true,
    PluginHeaders: [
      {
        name: "WarehouseSecureSession",
        methods: ["seal", "unseal"].map((name) => ({ name, rtype: "promise" })),
      },
    ],
    nativePromise: async (_plugin, method, input) => {
      if (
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
      if (method === "seal") {
        if (sealingError) throw sealingError;
        if (!keys.has(input.scope))
          keys.set(
            input.scope,
            await crypto.subtle.generateKey(
              { name: "AES-GCM", length: 256 },
              false,
              ["encrypt", "decrypt"],
            ),
          );
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad },
          keys.get(input.scope),
          new TextEncoder().encode(input.data),
        );
        const sealed = Buffer.concat([
          Buffer.from([1]),
          iv,
          Buffer.from(ciphertext),
        ]).toString("base64");
        if (sealGate) await sealGate;
        return { sealed };
      }
      const blob = Buffer.from(input.sealed, "base64");
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: blob.subarray(1, 13), additionalData: aad },
        keys.get(input.scope),
        blob.subarray(13),
      );
      return { data: new TextDecoder().decode(plaintext) };
    },
  });
  module.resetProtectedOutboxMemory();
  t.after(() => {
    globalThis.Capacitor = before.cap;
    globalThis.androidBridge = before.android;
    module.resetProtectedOutboxMemory();
  });
  return {
    context: (
      owner = session.userId,
      sessionId = session.sessionId,
      current = () => true,
    ) => ({ identity: { owner, sessionId }, current }),
    session: (value) => {
      session = value;
    },
    gate: (value) => {
      sealGate = value;
    },
    error: (value) => {
      sealingError = value;
    },
  };
}

test("Native offline records persist ciphertext only, authenticating owner, record identity and metadata", async (t) => {
  const e = await environment(t),
    f = ioFixture(),
    entry = command();
  entry.seq = await module.addProtectedCommand(f.io, entry, e.context());
  const raw = JSON.stringify([...f.rows.values()]);
  for (const secret of [
    entry.body.content,
    entry.path,
    entry.key,
    entry.owner,
    "internal",
  ])
    assert.ok(!raw.includes(secret));
  module.resetProtectedOutboxMemory();
  const loaded = await module.loadProtectedOutbox(f.io, e.context());
  assert.deepEqual(loaded, [entry]);
  const altered = structuredClone(f.rows.get(entry.seq));
  altered.seq++;
  f.rows.clear();
  f.rows.set(altered.seq, altered);
  module.resetProtectedOutboxMemory();
  await assert.rejects(
    module.loadProtectedOutbox(f.io, e.context()),
    "AAD must reject sequence/record substitution",
  );
});
test("Same-user re-login preserves pending intent and key; another account cannot decrypt, replay or clear it", async (t) => {
  const e = await environment(t),
    f = ioFixture(),
    entry = command();
  entry.seq = await module.addProtectedCommand(f.io, entry, e.context());
  const before = structuredClone([...f.rows.values()]);
  e.session({ userId: "alice", sessionId: "family-two" });
  module.resetProtectedOutboxMemory();
  assert.deepEqual(await module.loadProtectedOutbox(f.io, e.context()), [
    entry,
  ]);
  e.session({ userId: "bob", sessionId: "family-bob" });
  module.resetProtectedOutboxMemory();
  assert.deepEqual(await module.loadProtectedOutbox(f.io, e.context()), []);
  assert.deepEqual([...f.rows.values()], before);
  const row = before[0];
  await assert.rejects(
    module.unsealRecord(
      { scope: "outbox", owner: "alice", key: `${row.seq}:${row.nonce}` },
      row.sealed,
    ),
    (error) => error.code === "SECURE_OWNER_MISMATCH",
  );
});
test("Legacy own commands migrate atomically; foreign legacy is preserved until that exact user signs in", async (t) => {
  const e = await environment(t),
    alice = { ...command(), seq: 1 },
    bob = { ...command("bob"), seq: 2 },
    f = ioFixture([alice, bob]);
  assert.deepEqual(await module.loadProtectedOutbox(f.io, e.context()), [
    alice,
  ]);
  assert.equal(f.rows.get(1).secure, 1);
  assert.deepEqual(f.rows.get(2), bob);
  assert.equal(module.outboxProtectionState().legacyForeign, 1);
  e.session({ userId: "bob", sessionId: "family-bob" });
  module.resetProtectedOutboxMemory();
  assert.deepEqual(await module.loadProtectedOutbox(f.io, e.context()), [bob]);
  assert.ok(
    [...f.rows.values()].every(
      (row) => row.secure === 1 && !Object.hasOwn(row, "body"),
    ),
  );
  assert.equal(module.outboxProtectionState().legacyForeign, 0);
});
test("Crypto failure never acknowledges or deletes an unsent legacy command", async (t) => {
  const e = await environment(t),
    original = { ...command(), seq: 1 },
    f = ioFixture([original]);
  e.error(Object.assign(Error("locked"), { code: "SECURE_SESSION_LOCKED" }));
  await assert.rejects(
    module.loadProtectedOutbox(f.io, e.context()),
    (error) => error.code === "SECURE_SESSION_LOCKED",
  );
  assert.deepEqual([...f.rows.values()], [original]);
  const empty = ioFixture();
  await assert.rejects(
    module.addProtectedCommand(empty.io, command(), e.context()),
  );
  assert.equal(
    empty.rows.size,
    0,
    "Only its unacknowledged, empty placeholder is cleaned",
  );
});
test("An encryption completing after logout cannot revive an old account or overwrite another queue", async (t) => {
  const e = await environment(t),
    f = ioFixture();
  let current = true,
    release;
  e.gate(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const pending = module.addProtectedCommand(
    f.io,
    command(),
    e.context("alice", "family-one", () => current),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  current = false;
  e.session({ userId: "bob", sessionId: "family-bob" });
  module.resetProtectedOutboxMemory();
  release();
  await assert.rejects(
    pending,
    (error) => error.code === "AUTH_OPERATION_SUPERSEDED",
  );
  assert.equal(f.rows.size, 0);
});
test("Advanced queued workflow version and failure details remain encrypted with the original idempotency key", async (t) => {
  const e = await environment(t),
    f = ioFixture(),
    entry = {
      ...command(),
      path: "/api/tickets/one/workflow/decision",
      body: { action: "submit", updatedAt: "first-version" },
    };
  entry.seq = await module.addProtectedCommand(f.io, entry, e.context());
  const changed = {
    ...entry,
    body: { ...entry.body, updatedAt: "advanced-version" },
    status: "failed",
    error: "Private service error",
    ticketNumber: "SD-2026-0010",
  };
  await module.updateProtectedCommand(f.io, changed, e.context());
  const raw = JSON.stringify([...f.rows.values()]);
  assert.ok(
    !raw.includes("advanced-version") &&
      !raw.includes(changed.error) &&
      !raw.includes(changed.ticketNumber),
  );
  module.resetProtectedOutboxMemory();
  assert.deepEqual(await module.loadProtectedOutbox(f.io, e.context()), [
    changed,
  ]);
});

test("Cache data is family-bound and ciphertext cannot be substituted across scopes or record keys", async (t) => {
  const e = await environment(t),
    context = {
      scope: "cache",
      owner: "alice",
      sessionId: "family-one",
      key: "fixture-cache-record",
    },
    sealed = await module.sealRecord(
      context,
      JSON.stringify({ private: "Cached lease" }),
    );
  assert.equal(
    await module.unsealRecord(context, sealed),
    JSON.stringify({ private: "Cached lease" }),
  );
  await assert.rejects(
    module.unsealRecord({ ...context, key: "different-cache-record" }, sealed),
  );
  await assert.rejects(
    module.unsealRecord(
      { scope: "outbox", owner: "alice", key: context.key },
      sealed,
    ),
  );
  e.session({ userId: "alice", sessionId: "family-two" });
  await assert.rejects(
    module.unsealRecord(context, sealed),
    (error) => error.code === "SECURE_OWNER_MISMATCH",
  );
});

test("Malformed encrypted metadata is never mistaken for an empty unacknowledged placeholder", async (t) => {
  const e = await environment(t),
    f = ioFixture(),
    entry = command();
  entry.seq = await module.addProtectedCommand(f.io, entry, e.context());
  const original = f.rows.get(entry.seq);
  delete original.sealed;
  module.resetProtectedOutboxMemory();
  await assert.rejects(
    module.loadProtectedOutbox(f.io, e.context()),
    (error) => error.code === "SECURE_RECORD_CORRUPT",
  );
  assert.deepEqual(
    f.rows.get(entry.seq),
    original,
    "Unknown/corrupt data is retained for recovery",
  );
});

test("Native record plugins keep nonexportable keys and authenticated owner context outside IndexedDB", () => {
  const java = fs.readFileSync(
      "apps/mobile/assets/android/java/ru/skladkontur/app/SecureSessionPlugin.java",
      "utf8",
    ),
    swift = fs.readFileSync(
      "apps/mobile/assets/ios/SecureSessionPlugin.swift",
      "utf8",
    );
  for (const source of [java, swift]) {
    assert.match(source, /secure-record:v1/);
    assert.match(source, /recordContext/);
    assert.doesNotMatch(source, /System\.out|Log\.[diwe]|print\(/);
  }
  assert.match(java, /"AndroidKeyStore"/);
  assert.match(java, /recordKey\(call\.getString\("scope"\), false\)/);
  assert.match(java, /cipher\.updateAAD\(context\)/);
  assert.match(swift, /SecureEnclave\.P256\.KeyAgreement\.PrivateKey/);
  assert.match(
    swift,
    /AES\.GCM\.open\(box, using: aes, authenticating: context\.aad\)/,
  );
  assert.match(swift, /kSecAttrAccessibleWhenUnlockedThisDeviceOnly/);
  assert.doesNotMatch(
    java.slice(java.indexOf("public void clear(")),
    /secure-record/,
  );
  assert.doesNotMatch(
    swift.slice(swift.indexOf("@objc public func clear(")),
    /recordQuery|recordKey/,
  );
});
