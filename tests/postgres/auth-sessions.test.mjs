import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { build, preview } from "vite";
import { chromium } from "playwright";
import net from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { WebSocket } from "ws";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { createToken } from "../../apps/api/src/auth.js";
import { isDeepStrictEqual } from "node:util";
import { openDatabase } from "../../apps/api/src/persistence/database.js";

function totp(secret, offset = 0) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const value = crypto.createHmac("sha1", key).update(counter).digest(),
    start = value.at(-1) & 15;
  return String((value.readUInt32BE(start) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
async function start(t) {
  const f = fixture();
  t.after(f.cleanup);
  const pg = await postgresFixture(f.db.data, { authenticatedSessions: false });
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  const secret = "auth-session-isolated-fixture-secret-20261129";
  const child = spawn(process.execPath, ["apps/api/src/index.js"], {
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      DATABASE_URL: pg.url,
      JWT_ACCESS_SECRET: secret,
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      NODE_ENV: "test",
      EXCHANGE_ENVIRONMENT: "test",
      REDIS_URL: "",
      SERVE_WEB: "false",
      TELEGRAM_BOT_TOKEN: "",
      VK_GROUP_TOKEN: "",
      SMTP_HOST: "",
      FCM_SERVICE_ACCOUNT_FILE: "",
      FCM_SERVICE_ACCOUNT_JSON: "",
      APNS_PRIVATE_KEY: "",
      APNS_PRIVATE_KEY_FILE: "",
      TENANT_OTP_CODE: "123456",
      ALLOW_OTP_WITHOUT_DELIVERY: "true",
      OTP_DELIVERY_CHANNELS: "",
      NOTIFICATION_CHANNELS: "in_app",
    },
  });
  let errors = "";
  child.stderr.on("data", (c) => (errors += c));
  child.stdout.resume();
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    await pg.cleanup();
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null)
      assert.fail(`Fixture API failed: ${errors.slice(-1800)}`);
    try {
      if (
        (await fetch(base + "/health", { signal: AbortSignal.timeout(1000) }))
          .ok
      ) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready, errors.slice(-1800));
  const request = async (
    path,
    {
      method = "GET",
      body,
      token,
      cookie,
      csrf,
      origin = base,
      headers = {},
    } = {},
  ) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.get("set-cookie"),
    };
  };
  const client = (transport = "native", deviceId = crypto.randomUUID()) => ({
    transport,
    deviceId,
    deviceLabel: "Проверочное устройство",
  });
  const login = (user, descriptor = client()) =>
    request("/api/auth/staff/login", {
      method: "POST",
      body: {
        email: user.email,
        password: "test-password-123",
        client: descriptor,
      },
    });
  return { f, pg, base, request, login, client, secret };
}

