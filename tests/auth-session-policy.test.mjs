import test from "node:test";
import { sanitizeParticipant } from "../apps/api/src/routes/context-access.js";
import assert from "node:assert/strict";
import { createToken } from "../apps/api/src/auth.js";
import {
  readAccessClaims,
  ACCESS_SECONDS,
  createAuthSessionsService,
  canManageAuthSessions,
} from "../apps/api/src/services/auth-sessions.js";

test("Custom administrator permissions apply to cross-user session management while own sessions remain manageable", async () => {
  const limited = { id: "limited-admin", role: "admin", permissions: [] };
  assert.equal(canManageAuthSessions(limited), false);
  assert.equal(
    canManageAuthSessions({ ...limited, permissions: ["users.manage"] }),
    true,
  );
  let revoked = 0;
  const service = createAuthSessionsService({
    config: { jwtSecret: "fixture-auth-policy-secret" },
    sanitizeUser: (user) => user,
    db: {
      authGetSession: async (id) => ({
        id,
        user_id: id === "own-session" ? limited.id : "another-user",
      }),
      authRevokeSession: async () => {
        revoked++;
      },
      audit: () => {},
    },
  });
  await assert.rejects(
    service.revokeSession(limited, "foreign-session"),
    (error) => error.status === 404,
  );
  assert.equal(revoked, 0);
  await service.revokeSession(limited, "own-session");
  assert.equal(revoked, 1);
});
import {
  createAuthTransport,
  AuthPolicyError,
} from "../apps/api/src/services/auth-transport.js";
import { createAuthChallenges } from "../apps/api/src/services/auth-challenges.js";
import { bufferedResponse } from "../apps/api/src/http/buffered-response.js";

test("Only purpose-bound, short-lived, session-backed access claims reach authentication", () => {
  const secret = "fixture-session-policy-signing-key",
    iat = Math.floor(Date.now() / 1000);
  const claims = {
    sub: "fixture-user",
    sid: "fixture-session",
    type: "access",
    aud: "warehouse-api",
    iat,
  };
  const valid = createToken(claims, secret, ACCESS_SECONDS);
  assert.equal(readAccessClaims(valid, secret).sid, claims.sid);
  for (const token of [
    createToken({ sub: claims.sub }, secret),
    createToken({ ...claims, type: "refresh" }, secret, 60),
    createToken({ ...claims, aud: "other-app" }, secret, 60),
    createToken({ ...claims, iat: undefined }, secret, 60),
    createToken(claims, secret, ACCESS_SECONDS + 1),
    createToken(claims, secret, -1),
    "not-a-token",
  ])
    assert.equal(readAccessClaims(token, secret), null);
});

test("Cookie refresh requires a trusted origin plus the bound CSRF token; spoofed proxy IP is ignored", () => {
  const transport = createAuthTransport({
    jwtSecret: "fixture-csrf-signing-key",
    authAllowedOrigins: [],
    authTrustedProxyCidrs: ["127.0.0.0/8"],
  });
  const request = {
    headers: {
      host: "app.example.test",
      origin: "http://app.example.test",
      "x-csrf-token": transport.csrfToken("session-1"),
      "x-real-ip": "1.2.3.4",
    },
    socket: { remoteAddress: "203.0.113.5" },
  };
  transport.assertCsrf(request, "session-1");
  assert.equal(transport.clientIp(request), "203.0.113.5");
  assert.throws(
    () =>
      transport.assertCsrf(
        {
          ...request,
          headers: { ...request.headers, "x-csrf-token": "wrong" },
        },
        "session-1",
      ),
    AuthPolicyError,
  );
  assert.throws(
    () =>
      transport.assertCsrf(
        {
          ...request,
          headers: { ...request.headers, origin: "https://evil.invalid" },
        },
        "session-1",
      ),
    AuthPolicyError,
  );
  assert.throws(
    () =>
      transport.assertCsrf(
        { ...request, headers: { ...request.headers, origin: undefined } },
        "session-1",
      ),
    AuthPolicyError,
  );
  assert.equal(
    transport.clientIp({ ...request, socket: { remoteAddress: "127.0.0.1" } }),
    "1.2.3.4",
  );
});

test("Wrong OTP attempts never extend the original expiry and storage contains a keyed digest", (t) => {
  let clock = 1_800_000_000_000;
  t.mock.method(Date, "now", () => clock);
  const values = new Map(),
    store = {
      set: (key, value) => values.set(key, structuredClone(value)),
      get: (key) => values.get(key),
      delete: (key) => values.delete(key),
    };
  const challenges = createAuthChallenges({
    db: {},
    config: {
      jwtSecret: "fixture-otp-key",
      tenantOtpTtlMs: 1000,
      tenantOtpMaxAttempts: 5,
    },
    otpStore: store,
    mfaChallengeStore: store,
  });
  challenges.saveOtp({ phone: "+79990000000", code: "123456", channels: [] });
  const original = values.get("+79990000000");
  assert.equal(Object.hasOwn(original, "code"), false);
  assert.equal(original.codeHash.length, 64);
  clock += 900;
  assert.throws(
    () => challenges.verifyOtp("+79990000000", "999999"),
    AuthPolicyError,
  );
  assert.equal(values.get("+79990000000").expiresAt, original.expiresAt);
  clock += 101;
  assert.throws(
    () => challenges.verifyOtp("+79990000000", "123456"),
    (error) => error.code === "OTP_EXPIRED",
  );
  assert.equal(values.has("+79990000000"), false);
});

test("Refresh cookie headers remain buffered until successful commit and survive JSON response headers", () => {
  const calls = [],
    response = {
      writeHead: (...args) => calls.push(["head", ...args]),
      end: (...args) => calls.push(["end", ...args]),
    };
  const pending = bufferedResponse(response);
  pending.setHeader("Set-Cookie", "fixture=opaque; HttpOnly");
  pending.setHeader("Access-Control-Allow-Origin", "https://app.example.test");
  pending.writeHead(200, { "Content-Type": "application/json" });
  pending.end("{}");
  assert.deepEqual(calls, []);
  assert.equal(pending.getHeader("set-cookie"), "fixture=opaque; HttpOnly");
  pending.flush();
  assert.equal(calls[0][2]["Set-Cookie"], "fixture=opaque; HttpOnly");
  const aborted = bufferedResponse(response);
  aborted.setHeader("Set-Cookie", "must-not-escape=fixture");
  aborted.end("{}");
  assert.equal(
    calls.length,
    2,
    "A rollback simply never flushes the pending headers",
  );
});
test("Participant responses allowlist public fields and never expose enrolled or pending MFA secrets", () => {
  const publicFields = {
    id: "person",
    full_name: "Пользователь",
    role: "tenant",
    email: "fixture@example.test",
    phone: null,
    property_id: null,
    tenant_id: null,
    is_active: 1,
    created_at: "now",
    last_login_at: null,
  };
  assert.deepEqual(
    sanitizeParticipant({
      ...publicFields,
      password_hash: "secret",
      totp_secret: "secret",
      totp_pending_secret: "secret",
      totp_enabled: 1,
      future_credential: "secret",
    }),
    publicFields,
  );
});
