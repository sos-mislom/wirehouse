import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  readSecureSession,
  writeSecureSession,
  clearSecureSession,
  isSecureSessionAvailable,
} from "../apps/web/src/platform/secure-session.ts";
import {
  stripIosSecureSession,
  withIosSecureSession,
  withIosSecureStoryboard,
} from "../apps/mobile/scripts/secure-session-source.mjs";

const session = () => ({
  token: "fixture-access-token",
  refreshToken: "fixture-refresh-token",
  sessionId: "fixture-family",
  userId: "fixture-person",
  expiresAt: "2026-12-01T12:00:00.000Z",
});
test("Secure session bridge fails closed and persists the whole pair in one native operation", async (t) => {
  const oldCap = globalThis.Capacitor,
    oldAndroid = globalThis.androidBridge;
  let stored = null,
    calls = [],
    nativeError = null;
  try {
    delete globalThis.Capacitor;
    delete globalThis.androidBridge;
    assert.equal(isSecureSessionAvailable(), false);
    await assert.rejects(
      readSecureSession(),
      (e) => e.code === "SECURE_STORE_UNAVAILABLE",
    );
    await assert.rejects(
      writeSecureSession(session()),
      (e) => e.code === "SECURE_STORE_UNAVAILABLE",
    );
    await assert.rejects(
      clearSecureSession(),
      (e) => e.code === "SECURE_STORE_UNAVAILABLE",
    );
    globalThis.androidBridge = {};
    globalThis.Capacitor = {
      isNativePlatform: () => true,
      isPluginAvailable: () => true,
      PluginHeaders: [
        {
          name: "WarehouseSecureSession",
          methods: ["read", "write", "clear"].map((name) => ({
            name,
            rtype: "promise",
          })),
        },
      ],
      nativePromise: async (plugin, method, input) => {
        assert.equal(plugin, "WarehouseSecureSession");
        calls.push({ method, input: structuredClone(input) });
        if (nativeError) throw nativeError;
        if (method === "write") {
          stored = structuredClone(input.session);
          return;
        }
        if (method === "clear") {
          stored = null;
          return;
        }
        return { session: structuredClone(stored) };
      },
    };
    assert.equal(await readSecureSession(), null);
    const submitted = session(),
      pending = writeSecureSession(submitted);
    submitted.refreshToken = "changed-after-submission";
    await pending;
    assert.deepEqual(stored, session());
    assert.deepEqual(calls.find((c) => c.method === "write").input, {
      session: session(),
    });
    const restored = await readSecureSession();
    assert.deepEqual(restored, session());
    restored.token = "mutated-copy";
    assert.equal(stored.token, "fixture-access-token");
    const before = structuredClone(stored);
    nativeError = Object.assign(new Error("fixture failure"), {
      code: "SECURE_SESSION_WRITE_FAILED",
    });
    await assert.rejects(
      writeSecureSession({
        ...session(),
        token: "next-access",
        refreshToken: "next-refresh",
      }),
      (e) => e.code === "SECURE_SESSION_WRITE_FAILED",
    );
    assert.deepEqual(stored, before);
    nativeError = Object.assign(new Error("locked fixture"), {
      code: "SECURE_SESSION_LOCKED",
    });
    await assert.rejects(
      readSecureSession(),
      (e) => e.code === "SECURE_SESSION_LOCKED",
    );
    assert.equal(calls.filter((c) => c.method === "clear").length, 0);
    nativeError = null;
    stored = { ...session(), unexpected: "not-stored" };
    await assert.rejects(
      readSecureSession(),
      (e) => e.code === "SECURE_SESSION_INVALID",
    );
    await assert.rejects(
      writeSecureSession({ ...session(), expiresAt: "not-a-date" }),
      (e) => e.code === "SECURE_SESSION_INVALID",
    );
    await clearSecureSession();
    assert.equal(await readSecureSession(), null);
    globalThis.Capacitor.isPluginAvailable = () => false;
    assert.equal(isSecureSessionAvailable(), false);
    await assert.rejects(
      readSecureSession(),
      (e) => e.code === "SECURE_STORE_UNAVAILABLE",
    );
  } finally {
    if (oldCap === undefined) delete globalThis.Capacitor;
    else globalThis.Capacitor = oldCap;
    if (oldAndroid === undefined) delete globalThis.androidBridge;
    else globalThis.androidBridge = oldAndroid;
  }
});
test("Native stores use authenticated encryption/Keychain without plaintext persistence or logging", () => {
  const java = fs.readFileSync(
      "apps/mobile/assets/android/java/ru/skladkontur/app/SecureSessionPlugin.java",
      "utf8",
    ),
    swift = fs.readFileSync(
      "apps/mobile/assets/ios/SecureSessionPlugin.swift",
      "utf8",
    ),
    js = fs.readFileSync("apps/web/src/platform/secure-session.ts", "utf8");
  for (const value of [
    "AndroidKeyStore",
    "AES/GCM/NoPadding",
    "getNoBackupFilesDir()",
    "AtomicFile",
    "cipher.updateAAD(aad())",
    "output.getFD().sync()",
    "file.failWrite(output)",
    "key(false)",
  ])
    assert.ok(java.includes(value), value);
  assert.doesNotMatch(java, /Log\.[diwe]|System\.out|SharedPreferences/);
  for (const value of [
    "SecItemCopyMatching",
    "SecItemUpdate",
    "SecItemAdd",
    "SecItemDelete",
    "kSecAttrAccessibleWhenUnlockedThisDeviceOnly",
    "kSecAttrSynchronizable",
    "SECURE_SESSION_LOCKED",
  ])
    assert.ok(swift.includes(value), value);
  assert.doesNotMatch(swift, /UserDefaults|print\(/);
  assert.doesNotMatch(js, /localStorage|@capacitor\/preferences/);
  const activity = fs.readFileSync(
    "apps/mobile/assets/android/java/ru/skladkontur/app/MainActivity.java",
    "utf8",
  );
  assert.ok(
    activity.indexOf("registerPlugin(SecureSessionPlugin.class)") <
      activity.indexOf("super.onCreate"),
  );
  const prepare = fs.readFileSync("apps/mobile/scripts/prepare.mjs", "utf8");
  assert.match(prepare, /loggingBehavior:\s*"none"/);
});
test("iOS source registration stays idempotent across push changes and preserves AppDelegate", () => {
  const plugin = fs.readFileSync(
    "apps/mobile/assets/ios/SecureSessionPlugin.swift",
    "utf8",
  );
  const delegate =
    "import UIKit\nimport Capacitor\nclass AppDelegate: UIResponder, UIApplicationDelegate {\n}\n";
  const first = withIosSecureSession(delegate, plugin);
  assert.equal(withIosSecureSession(first, plugin), first);
  assert.equal(stripIosSecureSession(first), delegate);
  const pushed = stripIosSecureSession(first).replace(
    /\n}\s*$/,
    "\nfunc applicationDidRegisterForRemoteNotifications() {}\n}\n",
  );
  const second = withIosSecureSession(pushed, plugin);
  assert.ok(
    second.indexOf("applicationDidRegisterForRemoteNotifications") <
      second.indexOf("// BEGIN WarehouseSecureSession"),
  );
  assert.equal(
    (second.match(/class WarehouseSecureSessionPlugin/g) || []).length,
    1,
  );
  const storyboard =
    '<document><viewController customClass="CAPBridgeViewController" customModule="Capacitor" id="one"/></document>';
  const registered = withIosSecureStoryboard(storyboard);
  assert.ok(registered.includes('customClass="WarehouseBridgeViewController"'));
  assert.ok(registered.includes('customModule="App"'));
  assert.equal(withIosSecureStoryboard(registered), registered);
  assert.throws(() => withIosSecureStoryboard("<document/>"), /Expected one/);
  assert.throws(
    () =>
      stripIosSecureSession(
        delegate + "// BEGIN WarehouseSecureSession generated source",
      ),
    /Incomplete/,
  );
});
