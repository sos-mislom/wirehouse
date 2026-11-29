import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
    bits = [...secret]
      .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
      .join("");
  const key = Buffer.from(
      bits.match(/.{8}/g).map((value) => parseInt(value, 2)),
    ),
    counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = crypto.createHmac("sha1", key).update(counter).digest(),
    offset = hash.at(-1) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}

test(
  "Existing tenant phone/password uses real native/web sessions, exact roles, MFA purpose, CSRF, rotation/revocation and durable lockout without OTP delivery",
  { timeout: 420000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id),
      password = "owned-fixture-phone-password-2026";
    tenant.email = "tenant-password@test.local";
    f.db.getById("users", tenant.id).email = tenant.email;
    f.db.updateUserPassword(tenant.id, password);
    const secondParty = f.db.createTenant({
      name: "Second owned party",
      inn: "1234567891",
      contactName: "Second contact",
      phone: "+79990000102",
      email: "second-contact@test.local",
      riskLevel: "low",
    });
    const second = f.db.getTenantPortalUser(secondParty.id),
      secret = "JBSWY3DPEHPK3PXP";
    f.db.updateUserPassword(second.id, password);
    Object.assign(f.db.getById("users", second.id), {
      totp_enabled: 1,
      totp_secret: secret,
    });
    for (const [user, phone] of [
      [f.admin, "+79990000111"],
      [f.manager, "+79990000112"],
      [f.worker, "+79990000113"],
    ])
      f.db.getById("users", user.id).phone = phone;
    const { base, pg } = await startBusinessHttp(t, f, {
      startupTimeoutMs: 90000,
      env: {
        TENANT_OTP_CODE: "",
        ALLOW_OTP_WITHOUT_DELIVERY: "false",
        OTP_DELIVERY_CHANNELS: "",
      },
    });
    async function call(
      route,
      {
        body,
        token,
        cookie,
        csrf,
        origin = base,
        method = body === undefined ? "GET" : "POST",
      } = {},
    ) {
      const r = await fetch(base + route, {
        method,
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: r.status,
        body: await r.json(),
        cookie: r.headers.get("set-cookie"),
      };
    }
    const client = (transport = "native") => ({
      transport,
      deviceId: crypto.randomUUID(),
      deviceLabel: "Owned password acceptance",
    });
    const sign = (phone, pw = password, descriptor = client()) =>
      call("/api/auth/tenant/password-login", {
        body: { phone, password: pw, client: descriptor },
      });
    const before = await pg.readState();
    for (const phone of [
      "+79990000111",
      "+79990000112",
      "+79990000113",
      "+79990000999",
    ])
      assert.equal((await sign(phone, "test-password-123")).status, 401);
    assert.equal((await sign(f.tenant.phone, "wrong-password")).status, 401);
    const foreign = await call("/api/auth/tenant/password-login", {
      origin: "https://untrusted.invalid",
      body: { phone: f.tenant.phone, password, client: client() },
    });
    assert.equal(foreign.status, 403);
    assert.equal(
      (
        await call("/api/auth/staff/login", {
          body: { email: tenant.email, password, client: client() },
        })
      ).status,
      401,
    );
    const signed = await sign(f.tenant.phone);
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    assert.ok(signed.body.token && signed.body.refreshToken);
    assert.equal(signed.cookie, null);
    const me = await call("/api/auth/me", { token: signed.body.token });
    assert.equal(me.body.user.id, tenant.id);
    assert.equal(me.body.user.role, "tenant");
    const rotated = await call("/api/auth/refresh", {
      body: {
        rotationId: crypto.randomUUID(),
        refreshToken: signed.body.refreshToken,
      },
    });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.notEqual(rotated.body.refreshToken, signed.body.refreshToken);
    assert.equal(
      (await call("/api/auth/logout", { token: rotated.body.token, body: {} }))
        .status,
      200,
    );
    assert.equal(
      (await call("/api/auth/me", { token: signed.body.token })).status,
      401,
    );
    assert.equal(
      (await call("/api/auth/me", { token: rotated.body.token })).status,
      401,
    );
    const web = await sign(f.tenant.phone, password, client("web"));
    assert.equal(web.status, 200);
    assert.ok(web.cookie);
    assert.equal(web.body.refreshToken, undefined);
    assert.ok(web.body.csrfToken);
    const cookie = web.cookie.split(";")[0];
    assert.equal(
      (
        await call("/api/auth/refresh", {
          cookie,
          body: { rotationId: crypto.randomUUID() },
        })
      ).status,
      403,
    );
    const refreshedWeb = await call("/api/auth/refresh", {
      cookie,
      csrf: web.body.csrfToken,
      body: { rotationId: crypto.randomUUID() },
    });
    assert.equal(refreshedWeb.status, 200, JSON.stringify(refreshedWeb.body));
    const challenge = await sign(secondParty.phone);
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.mfaRequired, true);
    assert.equal(challenge.body.token, undefined);
    const code = totp(secret);
    assert.equal(
      (
        await call("/api/auth/staff/verify-2fa", {
          body: { mfaToken: challenge.body.mfaToken, code },
        })
      ).status,
      401,
    );
    const verified = await call("/api/auth/tenant/verify-password-2fa", {
      body: { mfaToken: challenge.body.mfaToken, code },
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(
      (await call("/api/auth/me", { token: verified.body.token })).body.user.id,
      second.id,
    );
    const session = (
      await pg.pool.query(
        "SELECT user_id,mfa_verified_at FROM warehouse.auth_sessions WHERE id=$1",
        [verified.body.sessionId],
      )
    ).rows[0];
    assert.equal(session.user_id, second.id);
    assert.ok(session.mfa_verified_at);
    assert.equal(
      (
        await call("/api/auth/tenant/verify-password-2fa", {
          body: { mfaToken: challenge.body.mfaToken, code },
        })
      ).status,
      401,
    );
    await assert.rejects(
      pg.pool.query("UPDATE warehouse.users SET phone=$1 WHERE id=$2", [
        f.tenant.phone,
        second.id,
      ]),
      { code: "23505" },
    );
    assert.equal(
      (await sign(f.tenant.phone)).status,
      200,
      "The unique phone constraint preserves the correct existing account",
    );
    for (let i = 0; i < 10; i++)
      assert.equal((await sign("+79990000888", "not-a-password")).status, 401);
    assert.equal((await sign("+79990000888", "not-a-password")).status, 429);
    const after = await pg.readState();
    for (const table of [
      "tenants",
      "leases",
      "tickets",
      "resource_readings",
      "reading_submissions",
      "notification_deliveries",
    ])
      assert.deepEqual(after[table], before[table]);
    assert.equal(
      (
        await pg.pool.query(
          "SELECT count(*)::int AS quantity FROM warehouse.auth_rate_limits WHERE namespace='tenant-password-login:identity'",
        )
      ).rows[0].quantity >= 1,
      true,
    );
  },
);