test(
  "Real browser enrolls admin, restores HttpOnly session after reload, rotates and revokes from the device panel",
  { timeout: 240000 },
  async (t) => {
    const { f, base, request } = await start(t);
    const output = fs.mkdtempSync(path.resolve(".local/auth-static-"));
    await build({
      root: path.resolve("apps/web"),
      configFile: path.resolve("apps/web/vite.config.ts"),
      logLevel: "silent",
      define: {
        "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": JSON.stringify(base),
      },
      build: { outDir: output, emptyOutDir: true },
    });
    const web = await preview({
      root: path.resolve("apps/web"),
      configFile: path.resolve("apps/web/vite.config.ts"),
      build: { outDir: output },
      preview: { host: "127.0.0.1", port: 0, strictPort: false },
    });
    t.after(() => {
      web.httpServer.closeAllConnections();
      return new Promise((resolve) => web.httpServer.close(resolve));
    });
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const errors = [];
    const sessions = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", async (response) => {
      if (
        response.request().method() === "POST" &&
        /\/api\/auth\/(staff\/enroll-2fa|refresh)$/.test(
          new URL(response.url()).pathname,
        ) &&
        response.status() === 200
      ) {
        const value = await response.json();
        sessions.push(value.sessionId);
      }
    });
    await page.goto(web.resolvedUrls.local[0]);
    await page.getByLabel("Email", { exact: true }).fill(f.admin.email);
    await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await page
      .getByRole("heading", { name: "Защитите вход администратора" })
      .waitFor();
    const secret = await page.getByLabel("Ключ настройки").inputValue();
    assert.equal(
      (await context.cookies()).some((c) =>
        c.name.includes("warehouse_refresh"),
      ),
      false,
      "No full session before enrollment",
    );
    await page.getByLabel("Код из приложения", { exact: true }).fill(totp(secret));
    await page
      .getByRole("button", { name: "Подтвердить вход", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        !document.querySelector(".auth-shell") ||
        Boolean(document.querySelector(".banner--error")),
      { timeout: 10000 },
    );
    assert.equal(
      (await page.locator(".banner--error").count())
        ? await page.locator(".banner--error").innerText()
        : "",
      "",
      "Enrollment must hydrate the actual workspace",
    );
    await page
      .getByRole("button", { name: "Профиль", exact: true })
      .first()
      .waitFor();
    console.info("Auth browser: actual enrollment and workspace loaded");
    const cookie = (await context.cookies()).find(
      (c) => c.name === "warehouse_refresh",
    );
    assert.ok(cookie?.httpOnly);
    assert.equal(cookie.sameSite, "Strict");
    assert.equal(
      await page.evaluate(() => document.cookie.includes("warehouse_refresh")),
      false,
    );
    const credentialKeys = await page.evaluate(() =>
      Object.entries(localStorage)
        .filter(
          ([key, value]) =>
            /token|refresh/i.test(key) && value.split(".").length === 3,
        )
        .map(([key]) => key),
    );
    assert.deepEqual(credentialKeys, []);
    const before = sessions[0];
    assert.ok(before);
    await page.reload();
    await page
      .getByRole("button", { name: "Профиль", exact: true })
      .first()
      .waitFor();
    assert.ok(sessions.length >= 2, "Reload rotated the HttpOnly session");
    assert.ok(sessions.every((id) => id === before));
    console.info(
      "Auth browser: cookie bootstrap rotated and retained session identity",
    );
    const directory = path.resolve(".local/auth-browser");
    fs.mkdirSync(directory, { recursive: true });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 1440) {
        await page.goto(web.resolvedUrls.local[0] + "#screen=profile");
        await page
          .getByRole("tab", { name: "Безопасность", exact: true })
          .click();
      } else
        await page
          .getByRole("button", { name: "Профиль", exact: true })
          .first()
          .click();
      await page
        .getByRole("button", { name: "Устройства и сессии", exact: true })
        .click();
      const panel = page.getByRole("dialog", { name: "Устройства и сессии" });
      const ownCard = panel.locator(".auth-session-card").filter({hasText:"Это устройство"});
      await ownCard.getByRole("heading", { name: /Chrome.*Это устройство/ }).waitFor();
      await ownCard.getByText(/Отпечаток [0-9a-f]{4}/).waitFor();
      await ownCard.getByText(/IP 127\.0\.0\.1/).waitFor();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(directory, `sessions-${width}.png`),
        fullPage: true,
      });
      console.info(`Auth browser: session panel captured at ${width}px`);
      if (width !== 1440) {
        await panel
          .getByRole("button", { name: "Закрыть панель", exact: true })
          .click();
        await panel.waitFor({ state: "detached" });
        const profile = page.getByRole("dialog", {
          name: "Профиль",
          exact: true,
        });
        await profile
          .getByRole("button", { name: "Закрыть панель", exact: true })
          .click();
        await profile.waitFor({ state: "detached" });
      }
    }
    await page
      .getByRole("dialog", { name: "Устройства и сессии" })
      .getByRole("button", { name: "Завершить сеанс", exact: true })
      .click();
    await page.getByLabel("Email", { exact: true }).waitFor();
    await page.reload();
    await page.getByLabel("Email", { exact: true }).waitFor();
    assert.equal(
      (
        await request("/api/auth/csrf", {
          cookie: `warehouse_refresh=${cookie.value}`,
        })
      ).status,
      401,
    );
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(directory, "result.private.json"),
      JSON.stringify(
        {
          passed: true,
          widths: [320, 390, 1440],
          realPostgres: true,
          realBrowser: true,
          restrictedEnrollment: true,
          httpOnly: true,
          reloadRestored: true,
          rotationSameSession: true,
          revocationRetainedAfterReload: true,
          credentialsRecorded: false,
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
  },
);

