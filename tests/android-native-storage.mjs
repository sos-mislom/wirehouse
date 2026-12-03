import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { _android } from "playwright";

// This test owns one freshly installed debug app on a disposable emulator.
const serial = "emulator-5554";
const pkg = "ru.skladkontur.app";
const adb = (...args) => execFileSync("adb", ["-s", serial, ...args]);
assert.equal(adb("shell", "getprop", "ro.kernel.qemu").toString().trim(), "1");
const devices = await _android.devices({ omitDriverInstall: true });
const device = devices.find(item => item.serial() === serial);
assert.ok(device, "Expected the compatibility workflow emulator");
try {
  const view = await device.webView({ pkg }, { timeout: 20000 });
  const page = await view.page();
  await page.locator(".login-card form").waitFor();
  const nonce = randomUUID();
  const result = await page.evaluate(async marker => {
    const invoke = (method, opts = {}) => window.Capacitor.nativePromise("WarehouseSecureSession", method, opts);
    if ((await invoke("read")).session !== null) throw Error("Requires a clean app");
    const session = { token: marker, refreshToken: marker, sessionId: marker, userId: marker, expiresAt: "2099-01-01T00:00:00Z" };
    await invoke("write", { session });
    const first = (await invoke("read")).session;
    if (Object.keys(session).some(k => first[k] !== session[k])) throw Error("Session readback failed");
    session.token += "-updated";
    await invoke("write", { session });
    const updated = (await invoke("read")).session;
    if (updated.token !== session.token) throw Error("Session update failed");
    const checkedScopes = [];
    for (const scope of ["cache", "outbox"]) {
      const context = { scope, owner: marker, sessionId: scope === "cache" ? marker : "", key: "acceptance-record" };
      const { sealed } = await invoke("seal", { ...context, data: marker });
      if (!sealed || atob(sealed).includes(marker)) throw Error("Record stored in clear");
      if ((await invoke("unseal", { ...context, sealed })).data !== marker) throw Error("Could not read own record");
      checkedScopes.push(scope);
    }
    return checkedScopes;
  }, nonce);
  assert.deepEqual(result, ["cache", "outbox"]);
  const bytes = adb("exec-out", "run-as", pkg, "cat", "no_backup/secure-session-v1.bin");
  assert.ok(bytes.length > 29 && bytes[0] === 1 && !bytes.includes(nonce), "Expected encrypted native session");
  await page.evaluate(async () => {
    const run = name => window.Capacitor.nativePromise("WarehouseSecureSession", name, {});
    await run("clear");
    if ((await run("read")).session !== null) throw Error("Session remained after clear");
  });
  const sdk = Number(adb("shell", "getprop", "ro.build.version.sdk").toString().trim());
  writeFileSync("android-keystore.json", JSON.stringify({ sdk, application: pkg, emulator: true,
    sessionReadWriteUpdateDelete: true, sessionEnvelopeEncrypted: true, recordRoundTrips: result }, null, 2));
} finally {
  await Promise.all(devices.map(item => item.close()));
}