test(
  "Real HTTP enrollment restricts admin; rotating native sessions revoke across HTTP and WebSocket",
  { timeout: 240000 },
  async (t) => {
    const { f, pg, base, request, login, client, secret } = await start(t);
    let result = await login(f.admin);
    assert.equal(result.status, 200);
    assert.equal(result.body.mfaSetupRequired, true);
    assert.equal(result.body.token, undefined);
    assert.equal(result.body.refreshToken, undefined);
    assert.equal(result.cookie, null);
    assert.equal(
      (await request("/api/auth/me", { token: result.body.enrollmentToken }))
        .status,
      401,
    );
    const enrollment = result.body;
    result = await request("/api/auth/staff/enroll-2fa", {
      method: "POST",
      body: {
        enrollmentToken: enrollment.enrollmentToken,
        code: totp(enrollment.secret),
      },
    });
    assert.equal(result.status, 200);
    const admin = result.body;
    assert.ok(admin.refreshToken);
    assert.equal(admin.user.totpEnabled, true);
    assert.equal(
      (
        await request("/api/auth/me", {
          token: createToken({ sub: f.admin.id, role: "admin" }, secret),
        })
      ).status,
      401,
      "Legacy unsigned-session token cannot authenticate",
    );
    const descriptor = client(),
      signed = (await login(f.worker, descriptor)).body;
    assert.ok(signed.token && signed.refreshToken);
    assert.equal(
      (await request("/api/auth/me", { token: signed.token })).status,
      200,
    );
    const claims = JSON.parse(
      Buffer.from(signed.token.split(".")[1], "base64url"),
    );
    assert.equal(claims.exp - claims.iat, 900);
    assert.equal(claims.sid, signed.sessionId);
    const rotationId = crypto.randomUUID(),
      input = { rotationId, refreshToken: signed.refreshToken };
    result = await request("/api/auth/refresh", {
      method: "POST",
      body: input,
    });
    assert.equal(result.status, 200);
    const rotated = result.body;
    assert.notEqual(rotated.refreshToken, signed.refreshToken);
    assert.equal(rotated.sessionId, signed.sessionId);
    result = await request("/api/auth/refresh", {
      method: "POST",
      body: input,
    });
    assert.equal(result.status, 200);
    assert.ok(isDeepStrictEqual(result.body,rotated),"Same lost-response attempt replays exactly");
    result = await request("/api/auth/refresh", {
      method: "POST",
      body: { rotationId, refreshToken: rotated.refreshToken },
    });
    assert.equal(result.status, 200);
    assert.ok(isDeepStrictEqual(result.body,rotated),"Updated cookie equivalent replays exact envelope");
    const stored = await pg.pool.query(
      "SELECT token_hash FROM warehouse.auth_refresh_tokens WHERE session_id=$1",
      [signed.sessionId],
    );
    assert.equal(
      stored.rows.some(
        (r) =>
          r.token_hash === signed.refreshToken ||
          r.token_hash === rotated.refreshToken,
      ),
      false,
    );
    result = await request("/api/auth/refresh", {
      method: "POST",
      body: {
        rotationId: crypto.randomUUID(),
        refreshToken: signed.refreshToken,
      },
    });
    assert.equal(result.status, 401);
    assert.equal(result.body.code, "REFRESH_REUSED");
    assert.equal(
      (await request("/api/auth/me", { token: rotated.token })).status,
      401,
    );
    const victim = (await login(f.worker, descriptor)).body;
    await pg.pool.query(
      "UPDATE warehouse.users SET permissions='[]'::jsonb WHERE id=$1",
      [f.admin.id],
    );
    assert.equal(
      (await request("/api/auth/session-users", { token: admin.token })).status,
      403,
    );
    assert.equal(
      (
        await request(`/api/auth/sessions?userId=${f.worker.id}`, {
          token: admin.token,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(`/api/auth/sessions/${victim.sessionId}/revoke`, {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
      404,
    );
    assert.equal(
      (await request("/api/auth/me", { token: victim.token })).status,
      200,
      "Denied administrative command must not revoke the other user",
    );
    await pg.pool.query(
      "UPDATE warehouse.users SET permissions=NULL WHERE id=$1",
      [f.admin.id],
    );
    const ws = new WebSocket(base.replace("http:", "ws:") + "/api/realtime", {
      origin: base,
    });
    t.after(() => ws.terminate());
    const messages = [];
    ws.on("message", (value) => messages.push(JSON.parse(String(value))));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        type: "authenticate",
        protocol: 1,
        token: victim.token,
      }),
    );
    for (let i = 0; i < 60 && !messages.some((m) => m.type === "ready"); i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.ok(
      messages.some((m) => m.type === "ready"),
      "WebSocket authenticated",
    );
    result = await request(
      `/api/auth/sessions/${victim.sessionId}/block-device`,
      { method: "POST", token: admin.token, body: {} },
    );
    assert.equal(result.status, 200);
    assert.equal(
      (await request("/api/auth/me", { token: victim.token })).status,
      401,
    );
    for (let i = 0; i < 80 && ws.readyState !== WebSocket.CLOSED; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(
      ws.readyState,
      WebSocket.CLOSED,
      "Revocation closes existing WebSocket",
    );
    result = await login(f.worker, descriptor);
    assert.equal(result.status, 403);
    assert.equal(result.body.code, "DEVICE_BLOCKED");
    assert.equal(
      (
        await request(`/api/auth/sessions/${victim.sessionId}/unblock-device`, {
          method: "POST",
          token: admin.token,
          body: {},
        })
      ).status,
      200,
    );
    const restored = (await login(f.worker, descriptor)).body;
    assert.ok(restored.token);
    assert.equal(
      (await request("/api/auth/me", { token: victim.token })).status,
      401,
      "Unblocking does not resurrect revoked family",
    );
    await pg.pool.query("UPDATE warehouse.users SET is_active=0 WHERE id=$1", [
      f.worker.id,
    ]);
    await pg.pool.query("UPDATE warehouse.users SET is_active=1 WHERE id=$1", [
      f.worker.id,
    ]);
    assert.equal(
      (await request("/api/auth/me", { token: restored.token })).status,
      401,
    );
    const beforeReset = (await login(f.worker, client())).body;
    const fixtureDb = await openDatabase({ databaseUrl: pg.url });
    try {
      await fixtureDb.requestScope({}, () =>
        fixtureDb.createPasswordReset({
          userId: f.worker.id,
          codeHash: crypto
            .createHash("sha256")
            .update(`${f.worker.id}:654321:${secret}`)
            .digest("hex"),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      );
    } finally {
      await fixtureDb.close();
    }
    const replacementPassword = "replacement-test-password-123";
    result = await request("/api/auth/password-reset/confirm", {
      method: "POST",
      body: {
        email: f.worker.email,
        code: "654321",
        password: replacementPassword,
      },
    });
    assert.equal(result.status, 200);
    assert.equal(
      (await request("/api/auth/me", { token: beforeReset.token })).status,
      401,
    );
    result = await request("/api/auth/staff/login", {
      method: "POST",
      body: {
        email: f.worker.email,
        password: replacementPassword,
        client: client(),
      },
    });
    assert.equal(result.status, 200);
    const recovered = execFileSync(
      process.execPath,
      ["scripts/recover-admin-mfa.mjs", "--confirm-reset-mfa", f.admin.id],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          DATABASE_URL: pg.url,
          JWT_ACCESS_SECRET: secret,
          NODE_ENV: "test",
          EXCHANGE_ENVIRONMENT: "test",
        },
      },
    );
    assert.match(recovered, /All sessions ended/);
    assert.equal(
      (await request("/api/auth/me", { token: admin.token })).status,
      401,
    );
    result = await login(f.admin);
    assert.equal(result.body.mfaSetupRequired, true);
    assert.equal(
      result.body.token,
      undefined,
      "Operator recovery never bypasses the next enrollment",
    );
  },
);

test(
  "Web refresh is HttpOnly, origin and CSRF bound; authentication limits commit before provider IO",
  { timeout: 180000 },
  async (t) => {
    const { f, pg, request, login, client } = await start(t);
    let result = await login(f.manager, client("web"));
    assert.equal(result.status, 200);
    assert.equal(result.body.refreshToken, undefined);
    assert.match(result.cookie, /HttpOnly; SameSite=Strict/);
    let cookie = result.cookie.split(";", 1)[0],
      csrf = result.body.csrfToken;
    const rotationId = crypto.randomUUID();
    assert.equal(
      (
        await request("/api/auth/refresh", {
          method: "POST",
          cookie,
          body: { rotationId },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await request("/api/auth/refresh", {
          method: "POST",
          cookie,
          csrf,
          origin: "https://untrusted.invalid",
          body: { rotationId },
        })
      ).status,
      403,
    );
    result = await request("/api/auth/refresh", {
      method: "POST",
      cookie,
      csrf,
      body: { rotationId },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.refreshToken, undefined);
    cookie = result.cookie.split(";", 1)[0];
    csrf = result.body.csrfToken;
    result = await request("/api/auth/refresh", {
      method: "POST",
      cookie,
      csrf,
      body: { rotationId },
    });
    assert.equal(
      result.status,
      200,
      "Lost-body replay accepts just-written cookie",
    );
    const beforeLogoutToken = result.body.token;
    assert.equal(
      (
        await request("/api/auth/logout", {
          method: "POST",
          cookie,
          csrf,
          body: {},
        })
      ).status,
      200,
    );
    assert.equal(
      (await request("/api/auth/me", { token: beforeLogoutToken })).status,
      401,
    );
    const descriptor = client();
    for (let n = 0; n < 5; n++) {
      result = await request("/api/auth/tenant/request-otp", {
        method: "POST",
        body: { phone: f.tenant.phone, client: descriptor },
      });
      assert.equal(result.status, 200);
    }
    result = await request("/api/auth/tenant/request-otp", {
      method: "POST",
      body: { phone: f.tenant.phone, client: descriptor },
    });
    assert.equal(result.status, 429);
    result = await request("/api/auth/tenant/verify-otp", {
      method: "POST",
      body: { phone: f.tenant.phone, otp: "123456", client: descriptor },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.user.role, "tenant");
    assert.equal(
      (await request("/api/auth/me", { token: result.body.token })).status,
      200,
    );
    assert.equal(
      (
        await request("/api/auth/tenant/verify-otp", {
          method: "POST",
          body: { phone: f.tenant.phone, otp: "123456", client: descriptor },
        })
      ).status,
      401,
      "Consumed OTP cannot authenticate twice",
    );
    const limits = await pg.pool.query(
      "SELECT count FROM warehouse.auth_rate_limits WHERE namespace='otp-send:identity'",
    );
    assert.equal(
      limits.rows[0].count,
      6,
      "Denied attempt commits its rate bucket",
    );
    const buckets = await pg.pool.query(
      "SELECT bucket_key FROM warehouse.auth_rate_limits",
    );
    assert.ok(
      buckets.rows.every((r) => /^[a-f0-9]{64}$/.test(r.bucket_key)),
      "No identity or IP in rate persistence",
    );
  },
);

test("Session details persist the observed device for its owner and reject cross-account reads", async (t) => {
  const { f, client, request, login } = await start(t);

  const descriptor = { ...client("native"), fingerprint: "a".repeat(64) };
  const result = await request("/api/auth/staff/login", {
    method: "POST", body: {email: f.worker.email, password: "test-password-123", client: descriptor},
    headers: {"User-Agent": "Mozilla/5.0 (Linux; Android 15) Mobile", "X-Real-IP": "8.8.8.8"},
  });
  assert.equal(result.status, 200);
  const own = async () => (await request("/api/auth/sessions",{token:result.body.token})).body.items.find(s => s.current);
  let session = await own();
  assert.equal(session.ip,"8.8.8.8");
  assert.equal(session.countryCode,"US");
  assert.equal(session.deviceKind,"phone");
  assert.equal(session.deviceLabel,"bytrix · Android");
  assert.match(session.fingerprint,/^[a-f0-9]{24}$/);
  const originalFingerprint = session.fingerprint;
  const rotation = await request("/api/auth/refresh", {
    method:"POST", body:{refreshToken:result.body.refreshToken,rotationId:crypto.randomUUID()},
    headers:{"X-Real-IP":"2001:db8::123"},
  });
  assert.equal(rotation.status, 200);
  session = await own();
  assert.equal(session.ip,"2001:db8::123");
  assert.equal(session.countryCode,null);
  assert.equal(session.fingerprint,originalFingerprint);
  const manager = await login(f.manager,descriptor);
  assert.equal((await request(`/api/auth/sessions?userId=${f.worker.id}`,{token:manager.body.token})).status,403);
  assert.notEqual((await request("/api/auth/sessions",{token:manager.body.token})).body.items[0].fingerprint,originalFingerprint);
});
